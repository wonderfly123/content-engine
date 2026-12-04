/**
 * Finds a brand's listed people (Assets > People, each with a face photo) in its footage and photos with the local face
 * matcher (scripts/people-match/match.py, OpenCV YuNet + SFace), and for videos when they are on screen.
 *
 * Usage:
 *   npx tsx scripts/people-backfill.ts --brand <slug|id> [--dry-run | --go] [--limit N] [--kind video|image]
 *       [--fps 1] [--max-frames 180] [--concurrency 3] [--batch 20] [--force]
 *       [--refs <dir>] [--models-dir scripts/people-match/models] [--python python3] [--env .env.local]
 *
 *   --dry-run (the default) reads the database and storage but writes nothing; it prints what it would tag.
 *   --go      writes tags (source auto) and suggestions. Hand tags are never changed; tags a person removed stay off.
 *   --force   looks again at assets already looked at since every person's photo last changed.
 *   --refs    a local folder with one subfolder per person, named as the person ("refs/Jordan Millhausen/*.jpg"). Its
 *             images are extra reference photos for this run only; nothing is stored. An unknown folder name is an error.
 *
 * Every person's references are all their photos on Assets > People (the main one and the extras). A reference photo
 * the matcher rejects (no face, or several) is reported by name and left out, as long as one is usable.
 * An asset whose link is a web page (an Instagram post) is skipped as "not a file we hold" and counted apart from
 * failures, unless a thumbnail or tagging picture is stored: then that one picture is checked like a photo.
 *
 * Photos use the stored tagging picture (else the original JPEG/PNG/WebP, else the thumbnail). Videos are read through
 * a short-lived link with ffmpeg, one frame per sample (seeking; the file is never downloaded), about 720 px on the
 * long side. One failed asset never stops the run. Exits non-zero when any asset failed.
 */
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { RefsFolder } from "@/lib/assets/people-backfill-rules";
import { startCli } from "./lib/cli-env";
import { fetchPicture, grabFrame, haveFfmpeg, pool, probeDuration, runMatcher } from "./lib/people-frames";

const USAGE =
  "Usage: people-backfill.ts --brand <slug|id> [--dry-run | --go] [--limit N] [--kind video|image] [--fps 1] [--max-frames 180] [--concurrency 3] [--batch 20] [--force] [--refs DIR] [--models-dir DIR] [--python python3] [--env FILE]";
const MATCHER = path.join(__dirname, "people-match", "match.py");

interface Args {
  brand: string;
  go: boolean;
  force: boolean;
  refs: string | null;
  limit: number | null;
  kind: "video" | "image" | null;
  fps: number;
  maxFrames: number;
  concurrency: number;
  batch: number;
  modelsDir: string;
  python: string;
}

function parseArgs(argv: string[]): Args {
  const a: Args = { brand: "", go: false, force: false, refs: null, limit: null, kind: null, fps: 1, maxFrames: 180, concurrency: 3, batch: 20, modelsDir: path.join(__dirname, "people-match", "models"), python: "python3" };
  const num = (v: string | undefined, name: string, lo: number, hi: number) => {
    const n = Number(v);
    if (!Number.isFinite(n) || n < lo || n > hi) throw new Error(`${name} must be a number from ${lo} to ${hi}. ${USAGE}`);
    return n;
  };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    const v = () => argv[++i];
    if (k === "--brand") a.brand = v() ?? "";
    else if (k === "--go") a.go = true;
    else if (k === "--dry-run") a.go = false;
    else if (k === "--force") a.force = true;
    else if (k === "--refs") a.refs = path.resolve(v() ?? "");
    else if (k === "--limit") a.limit = Math.floor(num(v(), "--limit", 1, 1_000_000));
    else if (k === "--kind") {
      const kind = v();
      if (kind !== "video" && kind !== "image") throw new Error(`--kind must be video or image. ${USAGE}`);
      a.kind = kind;
    } else if (k === "--fps") a.fps = num(v(), "--fps", 0.05, 10);
    else if (k === "--max-frames") a.maxFrames = Math.floor(num(v(), "--max-frames", 1, 2000));
    else if (k === "--concurrency") a.concurrency = Math.floor(num(v(), "--concurrency", 1, 16));
    else if (k === "--batch") a.batch = Math.floor(num(v(), "--batch", 1, 500));
    else if (k === "--models-dir") a.modelsDir = path.resolve(v() ?? "");
    else if (k === "--python") a.python = v() ?? "";
    else throw new Error(`Unknown option ${k}. ${USAGE}`);
  }
  if (!a.brand.trim()) throw new Error(`--brand is required. ${USAGE}`);
  if (!a.python) throw new Error(`--python needs a program. ${USAGE}`);
  return a;
}

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  startCli(argv);
  const args = parseArgs(argv);
  // After the env file is loaded: these read DATABASE_URL and the R2 settings.
  const { and, asc, eq, inArray } = await import("drizzle-orm");
  const { db } = await import("@/lib/db");
  const { assets, brandPeople, brands } = await import("@/lib/db/schema");
  const { headObject, presignGet, R2_URI_PREFIX } = await import("@/lib/storage/r2");
  const { referencePhotosByPerson } = await import("@/lib/assets/people-photos");
  const { classifySource, planRefs, unknownRefsMessage } = await import("@/lib/assets/people-backfill-rules");
  const { frameKey } = await import("@/lib/storage/keys");
  const { upsertAutoMatches } = await import("@/lib/assets/people-auto");
  const { matcherOutputSchema, sampleTimes, toAutoMatches } = await import("@/lib/assets/people-match-results");
  const { describeRanges } = await import("@/lib/assets/people-ranges");

  const link = (url: string | null, seconds: number): string | null =>
    !url ? null : url.startsWith(R2_URI_PREFIX) ? presignGet(url.slice(R2_URI_PREFIX.length), seconds) : /^https:\/\//i.test(url) ? url : null;

  // ---- brand and people
  const isId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(args.brand);
  const found = await db.select().from(brands).where(isId ? eq(brands.id, args.brand) : eq(brands.slug, args.brand));
  if (found.length !== 1) throw new Error(found.length === 0 ? `No brand "${args.brand}".` : `Several brands are called "${args.brand}"; pass the brand id instead.`);
  const brand = found[0];
  const people = await db.select().from(brandPeople).where(eq(brandPeople.brandId, brand.id)).orderBy(asc(brandPeople.name));
  if (people.length === 0) throw new Error(`${brand.name} has no people on Assets > People.`);
  const stored = await referencePhotosByPerson(brand.id);
  // --refs: one subfolder per person; its images are extra references for this run only.
  let localRefs = new Map<string, string[]>();
  if (args.refs) {
    const folders: RefsFolder[] = [];
    try {
      for (const entry of await readdir(args.refs, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
        const dir = path.join(args.refs, entry.name);
        folders.push({ name: entry.name, files: (await readdir(dir)).sort().map((f) => path.join(dir, f)) });
      }
    } catch {
      throw new Error(`Could not read the --refs folder ${args.refs}.`);
    }
    const plan = planRefs(folders, people);
    if (plan.unknown.length) throw new Error(unknownRefsMessage(plan.unknown, people));
    localRefs = plan.byPerson;
    for (const p of people) if (localRefs.has(p.id)) console.log(`  --refs: ${localRefs.get(p.id)!.length} extra reference image(s) for ${p.name}.`);
  }
  const noPhoto = people.filter((p) => !stored.get(p.id)?.length && !localRefs.get(p.id)?.length);
  if (noPhoto.length) throw new Error(`Add a face photo on Assets > People for: ${noPhoto.map((p) => p.name).join(", ")}. Every listed person needs at least one.`);
  if (!(await haveFfmpeg())) throw new Error("ffmpeg and ffprobe are needed (brew install ffmpeg).");
  const nameOf = new Map(people.map((p) => [p.id, p.name]));
  const photosChanged = Math.max(...people.map((p) => (p.photoUpdatedAt ?? p.createdAt).getTime()));

  const jobDir = await mkdtemp(path.join(tmpdir(), `people-backfill-${brand.slug}-`));
  const refsDir = path.join(jobDir, "references");
  await mkdir(refsDir);
  console.log(`${args.go ? "Writing" : "Dry run (nothing is written)"} for ${brand.name}. Job folder: ${jobDir}`);
  let stopping = false;
  process.on("SIGINT", () => {
    if (stopping) process.exit(130);
    stopping = true;
    console.log("\nStopping after this batch (Ctrl-C again to quit now).");
  });

  try {
    // ---- reference photos, checked by the matcher before any footage is read
    // Each person's photos (the main one, the extras, then --refs images) go to the matcher together. A photo it
    // rejects is named and left out; only a person with no usable photo at all stops the run.
    const references = [];
    const refLabel = new Map<string, string>(); // file name -> what to call it in a message
    for (const p of people) {
      const images: string[] = [];
      const fromStore = stored.get(p.id) ?? [];
      for (let i = 0; i < fromStore.length; i++) {
        const file = path.join(refsDir, `${p.id}-${i}.jpg`);
        const label = `${p.name}'s ${i === 0 ? "main photo" : `extra photo ${i}`}`;
        if (await fetchPicture(link(fromStore[i], 600) ?? "", file)) {
          images.push(file);
          refLabel.set(path.basename(file), label);
        } else console.log(`  Could not download ${label}; leaving it out.`);
      }
      const fromFolder = localRefs.get(p.id) ?? [];
      for (let i = 0; i < fromFolder.length; i++) {
        const file = path.join(refsDir, `${p.id}-local-${i}${path.extname(fromFolder[i]).toLowerCase()}`);
        await copyFile(fromFolder[i], file);
        images.push(file);
        refLabel.set(path.basename(file), `${p.name}'s --refs image ${path.basename(fromFolder[i])}`);
      }
      if (images.length === 0) throw new Error(`Could not download any photo of ${p.name}.`);
      references.push({ personId: p.id, images });
    }
    const check = await matchJob({ references, items: [] }, "check");
    for (const r of check.references) for (const e of r.errors) console.log(`  Left out ${refLabel.get(e.image) ?? e.image}: ${e.error}.`);
    const unusable = check.references.filter((r) => r.error);
    if (unusable.length) throw new Error(`No usable photo for: ${unusable.map((r) => nameOf.get(r.personId)).join(", ")}. Use a photo of one clear face.`);
    console.log(`Reference photos in use: ${check.references.map((r) => `${nameOf.get(r.personId)} ${r.imagesUsed}`).join(", ")}.`);
    const checked = people.map((p) => p.id);

    // ---- assets to look at
    const kinds = args.kind ? [args.kind] : (["video", "image"] as const);
    const rows = await db
      .select({ id: assets.id, kind: assets.kind, label: assets.label, storageUrl: assets.storageUrl, thumbnailUrl: assets.thumbnailUrl, durationSec: assets.durationSec, mimeType: assets.mimeType, sourcePath: assets.sourcePath, peopleMatchedAt: assets.peopleMatchedAt })
      .from(assets)
      .where(and(eq(assets.brandId, brand.id), eq(assets.archived, false), inArray(assets.kind, [...kinds])))
      .orderBy(asc(assets.createdAt), asc(assets.id));
    const todo = rows.filter((r) => args.force || !r.peopleMatchedAt || r.peopleMatchedAt.getTime() < photosChanged).slice(0, args.limit ?? undefined);
    console.log(`${rows.length} assets; ${todo.length} to look at (the rest were looked at since the photos last changed, or are over --limit).`);

    // tagged / suggested: new or updated automatic rows; hand: already tagged by hand (left as is, times filled in).
    const tally = new Map(people.map((p) => [p.id, { tagged: 0, suggested: 0, hand: 0, seconds: 0 }]));
    const failed: Array<{ id: string; label: string; error: string }> = [];
    // Assets with no file of ours to read: reported apart from failures, and they never make the run exit 1.
    const skipped: Array<{ id: string; label: string; reason: string }> = [];
    const report: Array<Record<string, unknown>> = [];
    let done = 0;

    for (let b = 0; b < todo.length && !stopping; b += args.batch) {
      const batch = todo.slice(b, b + args.batch);
      const framesDir = path.join(jobDir, `batch-${b / args.batch}`);
      await mkdir(framesDir);
      try {
        // Pictures for each asset of the batch, a few assets at a time.
        const prepared = await pool(batch, args.concurrency, async (asset) => {
          const dir = path.join(framesDir, asset.id);
          await mkdir(dir);
          try {
            // An Instagram post and the like has a page link, not a file. Skip it (not a failure) unless a thumbnail
            // or tagging picture is stored: that one picture is then checked like a photo.
            const facts = { storageUrl: asset.storageUrl, thumbnailUrl: asset.thumbnailUrl, sheetStored: false };
            let source = classifySource(facts);
            if (source.use === "skip") {
              facts.sheetStored = await headObject(frameKey(brand.workspaceId, asset.id, "sheet")).then((h) => Boolean(h), () => false);
              source = classifySource(facts);
            }
            if (source.use === "skip") return { asset, skipped: source.reason };
            if (source.use === "picture") {
              const file = path.join(dir, "0.jpg");
              const urls = [facts.sheetStored ? presignGet(frameKey(brand.workspaceId, asset.id, "sheet"), 600) : null, link(asset.thumbnailUrl, 600)];
              for (const url of urls) if (url && (await fetchPicture(url, file))) return { asset, frames: [{ path: file, t: 0 }], interval: 0, duration: null, viaPicture: true };
              return { asset, error: "no picture could be read" };
            }
            if (asset.kind === "image") {
              const file = path.join(dir, "0.jpg");
              const candidates = [
                asset.sourcePath ? presignGet(frameKey(brand.workspaceId, asset.id, "sheet"), 600) : null,
                /^image\/(jpeg|png|webp)$/i.test(asset.mimeType ?? "") ? link(asset.storageUrl, 600) : null,
                link(asset.thumbnailUrl, 600),
              ];
              for (const url of candidates) if (url && (await fetchPicture(url, file))) return { asset, frames: [{ path: file, t: 0 }], interval: 0, duration: null };
              return { asset, error: "no picture could be read" };
            }
            const url = link(asset.storageUrl, 3600);
            if (!url) return { asset, error: "the video has no readable link" };
            const duration = asset.durationSec && asset.durationSec > 0 ? asset.durationSec : await probeDuration(url);
            const plan = sampleTimes(duration, args.fps, args.maxFrames);
            const grabbed = await pool(plan.times, 4, async (t, i) => {
              const file = path.join(dir, `${i}.jpg`);
              return (await grabFrame(url, t, file)) ? { path: file, t } : null;
            });
            const frames = grabbed.filter((f): f is { path: string; t: number } => f !== null);
            if (frames.length === 0) return { asset, error: "no frames could be read" };
            return { asset, frames, interval: plan.interval, duration };
          } catch (err) {
            return { asset, error: (err as Error).message };
          }
        });
        const ready = prepared.filter((p): p is Extract<typeof p, { frames: unknown }> => "frames" in p);
        for (const p of prepared) {
          if ("skipped" in p && p.skipped) skipped.push({ id: p.asset.id, label: p.asset.label, reason: p.skipped });
          else if ("error" in p && p.error) failed.push({ id: p.asset.id, label: p.asset.label, error: p.error });
        }
        if (ready.length === 0) continue;

        const out = await matchJob({ references, items: ready.map((p) => ({ id: p.asset.id, frames: p.frames })) }, `batch-${b / args.batch}`);
        const byId = new Map(out.items.map((i) => [i.id, i]));
        const results = [];
        for (const p of ready) {
          const item = byId.get(p.asset.id);
          if (!item || item.framesRead === 0) {
            failed.push({ id: p.asset.id, label: p.asset.label, error: "the matcher could not read its pictures" });
            continue;
          }
          const matches = toAutoMatches(item, { kind: p.asset.kind === "video" && !("viaPicture" in p) ? "video" : "image", interval: p.interval, durationSec: p.duration });
          results.push({ assetId: p.asset.id, matches });
          report.push({ assetId: p.asset.id, kind: p.asset.kind, frames: item.framesRead, faces: item.facesSeen, matches });
        }
        // A dry run still reads the existing tags, so it says which are hand tags and which were removed by hand.
        const written = await upsertAutoMatches(brand.id, results, checked, { dryRun: !args.go });
        const labelOf = new Map(ready.map((p) => [p.asset.id, p.asset.label || p.asset.id]));
        for (const w of written.plan.writes) {
          const t = tally.get(w.personId);
          if (!t) continue;
          if (w.action === "fill_hand_tag") t.hand += 1;
          else t[w.status] += 1;
          if (w.status === "tagged" || w.action === "fill_hand_tag") t.seconds += w.secondsOnScreen ?? 0;
          const verb = w.action === "fill_hand_tag" ? "already tagged by hand:" : w.status === "tagged" ? "tag" : "suggest";
          const when = describeRanges(w.ranges, 3);
          console.log(`  ${args.go || w.action === "fill_hand_tag" ? "" : "would "}${verb} ${nameOf.get(w.personId)} in "${labelOf.get(w.assetId)}" (${w.confidence.toFixed(2)})${when ? `, ${when}` : ""}`);
        }
        if (written.plan.rejectedKept) console.log(`  ${written.plan.rejectedKept} match(es) left off: someone removed them by hand.`);
        if (written.plan.clears.length) console.log(`  ${args.go ? "Removed" : "Would remove"} ${written.plan.clears.length} earlier automatic tag(s) no longer found.`);
      } catch (err) {
        // The whole batch failed (the matcher stopped): its assets count as failed and the run goes on.
        for (const asset of batch) if (!failed.some((f) => f.id === asset.id) && !skipped.some((s) => s.id === asset.id)) failed.push({ id: asset.id, label: asset.label, error: (err as Error).message });
        console.error(`  Batch failed: ${(err as Error).message}`);
      } finally {
        await rm(framesDir, { recursive: true, force: true });
        done += batch.length;
        console.log(`${done}/${todo.length} done, ${failed.length} failed, ${skipped.length} skipped.`);
      }
    }

    // ---- summary
    console.log(`\n${args.go ? "Done" : "Dry run done (nothing written)"}: ${done - skipped.length} assets looked at, ${failed.length} failed, ${skipped.length} skipped.`);
    let minutes = 0;
    for (const p of people) {
      const t = tally.get(p.id)!;
      minutes += t.seconds / 60;
      console.log(`  ${p.name}: ${t.tagged} tagged, ${t.suggested} suggested, ${t.hand} already tagged by hand, ${clock(t.seconds)} on screen`);
    }
    console.log(`  Total on screen: ${minutes.toFixed(1)} minutes.`);
    for (const f of failed.slice(0, 20)) console.log(`  failed: ${f.label || f.id} (${f.error})`);
    if (failed.length > 20) console.log(`  ...and ${failed.length - 20} more failures (see the report).`);
    if (skipped.length) console.log(`  skipped: ${skipped.length} (${[...new Set(skipped.map((s) => s.reason))].join("; ")}). They are listed in the report.`);
    const reportFile = path.join(jobDir, "report.json");
    await writeFile(reportFile, JSON.stringify({ brand: brand.slug, wrote: args.go, at: new Date().toISOString(), looked: done - skipped.length, failed, skipped, people: people.map((p) => ({ id: p.id, name: p.name, ...tally.get(p.id) })), assets: report }, null, 2));
    console.log(`Report: ${reportFile}`);
    return failed.length ? 1 : 0;
  } finally {
    await rm(refsDir, { recursive: true, force: true });
  }

  async function matchJob(job: { references: unknown[]; items: unknown[] }, name: string) {
    const jobFile = path.join(jobDir, `${name}.job.json`);
    const outFile = path.join(jobDir, `${name}.result.json`);
    await writeFile(jobFile, JSON.stringify(job));
    try {
      await runMatcher(args.python, MATCHER, args.modelsDir, jobFile, outFile);
      const parsed = matcherOutputSchema.safeParse(JSON.parse(await readFile(outFile, "utf8")));
      if (!parsed.success) throw new Error("The matcher's result was not in the expected shape.");
      return parsed.data;
    } finally {
      await rm(jobFile, { force: true });
      await rm(outFile, { force: true });
    }
  }
}

main()
  .then((code) => process.exit(code))
  .catch((err) => {
    console.error((err as Error).message);
    process.exit(1);
  });
