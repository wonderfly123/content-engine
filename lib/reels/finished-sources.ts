/**
 * Which footage a locally made cut was built from: the file names in the cut's clip list (EDL), for filing the
 * finished video with the event and tags of those clips (lib/assets/finished.ts). Reading the list is best effort:
 * a cut without one is simply filed without an inherited event.
 */
import { promises as fs } from "node:fs";
import path from "node:path";
import { parseEdl } from "./clips";
import { resolveInCuts } from "./store";

/** The stable id of a local cut: the same cut filed twice is one asset. */
export const localCutKey = (job: string, cutId: string): string => `local:${job}:${cutId}`;

/** Distinct file names of the clips a cut uses, in order of first use. */
export function sourceNamesOf(edlText: string): string[] {
  return [...new Set(parseEdl(edlText).map((c) => path.basename(c.file)))];
}

/** `edl` is the cut's clip list, relative to the job's `_cuts` folder (the row's `cut.local.edl`). */
export async function sourceFilesOfCut(job: string, edl: string | undefined): Promise<{ names: string[]; clipCount: number }> {
  try {
    if (!edl) return { names: [], clipCount: 0 };
    const text = await fs.readFile(resolveInCuts(job, edl), "utf8");
    return { names: sourceNamesOf(text), clipCount: parseEdl(text).length };
  } catch {
    return { names: [], clipCount: 0 };
  }
}
