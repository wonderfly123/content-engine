/**
 * Gives every queued post that has no cut in the app one (stage scheduled, linked to the post), from the post's own
 * draft and video, so Plan, Calendar and the board can show and open it. Safe to run again: a post that has a cut
 * is left alone.
 *
 * Usage:
 *   npx tsx scripts/link-bare-posts.ts <brand-slug> [--dry-run | --apply] [--post <post id>] [--env <file>]
 *   --dry-run (the default) only lists what it would do; --apply writes (database and R2).
 * Exits non-zero when a post could not be linked.
 */
import { startCli } from "./lib/cli-env";

const USAGE = "Usage: link-bare-posts.ts <brand-slug> [--dry-run | --apply] [--post <post id>] [--env <file>]";

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  startCli(argv);
  const [slug, ...rest] = argv;
  let apply = false;
  let dryRun = false;
  let only: string | undefined;
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === "--apply") apply = true;
    else if (rest[i] === "--dry-run") dryRun = true;
    else if (rest[i] === "--post" && rest[i + 1]) only = rest[++i];
    else throw new Error(USAGE);
  }
  if (!slug || slug.startsWith("--") || (apply && dryRun)) throw new Error(USAGE);

  const { ownerScopeBySlug } = await import("@/lib/reels/local-rows");
  const { barePosts, linkBarePost } = await import("@/lib/reels/direct-cut-row");
  const scope = await ownerScopeBySlug(slug);
  const found = (await barePosts(scope)).filter((p) => !only || p.postId === only);
  console.log(`${found.length} queued post(s) with no cut${only ? ` matching ${only}` : ""} for "${slug}"`);
  let failed = 0;
  for (const post of found) {
    const line = `  ${post.postId}  ${post.when.toLocaleString()}  "${post.title}"`;
    if ("problem" in post) {
      console.log(`${line}\n    skipped: ${post.problem}`);
      failed++;
    } else if (!apply) {
      console.log(`${line}\n    would link: ${post.details.mode}, ${post.details.seconds}s, video from ${post.video.kind === "r2" ? "R2" : "Vercel Blob"}`);
    } else {
      try {
        const linked = await linkBarePost(scope, post);
        console.log(`${line}\n    ${linked.created ? "linked" : "already linked"}: cut ${linked.cutId}`);
      } catch (err) {
        console.error(`${line}\n    FAILED: ${(err as Error).message}`);
        failed++;
      }
    }
  }
  if (!apply) console.log("\nDry run: nothing was written. Add --apply to link them.");
  return apply && failed > 0 ? 1 : 0;
}

main()
  .then((code) => process.exit(code))
  .catch((err) => {
    console.error((err as Error).message);
    process.exit(1);
  });
