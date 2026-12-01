/**
 * Calls one route handler the way Next.js would, for the separation tests: fills the `[segments]`
 * of its path, the query, and a JSON or multipart body.
 */
import path from "node:path";
import { NextRequest } from "next/server";
import type { RouteRequest } from "./attacks";

export const ROOT = path.resolve(__dirname, "../../../..");

export async function callRoute(route: string, method: string, request: RouteRequest): Promise<Response> {
  const mod = (await import(/* @vite-ignore */ path.join(ROOT, route))) as Record<string, (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>>;
  const params = request.params ?? {};
  const pathname = route
    .replace(/^app/, "")
    .replace(/\/route\.ts$/, "")
    .replace(/\[(\w+)\]/g, (_, key: string) => encodeURIComponent(params[key] ?? "missing"));
  const url = new URL(`http://localhost${pathname}`);
  for (const [k, v] of Object.entries(request.query ?? {})) url.searchParams.set(k, v);
  const init: { method: string; body?: BodyInit; headers?: Record<string, string> } = { method };
  if (request.form) {
    const form = new FormData();
    for (const [k, v] of Object.entries(request.form)) form.set(k, v);
    init.body = form;
  } else if (request.body !== undefined) {
    init.body = JSON.stringify(request.body);
    init.headers = { "content-type": "application/json" };
  }
  return mod[method](new NextRequest(url, init), { params: Promise.resolve(params) });
}
