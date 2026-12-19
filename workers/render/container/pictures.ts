/**
 * The `pictures` job in the container: each clean slide read from its link, framed and its text drawn (src/pictures.ts), the JPEG
 * checked for its size and PUT to its output link. One slide at a time (a picture takes well under a second). Errors that
 * come back never include a link.
 */
import { stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pictureArgs, pictureCheckArgs, PICTURE_WIDTH, type PicturesJob, type PicturesResult } from "../src/pictures.ts";
import { FONT_FILE } from "../src/plan.ts";
import { layoutPictureText } from "../src/text.ts";
import { JobError } from "./exec.ts";
import { ffmpeg, ffprobe, putFile, type Ctx } from "./shared.ts";

export async function pictures(job: PicturesJob, ctx: Ctx): Promise<Omit<PicturesResult, "computeSeconds">> {
  const out: PicturesResult["pictures"] = [];
  for (let i = 0; i < job.slides.length; i++) {
    const slide = job.slides[i];
    const n = String(i + 1).padStart(2, "0");
    const layout = slide.text ? layoutPictureText(slide.text, job.height) : null;
    // Each line in its own file: no words ever enter a filter string.
    const files = layout ? layout.lines.map((_, l) => join(ctx.dir, `picture${n}-${l}.txt`)) : [];
    if (layout) await Promise.all(layout.lines.map((line, l) => writeFile(files[l], line.text)));
    const file = join(ctx.dir, `picture${n}.jpg`);
    try {
      await ffmpeg(ctx, pictureArgs(slide.url, job.height, layout && { layout, files, fontFile: process.env.RENDER_FONT_FILE || FONT_FILE, shotStart: 0 }, file, slide.crop, slide.picture));
    } catch (e) {
      if (e instanceof JobError && /failed:/.test(e.message)) throw new JobError(`Picture ${i + 1} could not be read or drawn. ${e.message}`);
      throw e;
    }
    const probed = JSON.parse((await ffprobe(ctx, pictureCheckArgs(file))).stdout) as { streams?: Array<{ width?: number; height?: number }> };
    const width = Number(probed.streams?.[0]?.width);
    const height = Number(probed.streams?.[0]?.height);
    if (width !== PICTURE_WIDTH || height !== job.height) throw new JobError(`Picture ${i + 1} came out ${width}x${height} instead of ${PICTURE_WIDTH}x${job.height}.`);
    await putFile(ctx, slide.output.url, file, slide.output.contentType);
    out.push({ sizeBytes: (await stat(file)).size, width, height, ...(slide.crop ? { cropped: true } : {}), ...(slide.picture ? { fitted: true } : {}) });
  }
  return { ok: true, pictures: out };
}
