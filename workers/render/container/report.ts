/** The quality report of a render job, made on the finished local file (src/report.ts has the argument lists and the parsing). */
import { join } from "node:path";
import { detectArgs, sheetArgs, parseDetect, type RenderReport, type ReportResult } from "../src/report.ts";
import { JobError } from "./exec.ts";
import { ffmpeg, putFile, type Ctx } from "./shared.ts";

/** Black and frozen stretches, loudness and true peak of `file`, and every frame sheet made and PUT to its link. One ffmpeg run at a time. */
export async function runReport(report: RenderReport, file: string, cutSeconds: number, ctx: Ctx): Promise<ReportResult> {
  const found = parseDetect((await ffmpeg(ctx, detectArgs(file))).stderr, cutSeconds);
  let uploaded = 0;
  for (const [i, sheet] of report.sheets.entries()) {
    const jpg = join(ctx.dir, `sheet-${String(i + 1).padStart(2, "0")}.jpg`);
    await ffmpeg(ctx, sheetArgs(file, sheet, cutSeconds, jpg)).catch((e: unknown) => {
      if (e instanceof JobError && /failed:/.test(e.message)) throw new JobError(`Report sheet ${i + 1} could not be made. ${e.message}`);
      throw e;
    });
    await putFile(ctx, sheet.url, jpg, "image/jpeg");
    uploaded++;
  }
  return { ...found, sheets: uploaded };
}
