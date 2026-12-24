import { ExternalLink } from "lucide-react";

const SOURCES = [
  { name: "Meta Sound Collection", href: "https://www.facebook.com/sound/collection/", terms: "free, licensed for videos you post on Instagram and Facebook" },
  { name: "Pixabay Music", href: "https://pixabay.com/music/", terms: "free for commercial use" },
];

/** Where to get free music that can be uploaded to a brand's library (onboarding and Settings > Music). */
export function FreeMusicList() {
  return (
    <div className="text-sm">
      <p className="font-medium">Free music</p>
      <ul className="mt-1 space-y-1 text-muted-foreground">
        {SOURCES.map((s) => (
          <li key={s.href}>
            <a href={s.href} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-medium text-foreground underline-offset-4 hover:underline">
              {s.name}
              <ExternalLink className="h-3 w-3" aria-hidden="true" />
            </a>
            : {s.terms}
          </li>
        ))}
      </ul>
    </div>
  );
}
