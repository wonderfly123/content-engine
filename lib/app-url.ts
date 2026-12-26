type Env = Record<string, string | undefined>;

/** The app's public address: APP_URL when set, else the address the request came in on. */
export function appUrl(origin?: string | null, env: Env = process.env): string {
  const configured = env.APP_URL?.trim();
  if (configured) return configured.replace(/\/+$/, "");
  if (origin) return origin.replace(/\/+$/, "");
  const vercel = env.VERCEL_PROJECT_PRODUCTION_URL?.trim();
  if (vercel) return `https://${vercel}`;
  return "http://localhost:3000";
}
