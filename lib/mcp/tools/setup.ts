/**
 * The two tools that get a person's own Claude Code ready to edit video for a brand: how to install
 * the nekter-editor skill and the video tools it needs on their computer, and the brand's brief
 * (voice, style, music) to edit from. Both sit behind the `reels` switch and only read.
 */
import { z } from "zod";
import { SITE } from "@/lib/site";
import { buildEditBrief } from "../edit-brief";
import { defineTool } from "../registry";
import { SKILL_INSTALL_DIR, SKILL_NAME } from "../skill-bundle";
import { createSkillToken } from "../skill-token";

const DIR = '"$HOME/.claude/skills/nekter-editor"';
/** Python lives in a venv so the install works where `pip install` into the system Python is refused. */
const VENV_PATH = 'PATH="$HOME/.cache/nekter/venv/bin:$PATH"';
const WSL = "Windows: run Claude Code inside WSL (Ubuntu) and use the Debian and Ubuntu commands there. Native Windows is not supported.";

interface Dependency {
  name: string;
  why: string;
  check: string;
  installMac: string[];
  installDebian: string[];
  windows: string;
  note?: string;
}

const ffmpegCheck =
  "ffmpeg -version | head -1 && ffprobe -version | head -1 && ffmpeg -hide_banner -encoders | grep -q libx264 && ffmpeg -hide_banner -filters | grep -qw tile && ffmpeg -hide_banner -filters | grep -qw sidechaincompress && echo ffmpeg ok";

export const DEPENDENCIES: Dependency[] = [
  {
    name: "ffmpeg and ffprobe",
    why: "Cuts, renders and mixes the video. Needs the libx264 encoder and the tile and sidechaincompress filters.",
    check: ffmpegCheck,
    installMac: ["brew install ffmpeg"],
    installDebian: ["sudo apt-get update", "sudo apt-get install -y ffmpeg"],
    windows: WSL,
  },
  {
    name: "python3 3.10 or newer",
    why: "Runs the editing scripts.",
    check: "python3 -c 'import sys; assert sys.version_info >= (3, 10), sys.version; print(\"python\", sys.version.split()[0])'",
    installMac: ["brew install python"],
    installDebian: ["sudo apt-get install -y python3 python3-venv python3-pip"],
    windows: WSL,
  },
  {
    name: "numpy",
    why: "Beat detection and the loudness checks.",
    check: `${VENV_PATH} python3 -c 'import numpy; print("numpy", numpy.__version__)'`,
    installMac: ["python3 -m venv \"$HOME/.cache/nekter/venv\"", "\"$HOME/.cache/nekter/venv/bin/pip\" install numpy"],
    installDebian: ["python3 -m venv \"$HOME/.cache/nekter/venv\"", "\"$HOME/.cache/nekter/venv/bin/pip\" install numpy"],
    windows: WSL,
    note: "Installs into a private folder (~/.cache/nekter/venv) so it never touches the system Python. Every script run then starts with: export PATH=\"$HOME/.cache/nekter/venv/bin:$PATH\"",
  },
  {
    name: "faster-whisper",
    why: "Listens to the clips so people who talk on camera are kept whole. Optional: without it the editor treats every clip as having no speech.",
    check: `${VENV_PATH} python3 -c 'import faster_whisper; print("faster-whisper", faster_whisper.__version__)'`,
    installMac: [
      "\"$HOME/.cache/nekter/venv/bin/pip\" install faster-whisper",
      "\"$HOME/.cache/nekter/venv/bin/python3\" -c \"from faster_whisper import WhisperModel; WhisperModel('small', device='cpu', compute_type='int8', download_root='$HOME/.cache/nekter/whisper')\"",
    ],
    installDebian: [
      "\"$HOME/.cache/nekter/venv/bin/pip\" install faster-whisper",
      "\"$HOME/.cache/nekter/venv/bin/python3\" -c \"from faster_whisper import WhisperModel; WhisperModel('small', device='cpu', compute_type='int8', download_root='$HOME/.cache/nekter/whisper')\"",
    ],
    windows: WSL,
    note: "The last command downloads the speech model, about 500 MB, once. Tell the person before you run it.",
  },
  {
    name: "curl",
    why: "Downloads the skill and the music, and uploads the finished cut.",
    check: "curl --version | head -1",
    installMac: ["brew install curl"],
    installDebian: ["sudo apt-get install -y curl"],
    windows: WSL,
  },
];

export const VERIFY = [
  `ls ${DIR}`,
  `${VENV_PATH} python3 ${DIR}/scripts/music.py | head -3`,
  `bash -n ${DIR}/scripts/render.sh && bash -n ${DIR}/scripts/mix.sh && echo scripts ok`,
];

export const getEditorSetup = defineTool({
  name: "get_editor_setup",
  title: "Set up local video editing",
  description:
    "How to install the nekter-editor skill and the video tools it needs on the user's own computer: a download link (15 minutes), the install commands, and each dependency with a check and install commands. " +
    "Ask the user before installing any software. If the download answers 403, call this again for a fresh link.",
  feature: "reels",
  mode: "read",
  handler: async (_args, ctx) => {
    const { token, expiresAt } = createSkillToken(ctx.user.userId);
    const downloadUrl = `https://${SITE.appHost}/api/mcp/skill?token=${token}`;
    return {
      skill: { name: SKILL_NAME, installDir: SKILL_INSTALL_DIR, downloadUrl, expiresAt: expiresAt.toISOString() },
      install: [`mkdir -p ${DIR}`, `curl -fsSL "${downloadUrl}" | tar -xz -C ${DIR}`, `chmod +x ${DIR}/scripts/*`],
      dependencies: DEPENDENCIES,
      verify: VERIFY,
      next: [
        "Restart Claude Code, or start a new session, so the nekter-editor skill loads.",
        'Then say: "Edit a reel for <brand> from <folder>", with the brand\'s name and the folder that holds the clips.',
        "Run the dependency checks first and install only what is missing, after the person agrees.",
      ],
    };
  },
});

export const getEditBrief = defineTool({
  name: "get_edit_brief",
  title: "Get the edit brief",
  description:
    "What the cloud editor works from for a brand: its name and voice, standing instructions, compiled editing style (null if the brand set none) and active music with one-hour download links. Call it at the start of every local editing job.",
  feature: "reels",
  mode: "read",
  brandScoped: true,
  input: { request: z.string().max(4000).optional().describe("What the person asked for, passed back unchanged for job.json.") },
  handler: async (args, ctx) => buildEditBrief(ctx.brand!, args.request),
});

export const setupTools = [getEditorSetup, getEditBrief];
