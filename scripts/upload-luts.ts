/**
 * Puts the colour grades (.cube, LUT_NAMES) from /Volumes/Seagate/shared/luts into storage at shared/luts/<name>.cube, where a
 * cloud render (render_preview `lut`) reads them. Safe to run again: a LUT already there with the same content (its ETag is the
 * MD5 of a single-part upload) is skipped.
 *
 *   npx tsx scripts/upload-luts.ts [folder] [--env <file>]
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { startCli } from "./lib/cli-env";

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  startCli(argv);
  const { LUT_NAMES, lutKey } = await import("@/lib/builder/luts");
  const { headObject, presignPut } = await import("@/lib/storage/r2");
  const folder = resolve(argv[0] ?? "/Volumes/Seagate/shared/luts");
  let uploaded = 0;
  for (const name of LUT_NAMES) {
    const body = readFileSync(join(folder, `${name}.cube`));
    const key = lutKey(name);
    const head = await headObject(key);
    const md5 = createHash("md5").update(body).digest("hex");
    if (head && head.size === body.length && head.etag?.replace(/"/g, "") === md5) {
      console.log(`${name}: already there`);
      continue;
    }
    const res = await fetch(presignPut(key, 600), { method: "PUT", body, headers: { "Content-Type": "application/octet-stream" } });
    if (!res.ok) throw new Error(`Upload failed for ${name} (HTTP ${res.status})`);
    uploaded++;
    console.log(`${name}: uploaded (${body.length} bytes)`);
  }
  console.log(`${LUT_NAMES.length} LUTs in storage (${uploaded} uploaded).`);
}

main().then(() => process.exit(0)).catch((err) => { console.error(err instanceof Error ? err.message : err); process.exit(1); });
