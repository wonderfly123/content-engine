"use client";

/** Click-through for opening Claude Code in its own folder: screenshots with a box drawn round the thing to click. No auto-advance. */
import { useState, type KeyboardEvent } from "react";
import { Button } from "@/components/ui/button";

/** A highlight box, in percent of the image: left, top, width, height. */
interface Target {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface Slide {
  src: string;
  caption: string;
  targets: Target[];
}

const DIR = "/claude-setup";

const SLIDES: Slide[] = [
  { src: `${DIR}/step-1.webp`, caption: "Open Claude Desktop and click the Code tab at the top left.", targets: [{ left: 11.55, top: 0.16, width: 2.8, height: 3.42 }] },
  {
    src: `${DIR}/step-2.webp`,
    caption: "Click the folder name under the message box, then New environment.",
    targets: [
      { left: 35.3, top: 96.72, width: 13.75, height: 2.88 },
      { left: 35.95, top: 93.05, width: 18.1, height: 3.04 },
    ],
  },
  {
    src: `${DIR}/step-3.webp`,
    caption: "Click Add, then Choose.",
    targets: [
      { left: 60.1, top: 46.69, width: 4.4, height: 3.11 },
      { left: 41.95, top: 75.34, width: 22.2, height: 3.11 },
    ],
  },
  { src: `${DIR}/step-4.webp`, caption: "Click New Folder.", targets: [{ left: 35.05, top: 66.4, width: 5.85, height: 2.87 }] },
  {
    src: `${DIR}/step-5.webp`,
    caption: "Type Claude as the name, then click Create.",
    targets: [
      { left: 41.6, top: 48.88, width: 16.95, height: 2.95 },
      { left: 54.35, top: 52.71, width: 4.15, height: 2.71 },
    ],
  },
  { src: `${DIR}/step-6.webp`, caption: "Click Open.", targets: [{ left: 67.65, top: 66.43, width: 4.75, height: 2.63 }] },
  { src: `${DIR}/step-7.webp`, caption: "Click Create environment.", targets: [{ left: 55.4, top: 64.59, width: 9.1, height: 3.28 }] },
  { src: `${DIR}/step-8.webp`, caption: "Copy the message in Step 2 with its Copy button, paste it here and press Enter.", targets: [{ left: 75.0, top: 92.7, width: 2.75, height: 3.6 }] },
];

export function ClaudeSetupSlides() {
  const [index, setIndex] = useState(0);
  const slide = SLIDES[index];
  const last = SLIDES.length - 1;
  const numbered = slide.targets.length > 1;

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key === "ArrowRight") setIndex((i) => Math.min(i + 1, last));
    else if (e.key === "ArrowLeft") setIndex((i) => Math.max(i - 1, 0));
  }

  return (
    <div className="space-y-3" tabIndex={0} onKeyDown={onKeyDown} aria-label="Setup steps, use the left and right arrow keys">
      <p className="text-sm">
        <span className="text-muted-foreground">
          {index + 1} of {SLIDES.length}
        </span>{" "}
        <span className="font-medium">{slide.caption}</span>
      </p>
      <div className="relative w-full overflow-hidden rounded-md border" style={{ aspectRatio: "1600 / 1002" }}>
        {/* Every screenshot is in the page from the start and only the current one is shown, so a box never sits on the previous picture while the next one loads. */}
        {SLIDES.map((s, i) => (
          // eslint-disable-next-line @next/next/no-img-element -- fixed static screenshots with highlight boxes placed in percent of the image
          <img key={s.src} src={s.src} alt={i === index ? s.caption : ""} className={i === index ? "block h-full w-full" : "hidden"} />
        ))}
        {slide.targets.map((t, i) => (
          <span
            key={`${index}-${i}`}
            aria-hidden="true"
            className="pointer-events-none absolute animate-pulse rounded-md border-[3px] border-primary motion-reduce:animate-none"
            style={{ left: `${t.left}%`, top: `${t.top}%`, width: `${t.width}%`, height: `${t.height}%` }}
          >
            {numbered ? (
              <span className="absolute -left-2.5 -top-2.5 flex h-4 w-4 items-center justify-center rounded-full bg-primary text-[10px] font-semibold text-primary-foreground">
                {i + 1}
              </span>
            ) : null}
          </span>
        ))}
      </div>
      <div className="flex items-center gap-3">
        <Button type="button" size="sm" variant="outline" onClick={() => setIndex(index - 1)} disabled={index === 0}>
          Back
        </Button>
        <Button type="button" size="sm" onClick={() => setIndex(index + 1)} disabled={index === last}>
          Next
        </Button>
        <div className="ml-auto flex items-center gap-2">
          {SLIDES.map((s, i) => (
            <button
              key={s.src}
              type="button"
              aria-label={`Step ${i + 1}`}
              aria-current={i === index ? "step" : undefined}
              onClick={() => setIndex(i)}
              className={`h-2.5 w-2.5 rounded-full focus:outline-none focus-visible:ring-2 focus-visible:ring-ring ${i === index ? "bg-primary" : "bg-muted"}`}
            />
          ))}
        </div>
      </div>
    </div>
  );
}
