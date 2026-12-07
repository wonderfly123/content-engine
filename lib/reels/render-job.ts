/**
 * The parts of a render job (lib/media/render-worker.ts) that come from a cut's stored settings, and how a finished
 * render is checked against what it asked for. Pure. The browser never supplies any of this: colours are palette names
 * turned into hex here, text placement and caption windows come from what is stored on the row.
 */
import { RENDER_NEEDS_NEW_VERSION, RENDER_NEEDS_NEWER_VERSION, type RenderCallback, type RenderJobCaptions, type RenderJobText } from "@/lib/media/render-worker";
import type { ResolvedCaptions } from "./captions";
import { styledText, textStyleOf } from "./cloud-clips";
import type { CloudRender, CutText } from "./stores/types";
import { colorHex, textPalette, DEFAULT_HOOK_SIZE } from "./text-style";

/** The job's text: the look is sent only when it is not the house one, so a job without it is exactly what it was before. */
export function jobText(text: CutText, brand?: string | null): RenderJobText {
  const style = textStyleOf(text);
  return {
    // Line breaks stored as "\r\n" (from a form) are sent as "\n": the worker refuses any other control character.
    value: text.value.replace(/\r\n?/g, "\n"), seconds: text.seconds, x: text.x, y: text.y,
    ...(text.size !== undefined ? { sizePct: style.size } : {}),
    ...(text.color !== undefined ? { color: colorHex(style.color, textPalette(brand)) } : {}),
  };
}

/** The job's captions: the colour name becomes its hex here, on the server. */
export const jobCaptions = (c: ResolvedCaptions, brand?: string | null): RenderJobCaptions => ({
  lines: c.lines.map((l) => ({ from: l.from, to: l.to, text: l.text })),
  y: c.y,
  sizePct: c.size,
  color: colorHex(c.color, textPalette(brand)),
});

/** Why a finished render does not count: something it asked for that the container did not confirm (an older one drops it). */
export function notConfirmed(render: CloudRender, r: Extract<RenderCallback, { ok: true }>): string | null {
  if ((render.text && r.text !== true) || (render.voice && r.voice !== true)) return RENDER_NEEDS_NEW_VERSION;
  if (render.captions && r.captions !== true) return RENDER_NEEDS_NEWER_VERSION;
  if (render.text && styledText(render.text)) {
    const sent = jobText(render.text);
    if (r.textSizePct !== (sent.sizePct ?? DEFAULT_HOOK_SIZE) || (r.textColor ?? "").toUpperCase() !== (sent.color ?? colorHex(null))) return RENDER_NEEDS_NEWER_VERSION;
  }
  return null;
}
