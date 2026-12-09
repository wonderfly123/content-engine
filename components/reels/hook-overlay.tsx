"use client";

import { clampHookPos } from "@/lib/reels/hook-placement";
import { keepInFrame, widestLinePct } from "@/lib/reels/text-box";
import { previewLayout } from "@/lib/reels/text-layout";
import { DEFAULT_HOOK_SIZE, DEFAULT_TEXT_WIDTH, HOUSE_PALETTE, colorHex } from "@/lib/reels/text-style";
import { TEXT_FONT, TextBox } from "./text-box";

/** House yellow: the opening text's colour when none was chosen. */
export const HOOK_COLOR = HOUSE_PALETTE.colors[0].hex;

interface TextBlockProps {
  text: string;
  /** Centre of the block, as a percentage of the frame. */
  x: number;
  y: number;
  /** Font size, percent of the frame width. */
  size: number;
  /** The box width the lines are wrapped to, percent of the frame width (88 when not given). */
  width?: number;
  /** A palette colour name. */
  color: string;
}

/**
 * Words over a 9:16 frame that cannot be changed here, drawn as the render burns them: the lines are wrapped by the same
 * width table the render job uses (lib/reels/text-layout.ts), so they break at the same words; the font size and line
 * height are the same share of the frame width (container query units); the block is centred on (x%, y%). The parent
 * must be `position: relative` with `containerType: 'inline-size'`. Every press goes through to the video beneath.
 * Words the reviewer can change are a TextBox (./text-box.tsx).
 */
export function TextBlock({ text, x, y, size, width = DEFAULT_TEXT_WIDTH, color }: TextBlockProps) {
  const layout = previewLayout(text, size, width);
  return (
    <div
      className="pointer-events-none absolute text-center font-bold"
      style={{
        left: `${keepInFrame(x, widestLinePct(layout.lines, size))}%`, top: `${y}%`, transform: "translate(-50%, -50%)", width: "max-content",
        color: colorHex(color), fontFamily: TEXT_FONT, fontSize: `${layout.fontCqw}cqw`, lineHeight: `${layout.lineCqw}cqw`,
      }}
    >
      {layout.lines.map((line, i) => (
        <div key={i} style={{ whiteSpace: "pre", minHeight: `${layout.lineCqw}cqw` }}>{line}</div>
      ))}
    </div>
  );
}

/** Editing the opening text on the video: selection, and what may change besides its place. */
export interface HookBoxEdit {
  selected: boolean;
  onSelect: (on: boolean) => void;
  /** Size, width or colour (cloud cuts, whose render takes them). Without it the text only moves. */
  onStyle?: (style: { size?: number; width?: number; color?: string }) => void;
  /** New words, typed on the video. Without it the words cannot change here. */
  onText?: (text: string) => void;
  brand?: string;
  /** The video already has this text burned in: click it to change it, but it is not drawn twice. */
  ghost?: boolean;
}

interface HookOverlayProps {
  text: string;
  x: number;
  y: number;
  /** Percent of the frame width; the house 7 when not given. */
  size?: number;
  /** The box width, percent of the frame width; 88 when not given. */
  width?: number;
  /** A palette colour name; yellow when not given. */
  color?: string;
  /** When given, the text is a box on the video: called with the new centre (already clamped). */
  onMove?: (x: number, y: number) => void;
  edit?: HookBoxEdit;
}

/** The opening text over a 9:16 frame: a TextBox to move, resize, recolour and retype when `onMove` and `edit` are given. */
export function HookOverlay({ text, x, y, size = DEFAULT_HOOK_SIZE, width = DEFAULT_TEXT_WIDTH, color = HOUSE_PALETTE.fallback, onMove, edit }: HookOverlayProps) {
  if (!onMove || !edit) return <TextBlock text={text} x={x} y={y} size={size} width={width} color={color} />;
  return (
    <TextBox
      text={text} x={x} y={y} size={size} width={width} color={color} what="opening text" multiline maxLength={120} brand={edit.brand} ghost={edit.ghost}
      selected={edit.selected} onSelect={edit.onSelect} onStyle={edit.onStyle} onEditText={edit.onText}
      onMove={(nx, ny) => { const p = clampHookPos(nx, ny); onMove(p.x, p.y); }}
    />
  );
}
