/** The bundled scripts and local skill file match the repo copies (run `npm run skill:gen` after editing them). */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { LOCAL_SKILL_FILES, LOCAL_SKILL_MD, SKILL_SCRIPTS } from "../skill-scripts.generated";

const ROOT = path.resolve(__dirname, "../../..");
const SCRIPTS = path.join(ROOT, "workers/editor/skill/scripts");
const LOCAL = path.join(ROOT, "workers/editor/local");
const localExtras = readdirSync(LOCAL).filter((n) => n.endsWith(".md") && n !== "SKILL.md");
const onDisk = readdirSync(SCRIPTS).filter((n) => /\.(py|sh)$/.test(n));

describe("bundled skill scripts", () => {
  it("cover exactly the .py and .sh files in workers/editor/skill/scripts", () => {
    expect(Object.keys(SKILL_SCRIPTS).sort()).toEqual([...onDisk].sort());
  });
  it.each(onDisk)("%s matches the repo copy", (name) => {
    expect(SKILL_SCRIPTS[name]).toBe(readFileSync(path.join(SCRIPTS, name), "utf8"));
  });
  it("the local skill matches workers/editor/local/SKILL.md", () => {
    expect(LOCAL_SKILL_MD).toBe(readFileSync(path.join(ROOT, "workers/editor/local/SKILL.md"), "utf8"));
  });
  it("the local skill is the nekter-editor skill, short, with no em dashes", () => {
    expect(LOCAL_SKILL_MD).toMatch(/^---\nname: nekter-editor\ndescription: Use when /);
    expect(LOCAL_SKILL_MD.split("\n").length).toBeLessThanOrEqual(200);
    expect(LOCAL_SKILL_MD).not.toContain("—");
  });
  it("bundles every other .md in workers/editor/local, unchanged", () => {
    expect(Object.keys(LOCAL_SKILL_FILES).sort()).toEqual([...localExtras].sort());
    for (const n of ["first-run.md", "links.md", "reference-copy.md", "voice-over.md"]) expect(localExtras).toContain(n);
    for (const n of localExtras) expect(LOCAL_SKILL_FILES[n]).toBe(readFileSync(path.join(LOCAL, n), "utf8"));
  });
  it("the walkthrough files are short, plain and have no em dashes", () => {
    for (const [n, text] of Object.entries(LOCAL_SKILL_FILES)) {
      expect(text.split("\n").length, n).toBeLessThan(200);
      expect(text, n).not.toContain("—");
    }
  });
  it("the first session is a training that starts by default: a welcome, three core steps, extras after, skipped only in words", () => {
    expect(LOCAL_SKILL_MD).toMatch(/No such file: this person has not been\s+welcomed/);
    expect(LOCAL_SKILL_MD).toMatch(/`welcome\.md`[^\n]*BEFORE anything else/);
    const welcome = LOCAL_SKILL_FILES["welcome.md"];
    expect(welcome).toMatch(/Before we send you off on your own, let's go through a short training/);
    expect(welcome).toMatch(/it is the default, not an offer/);
    expect(welcome).toMatch(/nothing is ever posted from here/);
    expect(welcome).toMatch(/write `first-run\.json` right away/);
    expect(welcome).toMatch(/"guided": "skipped", "finished": true/);
    expect(welcome).toMatch(/is NOT a skip/);
    const run = LOCAL_SKILL_FILES["first-run.md"];
    expect(run).toMatch(/The core is Stages 1 to 3/);
    expect(run).toMatch(/Stages 4 to 11 are extras/);
    expect(run).toMatch(/"core": true/);
    expect(run).toMatch(/`request` in the progress file/);
    expect(run).toMatch(/Go find a reel you like/);
    expect(run).not.toMatch(/Never\s+list the stages ahead of time/);
  });
  it("SKILL.md points at each walkthrough file and the learned file", () => {
    for (const n of ["welcome.md", "first-run.md", "links.md", "reference-copy.md", "voice-over.md", "editing.md", "upload.md", "revisions.md", "library.md", "_learned/<brand-slug>.md"]) expect(LOCAL_SKILL_MD).toContain(n);
    expect(LOCAL_SKILL_MD).toMatch(/description: .*check my notes/);
  });
  it("SKILL.md is a short front door that routes to one file per request and teaches Make it yours", () => {
    expect(LOCAL_SKILL_MD.split("\n").length).toBeLessThan(100);
    expect(LOCAL_SKILL_MD).toContain("This file is only the front door.");
    expect(LOCAL_SKILL_MD).toMatch(/\| The person wants \| Read \|/);
    expect(LOCAL_SKILL_MD).toMatch(/description: .*make it yours/);
    expect(LOCAL_SKILL_MD).toContain("## Make it yours");
    expect(LOCAL_SKILL_MD).toContain("_learned/my-changes.md");
    expect(LOCAL_SKILL_MD).not.toMatch(/the next\s+setup replaces them/);
    for (const n of ["editing.md", "upload.md", "revisions.md", "library.md"]) expect(localExtras, n).toContain(n);
    expect(LOCAL_SKILL_FILES["editing.md"]).toContain("## Set up the job folder");
    expect(LOCAL_SKILL_FILES["editing.md"]).toContain("## When something goes wrong");
    expect(LOCAL_SKILL_FILES["upload.md"]).toContain("`start_cut_upload`");
    expect(LOCAL_SKILL_FILES["revisions.md"]).toContain("`list_cuts`");
    expect(LOCAL_SKILL_FILES["library.md"]).toContain("`start_asset_upload`");
    expect(LOCAL_SKILL_FILES["first-run.md"]).toMatch(/from now on always/);
    expect(LOCAL_SKILL_FILES["cleanup.md"]).toContain("my-changes.md");
  });
  it("is about organic content at scale: video first, carousels and picture posts, batches and weeks, for whatever brands the person has", () => {
    expect(LOCAL_SKILL_MD).toMatch(/description: Use when making organic content for a Nekter brand at scale/);
    for (const n of ["carousel.md", "scale.md", "media-drive.md"]) {
      expect(LOCAL_SKILL_MD, n).toContain(`\`${n}\``);
      expect(localExtras, n).toContain(n);
    }
    // Nekter is multi-brand through list_brands: nothing from the Wonderfly skill this was ported from may be left in.
    for (const [n, text] of [["SKILL.md", LOCAL_SKILL_MD], ...Object.entries(LOCAL_SKILL_FILES)]) expect(text, n).not.toMatch(/wonderfly|\bArena\b|Bubble Ball|Claude queue/i);
    const welcome = LOCAL_SKILL_FILES["welcome.md"];
    expect(welcome).toMatch(/The training always starts with a vertical video/);
    const run = LOCAL_SKILL_FILES["first-run.md"];
    expect(run).toMatch(/The core is always a vertical\s+video/);
    // The carousel is the last extra, so progress saved before it existed keeps its stage numbers.
    expect(run).toMatch(/\n10\. Voice-over/);
    expect(run).toMatch(/## Stage 11 \(extra\): a carousel/);
    expect(run).toMatch(/## Stage 12: wrap up/);
  });
  it("learns over time in two files, sends deliberate changes to the skill's own files, and a learned note never loosens a rule", () => {
    expect(LOCAL_SKILL_MD).toContain("## You get better over time");
    expect(LOCAL_SKILL_MD).toContain("`_learned/workflow.md`");
    expect(LOCAL_SKILL_MD).toMatch(/A change the\s+person asks for to how the skill itself works goes in the skill's own files/);
    expect(LOCAL_SKILL_MD).toMatch(/A learned note never loosens a rule in this file/);
    expect(LOCAL_SKILL_FILES["cleanup.md"]).toContain("`workflow.md`");
  });
  it("a carousel or picture post is uploaded for review with its own tools, metadata removed, and never changes kind", () => {
    const carousel = LOCAL_SKILL_FILES["carousel.md"];
    for (const tool of ["start_carousel_upload", "finish_carousel_upload"]) {
      expect(carousel).toContain(`\`${tool}\``);
      expect(LOCAL_SKILL_MD).toContain(`\`${tool}\``);
    }
    expect(carousel).toContain("-map_metadata -1");
    expect(carousel).toMatch(/Never send an original/);
    expect(carousel).toMatch(/A single\s+picture stays a single picture and a carousel stays a carousel/);
    expect(carousel).toMatch(/nothing is posted until they accept it, then approve and schedule it in Final review/);
    expect(carousel).toMatch(/Send each picture whole\. Never crop it to the post's shape/);
    expect(carousel).toContain("crop='trunc(min(iw,4096)/2)*2':'trunc(min(ih,4096)/2)*2'");
    expect(carousel).not.toMatch(/crop=1080:1350/);
    expect(carousel).toMatch(/Never draw words into a picture/);
    expect(carousel).not.toMatch(/Add it with ffmpeg `drawtext`/);
    expect(LOCAL_SKILL_FILES["posting.md"]).toMatch(/there is no cover and no Reel type/);
  });
  it("the media drive is offered only when the server says so, is read only, and its key never reaches Claude", () => {
    const drive = LOCAL_SKILL_FILES["media-drive.md"];
    expect(drive).toMatch(/`null`: the drive is not available for this workspace\. Do not offer it/);
    expect(drive).toMatch(/The person runs the setup themselves, in their own Terminal, never through you/);
    expect(drive).toMatch(/The key is never yours/);
    expect(drive).toMatch(/you never choose footage by browsing it/);
    expect(drive).toMatch(/Link, never copy/);
    expect(LOCAL_SKILL_MD).toMatch(/The media drive is read only: never write, move or delete on it, never browse it for footage, never copy files\s+off it, and never touch its key/);
    expect(LOCAL_SKILL_MD).toMatch(/Never offer it before you have checked/);
  });
});
