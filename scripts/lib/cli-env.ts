/**
 * Shared start-up for the command-line scripts that use the app's server code outside Next (run with tsx):
 * load the env file named by `--env` (default .env.local) and make `server-only` an empty module.
 */
import { createRequire } from "node:module";
import { config as loadEnv } from "dotenv";

/** `server-only` is a Next.js build-time alias, not an installed package: outside Next (tsx) it is an empty module. */
export function stubServerOnly(): void {
  const mod = createRequire(import.meta.url)("node:module") as { _load: (request: string, ...rest: unknown[]) => unknown };
  const load = mod._load;
  mod._load = (request, ...rest) => (request === "server-only" ? {} : load.call(mod, request, ...rest));
}

/** Removes `--env <file>` from `argv` (in place), loads that file, and stubs `server-only`. Returns the file used. */
export function startCli(argv: string[]): string {
  const i = argv.indexOf("--env");
  const file = i >= 0 ? argv[i + 1] : ".env.local";
  if (i >= 0) argv.splice(i, 2);
  if (!file) throw new Error("--env needs a file");
  loadEnv({ path: file, quiet: true });
  stubServerOnly();
  return file;
}
