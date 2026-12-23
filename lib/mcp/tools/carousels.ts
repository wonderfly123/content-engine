/**
 * The picture tools: send finished pictures from the user's own computer to the app's Review and edit page
 * (lib/reels/picture-uploads.ts). One picture is a single picture post, two to ten are a carousel. Same two-step
 * shape as the video tools in ./reels.ts: start returns the links, the commands that make the files and the
 * cut_ref; finish checks the files and shows the piece. Nothing here approves, schedules or posts (./posting.ts does, when Posting is on), and every
 * tool is brand-scoped behind the `reels` switch.
 */
import { z } from "zod";
import { MAX_SLIDE_BYTES, finishPictureUpload, startPictureUpload, wholePictureFilter } from "@/lib/reels/picture-uploads";
import { PICTURE_MAX_SIDE, POST_SHAPES } from "@/lib/reels/slide-frame";
import { SLIDE_TEXT_MAX_CHARS } from "@/lib/reels/slide-text";
import { MAX_SLIDES } from "@/lib/reels/stores/types";
import { defineTool } from "../registry";
import type { ToolContext } from "../run-tool";

const UUID = z.string().uuid("That id is not valid. Use the cut_ref start_carousel_upload returned.");
const NAME = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;
const FOCUS = z
  .array(z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1) }).strict().nullable())
  .max(MAX_SLIDES)
  .optional()
  .describe("Optional, one per slide in order: the point of the picture to keep in view, x and y from 0 to 1 across and down (null or left out = the centre). It is where the post's frame starts on that picture; the reviewer can still move it.");

/** The caller and the brand their switch was checked against: the only brand these tools touch. */
function access(ctx: ToolContext) {
  if (!ctx.brand) throw new Error("A brand-scoped tool ran without a brand.");
  return { workspaceId: ctx.brand.workspaceId, brandId: ctx.brand.id, userId: ctx.user.userId };
}

export const startCarouselUpload = defineTool({
  name: "start_carousel_upload",
  title: "Start a carousel or picture post upload",
  description:
    "Step 1 of sending finished pictures to the app's Review and edit page, where a person looks at them, sends them back with a note, or accepts them; accepted pieces move to Final review, where they confirm the caption and pick a time. " +
    "One picture makes a single picture post and two to ten make a carousel. A piece is never approved or posted by this tool (accept_cut and schedule_cuts can do that when the organization has turned Posting on), and a new upload is refused while the piece is scheduled or posted. " +
    "Send each picture WHOLE, not cropped: the reviewer chooses what shows in the post's frame in the app, and the app cuts it to the frame when they accept. " +
    "Pass `shape` for the post's frame: portrait (1080 by 1350, the default), square (1080 by 1080), landscape (1080 by 566), or story (1080 by 1920) for a photo Story. " +
    "A photo Story is exactly one picture (send each photo as its own piece); it posts only as a Story, with no caption or collaborators (people can be mentioned), and any other picture posts only to the grid. " +
    `For a Story: ffmpeg -y -i <picture> -map_metadata -1 -frames:v 1 -vf "${wholePictureFilter(POST_SHAPES.story)}" -q:v 2 -update 1 <dir>/slide-01.jpg, at least 1080 by 1920. ` +
    "Pass `slide_sizes`: the exact size in bytes of each prepared JPEG, in slide order, so prepare the slides BEFORE calling this, one ffmpeg command per picture (portrait shown; use 1080:1080 for square, 1080:566 for landscape): " +
    `ffmpeg -y -i <picture> -map_metadata -1 -frames:v 1 -vf "${wholePictureFilter(POST_SHAPES.portrait)}" -q:v 2 -update 1 <dir>/slide-01.jpg (then slide-02.jpg, ...). ` +
    `That scales each picture to just cover the frame and keeps the whole picture (a side longer than ${PICTURE_MAX_SIDE} pixels, such as a panorama's, is cut down to ${PICTURE_MAX_SIDE} from the centre), and removes ALL metadata (location, camera, Exif, XMP, IPTC), which finish_carousel_upload checks and refuses if any is left. ` +
    "Pass `focus` to keep a subject in view when the picture is wider or taller than the frame. " +
    "The same commands come back as `prepare` for the shape you passed (<image-NN> is the original picture for slide NN, <dir> the work folder); its last line makes thumb.jpg, which you still have to run. " +
    "Check each slide-NN.jpg is exactly its slide_sizes entry (use `stat`), then run the returned `upload` curl lines (the links work for one hour) and call finish_carousel_upload with the returned cut_ref. " +
    "Pass `job` and `cut_id`: sending the same job and cut_id again replaces the earlier version in review (its note is cleared), but the kind cannot change on a later upload: " +
    "a single picture post takes exactly one picture, a carousel takes two or more, and a cut that is a video cannot be replaced by pictures. " +
    `Limits: JPEG only, at most ${MAX_SLIDES} pictures, each at most ${MAX_SLIDE_BYTES / (1024 * 1024)} MB, each at least 1080 wide and at least as tall as the frame (1350 portrait, 1080 square, 566 landscape, 1920 story), with no side over ${PICTURE_MAX_SIDE}. ` +
    "Without `shape`, slides that are all the same size and between 4:5 and 1.91:1 set the post's shape themselves (the older way, kept for editors that crop); pass `shape` to be sure. Nothing is visible in the app until finish_carousel_upload succeeds.",
  feature: "reels",
  mode: "write",
  minRole: "editor",
  brandScoped: true,
  input: {
    title: z.string().min(1).max(200).describe("What the reviewer sees as the piece's name."),
    slide_sizes: z
      .array(z.number().int().positive().max(MAX_SLIDE_BYTES))
      .min(1)
      .max(MAX_SLIDES)
      .describe(`The exact size in bytes of each prepared slide JPEG, in slide order (1 to ${MAX_SLIDES} slides). One = a single picture post, two or more = a carousel.`),
    caption: z.string().max(5000).optional().describe("The post caption to start from."),
    job: z.string().max(120).regex(NAME, "job may only use letters, digits, \".\", \"_\" and \"-\".").optional().describe("The local job folder's name. Same job and cut_id = a new version of the same piece. Default: \"uploads\"."),
    cut_id: z.string().max(120).regex(NAME, "cut_id may only use letters, digits, \".\", \"_\" and \"-\".").optional().describe("The piece's id. Default: made from the title (a trailing \" v2\" is ignored)."),
    hook_options: z.array(z.string().max(500)).max(20).optional().describe("Alternative opening lines, kept for reference."),
    slide_text: z
      .array(
        z
          .object({
            slide: z.number().int().min(1).max(MAX_SLIDES).describe("The slide's number, 1 for the first."),
            text: z.string().max(SLIDE_TEXT_MAX_CHARS * 2).describe(`The words, at most ${SLIDE_TEXT_MAX_CHARS} characters; "\n" breaks a line.`),
            x: z.number().optional().describe("Centre across, percent of the picture's width, 10 to 90. Default 50."),
            y: z.number().optional().describe("Centre down, percent of the picture's height, 5 to 95. Default 15 (near the top)."),
            size: z.number().optional().describe("Font size, percent of the picture's width, 3 to 14. Default 7."),
            width: z.number().optional().describe("The widest a line may be, percent of the picture's width, 30 to 95. Default 88."),
            color: z.string().optional().describe("yellow, white or black. Default: the brand's text colour."),
          })
          .strict(),
      )
      .max(MAX_SLIDES)
      .optional()
      .describe("Words to show on slides, as settings the reviewer can change (never burned into the uploaded pictures). Slide 1's line is the hook: the first of hook_options."),
    shape: z.enum(["portrait", "square", "landscape", "story"]).optional().describe("The post's frame: portrait 1080 by 1350 (default), square 1080 by 1080, landscape 1080 by 566, story 1080 by 1920 (a photo Story, exactly one picture)."),
    focus: FOCUS,
  },
  handler: async (args, ctx) => {
    const r = await startPictureUpload(access(ctx), {
      title: args.title,
      slideSizes: args.slide_sizes,
      caption: args.caption,
      job: args.job,
      cutId: args.cut_id,
      hookOptions: args.hook_options,
      slideText: args.slide_text,
      shape: args.shape,
      focus: args.focus,
    });
    return {
      cut_ref: r.cutRef,
      version: r.version,
      kind: r.kind,
      files: r.files,
      prepare: r.prepare,
      upload: r.upload,
      expiresAt: r.expiresAt,
      next: "Run the prepare commands in order, check each slide-NN.jpg is exactly its slide_sizes entry, run the upload lines, then call finish_carousel_upload with cut_ref.",
    };
  },
});

export const finishCarouselUpload = defineTool({
  name: "finish_carousel_upload",
  title: "Finish a carousel or picture post upload",
  description:
    "Step 2 of sending pictures: after the upload lines from start_carousel_upload have all completed, call this with the cut_ref it returned. " +
    "It checks every file arrived whole, each slide is the declared size, each file is a real JPEG with no embedded metadata, and each slide covers the post's frame: " +
    `at least 1080 wide and at least as tall as the frame (1350 portrait, 1080 square, 566 landscape, 1920 for a photo Story), with no side over ${PICTURE_MAX_SIDE} (slides from an older editor that are all the same size inside 4:5 to 1.91:1, sent without a shape, keep that size as the shape); ` +
    "nothing is saved unless all of that passes. `focus` here replaces the one sent at start. Then it puts the piece on Review and edit (replacing the earlier version of the same piece), never approved or posted, and returns the link to share. Safe to call again.",
  feature: "reels",
  mode: "write",
  minRole: "editor",
  brandScoped: true,
  input: { cut_ref: UUID.describe("From start_carousel_upload."), focus: FOCUS },
  handler: async (args, ctx) => {
    const r = await finishPictureUpload(access(ctx), args.cut_ref, undefined, args.focus === undefined ? {} : { focus: args.focus });
    return {
      cut_ref: r.cutRef,
      version: r.version,
      kind: r.kind,
      slide_count: r.slideCount,
      review_url: r.reviewUrl,
      next: "Share review_url: the piece is on Review and edit. list_cuts shows the reviewer's note once they send it back or accept it.",
    };
  },
});

export const carouselTools = [startCarouselUpload, finishCarouselUpload];
