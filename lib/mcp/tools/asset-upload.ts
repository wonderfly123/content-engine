/**
 * Putting a raw clip or photo into a brand's Assets library from Claude Code: start_asset_upload, get_asset_upload_links
 * (only for files of more than 25 parts) and finish_asset_upload. The website upload's own code does the work
 * (lib/assets/connector-upload.ts on top of lib/assets/library-upload.ts): same size and type rules, same storage
 * allowance, same dedupe by MD5 and "deleted before" memory, and the same AI tagging after it is filed. Gated like the
 * other writing asset tools: the assets switch at write, one brand per call.
 */
import { z } from "zod";
import { connectorPartLines, finishConnectorUpload, startConnectorUpload, LINKS_PER_CALL } from "@/lib/assets/connector-upload";
import { assetKindValues } from "@/lib/db/enums";
import { MD5_PATTERN } from "@/lib/assets/md5";
import { defineTool } from "../registry";
import type { ToolContext } from "../run-tool";

/** The brand the switch was checked against: the only brand these tools touch. */
function access(ctx: ToolContext) {
  if (!ctx.brand) throw new Error("A brand-scoped tool ran without a brand.");
  return { brandId: ctx.brand.id, workspaceId: ctx.brand.workspaceId, slug: ctx.brand.slug };
}

const REF = z.string().min(10).max(4000).describe("The upload_ref start_asset_upload returned.");
const RUN_LINES = "Run every line in `lines` from the shell (each PUTs one part; links last an hour), then call finish_asset_upload with upload_ref.";

export const startAssetUpload = defineTool({
  name: "start_asset_upload",
  title: "Start an asset upload",
  description:
    "Step 1 of putting a raw clip or photo from this computer into a brand's Assets library (not a finished cut: use start_cut_upload for those). " +
    "Send the file's name, exact size and MD5. Answers already_in_library or deleted_before instead of opening when the library has, or deleted, a file with the same contents. " +
    "Otherwise returns shell lines to run, then call finish_asset_upload.",
  feature: "assets",
  mode: "write",
  minRole: "editor",
  brandScoped: true,
  input: {
    filename: z.string().trim().min(1).max(255).describe("The file's name with its extension (jpg, png, heic, mov, mp4 ...)."),
    size_bytes: z.number().int().positive().describe("The exact size in bytes (stat -f%z <file> on a Mac)."),
    md5: z.string().regex(MD5_PATTERN, "md5 must be 32 hex characters.").describe("MD5 of the whole file: md5 -q <file> on a Mac, md5sum on Linux."),
    local_path: z.string().min(1).max(1024).optional().describe("The file's path here; only used to write the shell lines."),
    event_name: z.string().trim().min(1).max(160).optional().describe("File it under this event (made when new), as the website's upload does."),
    kind: z.enum(assetKindValues).optional().describe("Leave out to go by the extension; graphic or logo for artwork."),
    upload_anyway: z.boolean().optional().describe("true: upload even though the library already has a file with the same contents."),
    bring_back: z.boolean().optional().describe("true: upload a file that was deleted from the library before; only when the person asked for it back."),
  },
  handler: async (args, ctx) => {
    const r = await startConnectorUpload(
      { filename: args.filename, sizeBytes: args.size_bytes, md5: args.md5, localPath: args.local_path, eventName: args.event_name, kind: args.kind, allowDuplicate: args.upload_anyway, bringBack: args.bring_back },
      access(ctx),
    );
    if ("error" in r) return { error: r.error };
    if (r.status === "already_in_library") return { status: r.status, asset: r.asset, next: "Nothing was uploaded. Use this asset, or call again with upload_anyway: true for a second copy." };
    if (r.status === "deleted_before") return { status: r.status, next: "A file with the same contents was deleted from this library before, so it was not uploaded. Call again with bring_back: true only if the person wants it back." };
    return {
      upload_ref: r.uploadRef,
      part_count: r.partCount,
      part_size: r.partSize,
      lines: r.lines,
      ...(r.nextPart ? { next_part: r.nextPart } : {}),
      next: r.nextPart ? `${RUN_LINES} This file has ${r.partCount} parts: get the lines from part ${r.nextPart} on with get_asset_upload_links first.` : RUN_LINES,
    };
  },
});

export const getAssetUploadLinks = defineTool({
  name: "get_asset_upload_links",
  title: "More asset upload links",
  description: `Shell lines for the next ${LINKS_PER_CALL} parts of a large file opened with start_asset_upload (from from_part on), or fresh lines for parts finish_asset_upload said are missing.`,
  feature: "assets",
  mode: "write",
  minRole: "editor",
  brandScoped: true,
  input: {
    upload_ref: REF,
    from_part: z.number().int().min(1).max(10_000).describe("The first part number wanted (next_part from the last answer)."),
    local_path: z.string().min(1).max(1024).optional().describe("The file's path here; only used to write the shell lines."),
  },
  handler: async (args, ctx) => {
    const r = await connectorPartLines(args.upload_ref, args.from_part, access(ctx), args.local_path || "<path>");
    if ("error" in r) return { error: r.error };
    return { part_count: r.partCount, lines: r.lines, ...(r.nextPart ? { next_part: r.nextPart } : {}), next: r.nextPart ? `Run these, then ask for part ${r.nextPart} on.` : "Run these, then call finish_asset_upload." };
  },
});

export const finishAssetUpload = defineTool({
  name: "finish_asset_upload",
  title: "Finish an asset upload",
  description:
    "Step 2: after every line from start_asset_upload has run, files the asset in the library and starts its AI tagging (a video's pictures are made in the cloud first, so tags follow in a minute or two). " +
    "Lists any parts that did not arrive. Safe to call again.",
  feature: "assets",
  mode: "write",
  minRole: "editor",
  brandScoped: true,
  input: { upload_ref: REF },
  handler: async (args, ctx) => {
    const r = await finishConnectorUpload(args.upload_ref, access(ctx));
    if ("error" in r) return r;
    return {
      asset: r.asset,
      next:
        r.asset.tagging === "pending"
          ? "Filed. Tagging is running; get_asset shows the title and tags once it is done."
          : r.asset.tagging === "failed"
            ? "Filed, but it could not be tagged (get_asset shows why). It can be tagged by hand in the app."
            : "Filed.",
    };
  },
});

export const assetUploadTools = [startAssetUpload, getAssetUploadLinks, finishAssetUpload];
