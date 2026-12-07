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
import { skillInstallCommands } from "../setup-prompt";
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
    name: "yt-dlp",
    why: "Saves the audio or a reference video from a link the person pastes. Optional like faster-whisper: without it the editor asks for the file instead of a link.",
    check: `${VENV_PATH} yt-dlp --version`,
    installMac: ["brew install yt-dlp"],
    installDebian: ["\"$HOME/.cache/nekter/venv/bin/pip\" install yt-dlp"],
    windows: WSL,
    note: "Optional. Install it only when the person pastes a link and says yes. Debian and Ubuntu use the same private folder as numpy (~/.cache/nekter/venv), so run it with the PATH line first.",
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

export interface MediaDriveSetup {
  name: string;
  mount_path: string;
  check: string;
  setup_command: string;
}

/**
 * The media drive offer for get_editor_setup. It is null on purpose: every workspace shares ONE R2 bucket and a workspace's brands share one key prefix,
 * so no key can be limited to what one editor may see (a member can be limited to some brands). It returns a value only once storage can hand out a
 * credential scoped to one brand's or one workspace's originals. It must never hold a key: the person types it into their own Terminal (media-drive.sh setup).
 */
export function mediaDriveSetup(): MediaDriveSetup | null {
  return null;
}

export const getEditorSetup = defineTool({
  name: "get_editor_setup",
  title: "Set up local video editing",
  description:
    "How to install the nekter-editor skill and the video tools it needs on the user's own computer: a download link (15 minutes), the install commands, and each dependency with a check and install commands. " +
    "`media_drive` is null when the media drive is not available for this organization. " +
    "Ask the user before installing any software. If the download answers 403, call this again for a fresh link.",
  feature: "reels",
  mode: "read",
  handler: async (_args, ctx) => {
    const { token, expiresAt } = createSkillToken(ctx.user.userId);
    const downloadUrl = `https://${SITE.appHost}/api/mcp/skill?token=${token}`;
    return {
      skill: { name: SKILL_NAME, installDir: SKILL_INSTALL_DIR, downloadUrl, expiresAt: expiresAt.toISOString() },
      install: skillInstallCommands(downloadUrl),
      dependencies: DEPENDENCIES,
      media_drive: mediaDriveSetup(),
      verify: VERIFY,
      next: [
        "If ~/nekter-jobs/_learned/my-changes.md exists, this person has changed their copy of the skill: before the install commands, copy ~/.claude/skills/nekter-editor to ~/nekter-jobs/_learned/skill-backup-<today's date>/, and after installing read my-changes.md and offer to put each change back.",
        "Run the dependency checks first and install only what is missing, after the person agrees. faster-whisper and yt-dlp are optional.",
        "Then read ~/.claude/skills/nekter-editor/first-run.md (it is in the skill you just installed) and take the person through it: a guided first session, one step at a time. A new session is not needed for that; read the file directly.",
        'Later, the person says: "Edit a reel for <brand> from <folder>", with the brand\'s name and the folder that holds the clips, and a new session loads the nekter-editor skill by itself.',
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
