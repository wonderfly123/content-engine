/** The upload panel's failure report for a batch (files that never became assets): validation and the email. */
import { z } from "zod";
import { sendAlertEmail, type AlertResult } from "@/lib/mail/alert-mail";
import { RateLimiter } from "./rate-limit";

export const STAGES = ["type", "size", "start", "upload", "complete", "other"] as const;

export const reportSchema = z.object({
  brandId: z.string().uuid(),
  files: z
    .array(z.object({ name: z.string().trim().min(1).max(255), size: z.number().int().nonnegative().max(1e13), stage: z.enum(STAGES), message: z.string().trim().max(500) }))
    .min(1)
    .max(100),
});
export type UploadReport = z.infer<typeof reportSchema>;

/** Five reports per user per 10 minutes (per server instance). */
export const reportLimiter = new RateLimiter(5, 10 * 60_000);

const clip = (s: string, n: number) => s.replace(/\s+/g, " ").slice(0, n);

export function reportEmail(brandName: string, who: string | null, files: UploadReport["files"]) {
  const shown = files.slice(0, 20);
  return {
    subject: `[Nekter] ${files.length} ${files.length === 1 ? "file" : "files"} failed to upload: ${brandName}`,
    lines: [
      `Brand: ${brandName}`,
      ...(who ? [`Person: ${who}`] : []),
      `${files.length} ${files.length === 1 ? "file" : "files"} could not be added to the library (they never became assets).`,
      "",
      ...shown.map((f) => `- ${clip(f.name, 120)} (${Math.round(f.size / 1024 ** 2)} MB) failed at "${f.stage}": ${clip(f.message, 300)}`),
      ...(files.length > shown.length ? [`...and ${files.length - shown.length} more.`] : []),
    ],
    link: "/assets",
  };
}

export const sendUploadReport = (brandName: string, who: string | null, files: UploadReport["files"]): Promise<AlertResult> => sendAlertEmail(reportEmail(brandName, who, files));
