# Making a cut

Use this when the person wants a video cut (or several). From a request to finished cuts in `out/`. Then `upload.md` for each one.

## Check the video tools (once per session)

Check the tools once: `ffmpeg -version` and
`export PATH="$HOME/.cache/nekter/venv/bin:$PATH"; python3 -c "import numpy, faster_whisper"`. Setup keeps the
Python packages in that venv, so put it first on PATH in every shell command that runs a script. If something is
missing, run `get_editor_setup` and follow its dependency steps, asking before you install anything.

## Set up the job folder

`~/nekter-jobs/<brand-slug>-<YYYY-MM-DD>-<short-name>/` with `footage/`, `music/`, `work/`, `out/previews/`.

- `footage/`: symlink or copy the clips the person points to, flat, with simple file names (no spaces). Never
  modify, move or delete the originals.
- `work/assets.json`: for every file in `footage/` that is in the brand's library, its asset id
  (`{"IMG_0412.mov": "<asset_id>"}`): from `get_asset` when you downloaded it from Assets, or from
  `finish_asset_upload` when you put it there. The upload step needs it.
- Use this folder for everything. Use relative paths inside it, except for the scripts.
- A revision of an earlier cut works in that cut's existing folder.

## Get the brief (every job)

Call `get_edit_brief` for the brand at the start of EVERY job, even a repeat one, so changes made in Settings
apply. Pass the person's request as `request`. Then write, in the job folder:

- `job.json` in exactly the shape `guide/SKILL.md` describes: `kind` (`first_cut`, or `revision`),
  `videoKind` (`reel` or `story`), `brand` `{name, voice}`, `instructions`, `request`, `history` (earlier things
  the person asked for in this job, oldest first, else `[]`), `clips` (the file names in `footage/`),
  `epidemicSound` (the brief's value) and `music` (one entry per
  track: `file`, `title`, `seconds`, `bpm`, `firstBeat`, `beatStrength`, `loudestFrom`).
- `style.md` next to `job.json`, only when the brief's `style` is not null. Read it right after the brief. Where it
  differs from `intake.md`, `hooks.md`, `captions.md` or the profiles, it wins (the request still wins over it).
- The music: download each track from its link with `curl -fsSL -o "music/<file>" "<url>"`, using the `file`
  name the brief gives. Links expire, so download at the start. List in `job.json` only the tracks that arrived.
- No tracks and `epidemicSound` false: the cut is made without music. Tell the person once how to add some: connect
  Epidemic Sound in Settings > AI keys, upload tracks they have the rights to in Settings > Music, or add a sound in
  Instagram when posting.

## Edit

Read `~/.claude/skills/nekter-editor/guide/SKILL.md` and follow it. It is the guide the Nekter cloud editor uses,
and its other files (`intake.md`, `hooks.md`, `captions.md`, `review.md`, `profiles/`) sit next to it. These things
are different here:

- `SK` is `~/.claude/skills/nekter-editor/scripts`. The guide's text about `.claude/skills/...` paths means that.
- A person is present. Where `intake.md` would decide alone or add a `question` to the manifest, ask the person
  instead: the few real questions (what the video is for, the lengths, anything unclear in the footage), all at
  once, up front. Then work to the end without stopping to ask more.
- The `reviewer` step: if you can start subagents, give one the cut's `id`, `hookOptions` and `caption` and tell it
  to read `guide/review.md` and this job folder, then answer in that file's format. Otherwise do that review
  yourself, from `review.md`, one cut at a time. Two reviews at most per cut.
- Epidemic Sound: when the brief's `epidemicSound` is true, set `"epidemicSound": true` in `job.json` and follow
  `guide/epidemic-sound.md`, except that the two tools are the Nekter connector's `search_music` and
  `get_music_download` (pass `brand`; not `mcp__epidemic__*`), the track is saved with the `curl` line
  `get_music_download` returns, and the track you use is passed as `music` to `start_cut_upload`. When it is
  false, never mention Epidemic Sound.
- Speech listening: set `NEKTER_WHISPER_DIR` to `~/.cache/nekter/whisper` for `listen.py`. Run it only after that
  folder holds the model: if the folder does not exist, create it by downloading the model first with
  `python3 -c "from faster_whisper import WhisperModel; WhisperModel('small', device='cpu', compute_type='int8', download_root='$HOME/.cache/nekter/whisper')"`
  (about 500 MB, once; tell the person it is happening). If listening still fails, carry on and say so.
- There are no working copies of big clips as in the cloud. Heavy camera files make `scan.py` and `sample.sh`
  slow, so tell the person when something is taking a while.
- The manifest's `reply` is for the person: say it to them in plain words when you finish. Write
  `out/manifest.json` exactly as the guide says, since the upload step reads it.

## When something goes wrong

If a step fails (setup, a tool, ffmpeg, an upload, a Nekter tool that answers with an error) and one sensible retry or
fix does not solve it, call `report_problem`. It works for everyone who is signed in, whatever is switched off.

- `stage`: `setup`, `footage`, `edit`, `render`, `upload`, `review` or `other`. `summary`: one plain sentence.
- `detail`: the exact error text, the last 40 lines at most. `brand`: the brand's slug, if it is about one.
- `context`: the command or tool name, its exit code and the person's OS. Small facts only.
- Never send file contents, credentials, tokens or environment variables, and nothing from the person's footage.
- Do not report what the person chose not to do, a switch a workspace owner turned off, or an error you already fixed.

Then tell the person in one sentence that the problem was reported to Nekter, and carry on if you can work around it,
or stop and say what is needed. If `report_problem` itself fails, say so once and move on.

## When a cut is finished

Go to `upload.md` for each finished cut. A revision goes the same way (`revisions.md`).
