"""
Nekter cloud video editor on Modal: headless Claude Code (Claude Agent SDK, Python) with the cloud copy of the
owner's editing skill (skill/ next to this file) cuts vertical videos from a job's clips and reports back.

POST <submit>  Authorization: Bearer <MODAL_EDITOR_SECRET>   (job contract: contract.valid_job)
answers 202 straight away and spawns `run_job`, which:
  fresh temp workspace -> streams the clips to footage/ and the music library to music/ (presigned GETs) ->
  runs the agent (cwd = workspace, skill in .claude/skills/: the baked copy with the job's `skillFiles`, if any,
  written over it, allow-listed tools, dontAsk, 80 turns, 25 min) -> validates out/manifest.json ->
  makes a silent copy of every preview with music -> uploads previews (uploads endpoint + presigned PUTs) and
  any track a cut uses that the agent brought in from Epidemic Sound ->
  POSTs the callback signed with
  X-Nekter-Signature = hex HMAC-SHA256(raw body, MODAL_EDITOR_SECRET).

The workspace's Anthropic key lives only in the agent process's environment: never logged, written or sent back.
A job may also carry the brand's own Epidemic Sound key (`epidemicSoundApiKey`). It stays in this process: the
agent gets two tools served from here (search_music, download_track; epidemic.py) and never the key.
Logs carry the job id, counts and tool names only: no URLs, filenames, prompts or clip contents.

Deploy: see README.md next to this file.
"""
from __future__ import annotations

import asyncio
import hmac
import json
import os
import shutil
import subprocess
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Tuple

import modal

SECRET_NAME = "nekter-editor"
SKILL_NAME = "cutting-montage-videos"
SKILL_DIR = "/opt/nekter/skill"
WHISPER_DIR = "/opt/nekter/whisper"  # scripts/listen.py reads the speech model from here
# One edit, end to end. Sized for a batch of long 4K clips: download, working copies, the agent, uploads.
# The app waits a little longer before calling a job stuck (EDITOR_STUCK_AFTER_MS in lib/editor/jobs.ts).
TIMEOUT_SEC = 60 * 60
# Most of the time working copies may take; clips it does not reach are used as they are.
WORKING_COPY_MAX_SEC = 20 * 60
# Largest single message accepted from the agent's CLI (see ClaudeAgentOptions.max_buffer_size).
MAX_MESSAGE_BYTES = 64 * 1024 * 1024
AGENT_MAX_SEC = 35 * 60
MAX_TURNS = 100
MAX_FOOTAGE_BYTES = 40 * 1024**3
MAX_PUT_BYTES = 5 * 1024**3
MAX_TRACK_BYTES = 60 * 1024**2
MAX_MUSIC_BYTES = 2 * 1024**3
CHUNK = 8 * 1024 * 1024
TOOLS = ["Read", "Write", "Edit", "Glob", "Grep", "Bash", "Skill", "Agent", "Task"]  # Agent/Task: the reviewer subagent
FILE_TOOLS = ("Read", "Write", "Edit", "Glob", "Grep")

image = (
    modal.Image.debian_slim(python_version="3.12")
    .apt_install("ffmpeg")
    # Fail the image build, not a job, if Debian's ffmpeg lacks what the scripts need.
    .run_commands(
        "ffmpeg -hide_banner -encoders | grep -q libx264",
        "ffmpeg -hide_banner -filters | grep -qw tile",
        "command -v awk && command -v bash",
    )
    # The SDK wheel bundles the Claude Code binary, so no Node.js is needed.
    # numpy: the skill's beat tracking (scripts/music.py, beatfit.py).
    .pip_install("claude-agent-sdk==0.2.182", "fastapi[standard]==0.115.12", "requests==2.32.3", "numpy==2.2.6")
    .run_commands("python -c 'import claude_agent_sdk, numpy'")
    # Speech to text for the skill's scripts/listen.py: runs on the CPU inside the job, nothing leaves the
    # container. The model is baked in here so a job never downloads it.
    .pip_install("faster-whisper==1.2.1")
    .run_commands(
        f"python -c \"from faster_whisper import WhisperModel; WhisperModel('small', device='cpu', compute_type='int8', download_root='{WHISPER_DIR}')\"",
        "ffmpeg -hide_banner -filters | grep -qw sidechaincompress",
    )
    .add_local_python_source("contract", "epidemic", "prepare")
    .add_local_dir(os.path.join(os.path.dirname(os.path.abspath(__file__)), "skill"), SKILL_DIR)
)

app = modal.App("nekter-editor", image=image)
secret = modal.Secret.from_name(SECRET_NAME, required_keys=["MODAL_EDITOR_SECRET"])

with image.imports():
    import requests
    from fastapi import Request
    from fastapi.responses import JSONResponse

    from contract import (
        ManifestError, bash_denial, build_prompt, clip_filenames, extract_usage, job_brief, music_filenames, path_denial,
        preview_path, previous_for_agent, previous_keys, previous_music, progress_url, sign, silent_name, step_label,
        valid_job, validate_manifest,
        write_skill_files,
    )
    from epidemic import TOOL_NAMES as EPIDEMIC_TOOLS, EpidemicClient, EpidemicError, MusicFinder
    from prepare import make_working_copies


class JobError(Exception):
    """A failure whose message is safe to send back (no URLs, no key)."""


_SECRET: Optional[str] = None


def _secret() -> str:
    """Read once, then removed from the environment so the agent's processes never inherit it."""
    global _SECRET
    if _SECRET is None:
        value = os.environ.pop("MODAL_EDITOR_SECRET", "").strip()
        if not value:
            raise RuntimeError("MODAL_EDITOR_SECRET is not set")
        _SECRET = value
    return _SECRET


@app.function(secrets=[secret], timeout=60)
@modal.fastapi_endpoint(method="POST")
async def submit(request: Request):
    expected = f"Bearer {_secret()}".encode()
    if not hmac.compare_digest(request.headers.get("authorization", "").encode(), expected):
        return JSONResponse({"error": "forbidden"}, status_code=403)
    try:
        job = valid_job(await request.json())
    except ValueError:
        job = None
    if job is None:
        return JSONResponse({"error": "invalid job"}, status_code=400)
    run_job.spawn(job)
    return JSONResponse({"accepted": True, "jobId": job["jobId"]}, status_code=202)


# ---- files in and out --------------------------------------------------------------------------


def _download_all(clips: List[Dict[str, Any]], files: List[Tuple[str, str]], footage: str) -> None:
    total = 0
    for clip, (name, _) in zip(clips, files):
        try:
            with requests.get(clip["url"], stream=True, timeout=(15, 120)) as res:
                if res.status_code != 200:
                    raise JobError(f"A clip could not be downloaded (HTTP {res.status_code}).")
                with open(os.path.join(footage, name), "wb") as f:
                    for chunk in res.iter_content(CHUNK):
                        total += len(chunk)
                        if total > MAX_FOOTAGE_BYTES:
                            raise JobError("The clips are over 40 GB together.")
                        f.write(chunk)
        except requests.RequestException as err:
            raise JobError(f"A clip could not be downloaded ({type(err).__name__}).") from None


def _download_music(tracks: List[Dict[str, Any]], names: List[Tuple[str, str]], music: str) -> int:
    """The job's music library into music/. A track that fails is left out (the agent only sees what arrived)."""
    total, got = 0, 0
    for track, (name, _) in zip(tracks, names):
        dest = os.path.join(music, name)
        try:
            with requests.get(track["url"], stream=True, timeout=(15, 60)) as res:
                if res.status_code != 200:
                    continue
                size = 0
                with open(dest, "wb") as f:
                    for chunk in res.iter_content(CHUNK):
                        size += len(chunk)
                        if size > MAX_TRACK_BYTES or total + size > MAX_MUSIC_BYTES:
                            break
                        f.write(chunk)
                if size > MAX_TRACK_BYTES or total + size > MAX_MUSIC_BYTES:
                    os.remove(dest)
                    continue
                total += size
                got += 1
        except (requests.RequestException, OSError):
            if os.path.exists(dest):
                os.remove(dest)
    return got


def _probe_preview(path: str) -> Tuple[int, int, float, bool]:
    """(width, height, seconds, has sound)."""
    out = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "stream=codec_type,width,height:format=duration",
                          "-of", "json", path], capture_output=True, text=True, timeout=60)
    if out.returncode != 0:
        raise ManifestError("A preview could not be read as a video.")
    j = json.loads(out.stdout)
    streams = j.get("streams") or []
    s = next((x for x in streams if x.get("codec_type") == "video"), {})
    audio = any(x.get("codec_type") == "audio" for x in streams)
    return int(s.get("width") or 0), int(s.get("height") or 0), float((j.get("format") or {}).get("duration") or 0), audio


def _silent_copy(path: str, voiced: bool = False) -> str:
    """The same picture without the music, next to the preview (the picture is a stream copy, so it is the
    identical cut). A cut whose shots keep their own sound (`voiced`) keeps that sound here: render.sh left it
    in <preview>.voice.wav."""
    dest = path[: -len(".mp4")] + ".nomusic.mp4"
    voice = path[: -len(".mp4")] + ".voice.wav"
    if voiced and os.path.isfile(voice):
        cmd = ["ffmpeg", "-v", "error", "-y", "-i", path, "-i", voice, "-map", "0:v:0", "-map", "1:a:0", "-c:v", "copy",
               "-af", "highpass=f=90,loudnorm=I=-15:TP=-1.5:LRA=11,aresample=48000", "-c:a", "aac", "-b:a", "192k", "-shortest",
               "-movflags", "+faststart", dest]
    else:
        cmd = ["ffmpeg", "-v", "error", "-y", "-i", path, "-map", "0:v:0", "-c", "copy", "-an", "-movflags", "+faststart", dest]
    out = subprocess.run(cmd, capture_output=True, timeout=300)
    if out.returncode != 0 or not os.path.isfile(dest):
        raise ManifestError("A copy without music could not be made.")
    return dest


def _upload_previews(job: Dict[str, Any], cuts: List[Dict[str, Any]], ws: str) -> None:
    """Replaces each local preview {path} with the {key} the uploads endpoint returned, after a presigned PUT.
    A cut with music also gets a silent copy, uploaded alongside: its key goes in music.silent. A track from
    Epidemic Sound that a cut uses is uploaded once: its key replaces the `file` in that cut's music.newTrack."""
    todo = []
    for cut in cuts:
        if "path" not in cut["preview"]:
            continue
        path = preview_path(ws, cut["preview"]["path"])
        w, h, dur, audio = _probe_preview(path)
        if (w, h) != (1080, 1920):
            raise ManifestError(f"The preview for {cut['id']} is {w}x{h}, not 1080x1920.")
        if abs(dur - cut["seconds"]) > 1.0:
            raise ManifestError(f"The preview for {cut['id']} is {dur:.1f}s, not {cut['seconds']:.0f}s.")
        voiced = any(e.get("sound") for e in cut["edl"])  # a shot keeps its clip's own sound
        if (cut.get("music") or voiced) and not audio:
            raise ManifestError(f"The preview for {cut['id']} should have sound but has none.")
        if not cut.get("music") and not voiced and audio:
            raise ManifestError(f"The preview for {cut['id']} has sound but names no track.")
        if os.path.getsize(path) > MAX_PUT_BYTES:
            raise ManifestError(f"The preview for {cut['id']} is over 5 GB.")
        todo.append((cut, f"{cut['id']}.mp4", path, "preview"))
        if cut.get("music"):
            todo.append((cut, silent_name(cut["id"]), _silent_copy(path, voiced), "silent"))
    new_tracks = sorted({cut["music"]["newTrack"]["file"] for cut in cuts if (cut.get("music") or {}).get("newTrack")})
    for name in new_tracks:
        path = os.path.join(ws, "music", name)
        if not os.path.isfile(path) or os.path.getsize(path) > MAX_TRACK_BYTES:
            raise ManifestError("A cut uses a downloaded track that is missing.")
        todo.append((None, name, path, "track"))
    if not todo:
        return
    mime = lambda kind: "audio/mpeg" if kind == "track" else "video/mp4"
    try:
        res = requests.post(job["uploads"]["url"], json={"files": [{"name": n, "contentType": mime(k)} for _, n, _, k in todo]},
                            headers={"Authorization": f"Bearer {_secret()}"}, timeout=30)
    except requests.RequestException as err:
        raise JobError(f"Upload links could not be fetched ({type(err).__name__}).") from None
    if res.status_code != 200:
        raise JobError(f"Upload links could not be fetched (HTTP {res.status_code}).")
    try:
        given = {f["name"]: f for f in res.json()["files"] if isinstance(f.get("key"), str) and str(f.get("putUrl", "")).startswith("https://")}
    except (ValueError, KeyError, TypeError, AttributeError):
        raise JobError("The upload links came back in an unexpected shape.") from None
    track_keys: Dict[str, str] = {}
    for cut, name, path, kind in todo:
        if name not in given:
            raise JobError("An upload link is missing.")
        size = os.path.getsize(path)
        try:
            with open(path, "rb") as f:
                put = requests.put(given[name]["putUrl"], data=f, headers={"Content-Type": mime(kind), "Content-Length": str(size)}, timeout=(15, 600))
        except requests.RequestException as err:
            raise JobError(f"A preview upload failed ({type(err).__name__}).") from None
        if put.status_code not in (200, 201):
            raise JobError(f"A preview upload failed (HTTP {put.status_code}).")
        if kind == "track":
            track_keys[name] = given[name]["key"]
        elif kind == "silent":
            cut["music"] = dict(cut["music"], silent={"key": given[name]["key"]})
        else:
            cut["preview"] = {"key": given[name]["key"]}
    for cut in cuts:
        new = (cut.get("music") or {}).get("newTrack")
        if new and "file" in new:
            cut["music"] = dict(cut["music"], newTrack={"key": track_keys[new["file"]], "recordingId": new["recordingId"],
                                                        "title": new["title"], "seconds": new["seconds"], "bpm": new.get("bpm")})


def _callback(url: str, payload: Dict[str, Any]) -> None:
    body = json.dumps(payload, separators=(",", ":")).encode()
    headers = {"Content-Type": "application/json", "X-Nekter-Signature": sign(_secret(), body)}
    for attempt in range(4):
        try:
            res = requests.post(url, data=body, headers=headers, timeout=30)
            if res.status_code < 500:
                if res.status_code >= 300:
                    print(f"callback refused: HTTP {res.status_code}")
                return
        except requests.RequestException as err:
            print(f"callback attempt {attempt + 1} failed: {type(err).__name__}")
        time.sleep(2 * 2**attempt)


class Progress:
    """Sends the job's steps to the app as they start (each update carries the whole list), signed like the result.
    Best effort and off the agent's path: a slow or failed update never holds the edit up."""

    MAX_STEPS = 80

    def __init__(self, job: Dict[str, Any]) -> None:
        self.url = progress_url(job["callbackUrl"])
        self.job_id = job["jobId"]
        self.steps: List[Dict[str, str]] = []
        self.pool = ThreadPoolExecutor(max_workers=1)

    def step(self, label: Optional[str]) -> None:
        if not label or not self.url or len(self.steps) >= self.MAX_STEPS or any(s["label"] == label for s in self.steps):
            return
        at = datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
        self.steps.append({"label": label, "at": at})
        self.pool.submit(self._send, {"jobId": self.job_id, "steps": list(self.steps)})

    def _send(self, payload: Dict[str, Any]) -> None:
        body = json.dumps(payload, separators=(",", ":")).encode()
        try:
            requests.post(self.url, data=body, headers={"Content-Type": "application/json", "X-Nekter-Signature": sign(_secret(), body)}, timeout=5)
        except requests.RequestException:
            pass

    def close(self) -> None:
        self.pool.shutdown(wait=True)


# ---- the agent ---------------------------------------------------------------------------------


def _agent_env(api_key: str, tmp: str) -> Dict[str, str]:
    """Merged over the inherited environment (per the SDK docs), so anything sensitive inherited is blanked."""
    home = os.path.join(tmp, "home")
    os.makedirs(home, exist_ok=True)
    env = {k: "" for k in os.environ if k.startswith("MODAL_") or any(s in k.upper() for s in ("SECRET", "TOKEN", "PASSWORD", "_KEY"))}
    env.update({
        "ANTHROPIC_API_KEY": api_key,
        "HOME": home,
        "CLAUDE_CONFIG_DIR": os.path.join(home, ".claude"),  # VERIFY: Claude Code honours CLAUDE_CONFIG_DIR (sessions land in the temp dir either way via HOME)
        "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC": "1",
        "CLAUDE_AGENT_SDK_CLIENT_APP": "nekter-editor/1",
    })
    return env


def _epidemic_server(finder: "MusicFinder") -> Any:
    """The agent's two Epidemic Sound tools, served from this process (so the account's key stays here)."""
    from claude_agent_sdk import create_sdk_mcp_server, tool

    async def answer(fn: Any, args: Dict[str, Any]) -> Dict[str, Any]:
        try:
            return {"content": [{"type": "text", "text": await asyncio.to_thread(fn, args)}]}
        except EpidemicError as err:
            return {"content": [{"type": "text", "text": str(err)}], "is_error": True}
        except Exception as err:  # never a raw message: it could carry a link
            return {"content": [{"type": "text", "text": f"Epidemic Sound is not available right now ({type(err).__name__})."}], "is_error": True}

    @tool(
        "search_music",
        "Search the brand's Epidemic Sound catalogue for music. Returns tracks with id, title, artist, bpm, seconds and tags.",
        {
            "type": "object",
            "properties": {
                "term": {"type": "string", "description": "A few plain words for the mood, genre or feel, e.g. 'upbeat tropical house' or 'warm acoustic morning'."},
                "bpmMin": {"type": "integer", "description": "Slowest tempo wanted."},
                "bpmMax": {"type": "integer", "description": "Fastest tempo wanted."},
                "vocals": {"type": "boolean", "description": "false for instrumental only, true for tracks with vocals. Leave out for either."},
                "minSeconds": {"type": "integer", "description": "Shortest track length wanted, in seconds."},
                "count": {"type": "integer", "description": "How many tracks to return (1-10, default 8)."},
            },
            "required": ["term"],
        },
    )
    async def search_music(args: Dict[str, Any]) -> Dict[str, Any]:
        return await answer(finder.search, args)

    @tool(
        "download_track",
        "Download one track from this job's search results into music/. Returns its file name, to use like any other track in music/.",
        {"type": "object", "properties": {"id": {"type": "string", "description": "The track's id from search_music."}}, "required": ["id"]},
    )
    async def download_track(args: Dict[str, Any]) -> Dict[str, Any]:
        return await answer(finder.download, args)

    return create_sdk_mcp_server(name="epidemic", version="1.0.0", tools=[search_music, download_track])


async def _run_agent(ws: str, tmp: str, prompt: str, model: str, api_key: str, budget_sec: float, state: Dict[str, Any],
                     progress: Optional["Progress"] = None, finder: Optional["MusicFinder"] = None) -> Optional[str]:
    """Runs the agent. Fills state["result"] (the ResultMessage) and state["tokens"] as it goes, so they survive
    an exception; returns a safe error message or None."""
    from claude_agent_sdk import AgentDefinition, AssistantMessage, ClaudeAgentOptions, ClaudeSDKClient, HookMatcher, ResultMessage

    # A second pair of eyes: the editor calls it once per cut (SKILL.md step 8). It only reads; its tool calls go
    # through the same guard. Its instructions are review.md, so Support > Editor steps can change them per job.
    reviewer = AgentDefinition(
        description="Reviews one finished cut (frames, shots, hooks and caption) against the brief and answers pass or a short list of fixes.",
        prompt=(
            f"You review one cut for a video editor. Read .claude/skills/{SKILL_NAME}/review.md first and follow it exactly. "
            "Never write, edit or run anything; only read files in this folder and answer in the format review.md gives."
        ),
        tools=["Read", "Glob", "Grep"],
        model="inherit",
        maxTurns=20,
    )

    # With the brand's Epidemic Sound account: its two tools, on top of the built-in ones.
    allowed = TOOLS + list(EPIDEMIC_TOOLS) if finder is not None else TOOLS

    async def guard(input_data: Dict[str, Any], tool_use_id: Optional[str], context: Any) -> Dict[str, Any]:
        name = input_data.get("tool_name")
        tool_input = input_data.get("tool_input") or {}
        if name not in allowed:
            reason = "That tool is not available here."
        elif name == "Bash":
            reason = bash_denial(tool_input.get("command"), ws)
        elif name in FILE_TOOLS:
            reason = path_denial(name, tool_input, ws)
        else:
            reason = None
        print(f"tool {name}{' (refused)' if reason else ''}")
        if not reason and progress is not None:
            progress.step(step_label(name, tool_input))
        if reason:
            return {"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "deny", "permissionDecisionReason": reason}}
        return {}

    options = ClaudeAgentOptions(
        tools=TOOLS,                       # the only built-in tools the agent sees
        allowed_tools=allowed,             # pre-approved; everything else is denied by dontAsk
        mcp_servers={"epidemic": _epidemic_server(finder)} if finder is not None else {},
        permission_mode="dontAsk",         # headless: any call that would prompt is denied
        hooks={"PreToolUse": [HookMatcher(hooks=[guard], on_failure="block")]},  # keeps every call inside the workspace
        cwd=ws,
        setting_sources=["project"],       # only <ws>/.claude (the skill); no user settings
        skills=[SKILL_NAME],
        agents={"reviewer": reviewer},
        model=model,
        max_turns=MAX_TURNS,
        env=_agent_env(api_key, tmp),
        stderr=lambda _line: None,         # never echo CLI output into logs
        # One message from the CLI carries a whole tool result. A frame read from a 4K camera original
        # is a few MB as base64, and the default limit (1 MB) ends the run with CLIJSONDecodeError.
        max_buffer_size=MAX_MESSAGE_BYTES,
    )
    err = None
    tokens: Dict[str, int] = state["tokens"]
    seen: set = set()

    async with ClaudeSDKClient(options=options) as client:
        async def consume() -> None:
            async for msg in client.receive_response():
                if isinstance(msg, AssistantMessage) and msg.usage and msg.message_id not in seen:
                    seen.add(msg.message_id)
                    tokens["inputTokens"] += int(msg.usage.get("input_tokens") or 0)
                    tokens["outputTokens"] += int(msg.usage.get("output_tokens") or 0)
                    tokens["cacheReadTokens"] += int(msg.usage.get("cache_read_input_tokens") or 0)
                    tokens["turns"] += 1
                elif isinstance(msg, ResultMessage):
                    state["result"] = msg

        await client.query(prompt)
        try:
            await asyncio.wait_for(consume(), timeout=budget_sec)
        except asyncio.TimeoutError:
            err = "The edit ran out of time."
            try:  # stop the agent and collect the final result (with its cost)
                await client.interrupt()
                await asyncio.wait_for(consume(), timeout=60)
            except Exception:
                pass
    result = state["result"]
    if result is not None and getattr(result, "is_error", False) and err is None:
        sub = getattr(result, "subtype", "") or ""
        err = "The edit hit its turn limit." if sub == "error_max_turns" else f"The editor stopped with an error ({sub or 'unknown'})."
    return err


# ---- the job -----------------------------------------------------------------------------------


def _workspace(tmp: str, job: Dict[str, Any], files: List[Tuple[str, str]], tracks: List[Tuple[str, str]]) -> str:
    ws = os.path.join(tmp, "job")
    for d in ("footage", "music", "work", "out/previews", ".claude/skills"):
        os.makedirs(os.path.join(ws, d), exist_ok=True)
    skill = os.path.join(ws, ".claude", "skills", SKILL_NAME)
    shutil.copytree(SKILL_DIR, skill)
    # The skill as edited in Admin, if the job carries it (validated with the job); else the baked copy stands.
    edited = write_skill_files(skill, job.get("skillFiles"))
    print(f"job {job['jobId']}: skill {'edited copy (' + str(edited) + ' files)' if edited else 'baked copy'}")
    if job.get("previous"):
        with open(os.path.join(ws, "previous.json"), "w") as f:
            json.dump(previous_for_agent(job["previous"]["manifest"], files, tracks), f, indent=2)
    return ws


def _write_brief(ws: str, job: Dict[str, Any], files: List[Tuple[str, str]]) -> None:
    """job.json, written once the music is in: it lists only the tracks that arrived."""
    arrived = set(os.listdir(os.path.join(ws, "music")))
    with open(os.path.join(ws, "job.json"), "w") as f:
        json.dump(job_brief(job, files, arrived), f, indent=2)


@app.function(secrets=[secret], cpu=8.0, memory=16384, timeout=TIMEOUT_SEC, retries=0)
def run_job(job: Dict[str, Any]) -> None:
    started = time.monotonic()
    _secret()
    out: Dict[str, Any] = {"jobId": job["jobId"], "ok": False, "error": None, "manifest": None,
                           "reply": "Something went wrong while editing, so there is nothing new to watch yet.", "question": None}
    state: Dict[str, Any] = {"result": None, "tokens": {"inputTokens": 0, "outputTokens": 0, "cacheReadTokens": 0, "turns": 0}}
    agent_sec = 0.0
    progress = Progress(job)
    try:
        with tempfile.TemporaryDirectory(prefix="editor-") as tmp:
            files = clip_filenames(job["clips"])
            tracks = music_filenames(job.get("music"))
            ws = _workspace(tmp, job, files, tracks)
            progress.step(f"Downloading {len(files)} {'clip' if len(files) == 1 else 'clips'}")
            _download_all(job["clips"], files, os.path.join(ws, "footage"))
            # Heavy camera originals get a small working copy to look at; render.sh still cuts from the originals.
            if files:
                progress.step(f"Getting {len(files)} {'clip' if len(files) == 1 else 'clips'} ready to watch")
                copies = make_working_copies(ws, [name for name, _ in files], WORKING_COPY_MAX_SEC, print)
                print(f"job {job['jobId']}: {copies['made']} working copies, {copies['kept']} clips used as they are, {copies['seconds']}s")
            got = _download_music(job.get("music") or [], tracks, os.path.join(ws, "music")) if tracks else 0
            _write_brief(ws, job, files)
            # The brand's own Epidemic Sound account, when connected: the agent may bring tracks into music/.
            finder = MusicFinder(EpidemicClient(job["epidemicSoundApiKey"]), os.path.join(ws, "music")) if job.get("epidemicSoundApiKey") else None
            print(f"job {job['jobId']}: {len(files)} clips and {got}/{len(tracks)} tracks downloaded in {time.monotonic() - started:.0f}s")

            budget = min(AGENT_MAX_SEC, TIMEOUT_SEC - (time.monotonic() - started) - 240)
            if budget < 120:
                raise JobError("Downloading the clips took too long to leave time for editing.")
            agent_start = time.monotonic()
            try:
                agent_err = asyncio.run(
                    _run_agent(ws, tmp, build_prompt(job, files, SKILL_NAME), job["model"], job["anthropicApiKey"], budget, state, progress, finder))
            except Exception as err:  # never send a raw message: it could carry CLI output
                agent_err = f"The editor could not run ({type(err).__name__})."
            agent_sec = time.monotonic() - agent_start

            manifest_file = os.path.join(ws, "out", "manifest.json")
            if not os.path.isfile(manifest_file):
                raise JobError(agent_err or "The editor finished without a result.")
            try:
                with open(manifest_file) as f:
                    raw = json.load(f)
            except (ValueError, OSError):
                raise JobError("The editor's result was not valid JSON.") from None
            if finder is not None:
                print(f"job {job['jobId']}: epidemic sound {finder.searches} searches, {len(finder.downloaded)} downloads")
            checked = validate_manifest(raw, files, previous_keys(job.get("previous")), tracks, previous_music(job.get("previous")),
                                        finder.downloaded if finder is not None else None)
            if checked["cuts"]:
                progress.step("Uploading the cut" if len(checked["cuts"]) == 1 else "Uploading the cuts")
            _upload_previews(job, checked["cuts"], ws)
            out.update(ok=True, manifest={"cuts": checked["cuts"]} if checked["cuts"] else None,
                       reply=checked["reply"], question=checked["question"])
    except (JobError, ManifestError) as err:
        out["error"] = str(err)
    except Exception as err:
        out["error"] = f"Unexpected error ({type(err).__name__})."
    progress.close()  # the last step lands before the result, which ends the job
    result = state["result"]
    duration_ms = getattr(result, "duration_ms", None) if result is not None else None
    out["usage"] = extract_usage(result, duration_ms / 1000 if duration_ms else agent_sec, state["tokens"])
    print(json.dumps({"jobId": out["jobId"], "ok": out["ok"], "error": out["error"], "cuts": len((out["manifest"] or {}).get("cuts", [])), "usage": out["usage"]}))
    _callback(job["callbackUrl"], out)
