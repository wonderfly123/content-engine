/**
 * The nekter-editor skill as a person installs it on their own computer (~/.claude/skills/nekter-editor):
 *
 *   SKILL.md          the local skill (workers/editor/local/SKILL.md)
 *   first-run.md, ... the local skill's other files (every other .md in workers/editor/local)
 *   guide/<path>      the cloud editor's guide: the current text of every editable file (Support > Editor steps)
 *   scripts/<name>    the editing scripts, executable: the cloud editor's, plus the ones only this skill has
 *                     (workers/editor/local/scripts, e.g. media-drive.sh)
 *
 * `buildSkillBundle` is the files; `skillArchive` packs them for GET /api/mcp/skill.
 */
import { SKILL_DEFAULTS } from "@/lib/editor/skill-defaults.generated";
import { LOCAL_SKILL_FILES, LOCAL_SKILL_MD, LOCAL_SKILL_SCRIPTS, SKILL_SCRIPTS } from "@/lib/editor/skill-scripts.generated";
import { currentSkillFiles } from "@/lib/editor/skill-store";
import { tarGz, type TarEntry } from "./tar";

export const SKILL_NAME = "nekter-editor";
export const SKILL_INSTALL_DIR = `~/.claude/skills/${SKILL_NAME}`;

/** Path -> text of every file in the skill. Falls back to the bundled guide if the saved versions can't be read. */
export async function buildSkillBundle(): Promise<Record<string, string>> {
  let guide: Record<string, string>;
  try {
    guide = await currentSkillFiles();
  } catch {
    console.warn("[mcp] the editor skill's saved versions could not be read; the download carries the bundled copy.");
    guide = { ...SKILL_DEFAULTS };
  }
  const out: Record<string, string> = { "SKILL.md": LOCAL_SKILL_MD };
  for (const [name, text] of Object.entries(LOCAL_SKILL_FILES)) out[name] = text;
  for (const [p, text] of Object.entries(guide)) out[`guide/${p}`] = text;
  for (const [name, text] of Object.entries(SKILL_SCRIPTS)) out[`scripts/${name}`] = text;
  for (const [name, text] of Object.entries(LOCAL_SKILL_SCRIPTS)) {
    if (name in SKILL_SCRIPTS) throw new Error(`The local skill script "${name}" has the same name as a cloud editor script; rename one of them.`);
    out[`scripts/${name}`] = text;
  }
  return out;
}

/** The mode a file gets when unpacked: scripts run, the rest are read. */
export const modeFor = (p: string): number => (p.startsWith("scripts/") ? 0o755 : 0o644);

/** The bundle as a .tar.gz, files at the archive's top level (unpack inside the install folder). */
export async function skillArchive(): Promise<Buffer> {
  const files = await buildSkillBundle();
  const entries: TarEntry[] = Object.entries(files)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([p, content]) => ({ path: p, content, mode: modeFor(p) }));
  return tarGz(entries);
}
