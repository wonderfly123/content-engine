"use client";

import { useId } from "react";

interface NekterLogoProps {
  /** Width and height in pixels. */
  size?: number;
  className?: string;
}

/**
 * The Nekter mark. Orange by default; where a brand's accent is showing it takes that colour through
 * the `branded:` classes (components/brands/app-colors-theme.tsx), so it recolours with no reload.
 */
export function NekterLogo({ size = 24, className }: NekterLogoProps) {
  // useId can hold characters that do not work inside url(#...).
  const gradient = `nekter-logo-${useId().replace(/[^a-zA-Z0-9-]/g, "")}`;
  return (
    <svg viewBox="0 0 1024 1024" width={size} height={size} role="img" aria-label="Nekter" className={className}>
      <defs>
        <linearGradient id={gradient} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#fb923c" />
          <stop offset="1" stopColor="#ea580c" />
        </linearGradient>
      </defs>
      <rect width="1024" height="1024" rx="224" fill={`url(#${gradient})`} className="branded:fill-primary" />
      <path
        d="M352 704V320l320 384V320"
        fill="none"
        stroke="#fff"
        strokeWidth="96"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="branded:stroke-primary-foreground"
      />
      <circle cx="768" cy="256" r="44" fill="#fff" className="branded:fill-primary-foreground" />
    </svg>
  );
}
