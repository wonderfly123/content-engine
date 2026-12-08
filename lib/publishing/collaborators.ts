/**
 * Instagram collaborators: the accounts invited to share a post ("Collab with" in Final review). Instagram takes up
 * to 3 usernames on a Reel, a single picture or a carousel; each account gets an invite, and the post shows on their
 * profile once they accept. A Story cannot have collaborators.
 *
 * Safe for the browser: no server imports.
 */
export const MAX_COLLABORATORS = 3;

/** One username after cleaning: no spaces or leading `@`, lowercase. */
export function cleanUsername(raw: string): string {
  return raw.trim().replace(/^@+/, "").toLowerCase();
}

/** Instagram usernames: letters, numbers, periods and underscores, 1 to 30 long, and no period at either end. */
export function isUsername(name: string): boolean {
  return /^[a-z0-9._]{1,30}$/.test(name) && !name.startsWith(".") && !name.endsWith(".");
}

export type CollaboratorsResult = { ok: true; names: string[] } | { ok: false; problem: string };

/**
 * Cleans a list of usernames: trims, drops a leading `@`, lowercases, and leaves out blanks and repeats.
 * Returns the clean list (empty is fine: no collaborators), or the problem in plain words.
 */
export function checkCollaborators(list: readonly string[] | null | undefined): CollaboratorsResult {
  const names: string[] = [];
  for (const raw of list ?? []) {
    const name = cleanUsername(raw);
    if (!name || names.includes(name)) continue;
    if (!isUsername(name)) {
      return { ok: false, problem: `"${raw.trim()}" is not an Instagram username. Use letters, numbers, periods and underscores, up to 30, with no period at the start or end.` };
    }
    names.push(name);
  }
  if (names.length > MAX_COLLABORATORS) {
    return { ok: false, problem: `Instagram allows up to ${MAX_COLLABORATORS} collaborators on a post.` };
  }
  return { ok: true, names };
}

/** Splits what the person typed (commas, spaces or new lines between names) into a list to check. */
export function splitCollaborators(text: string): string[] {
  return text.split(/[\s,;]+/).filter(Boolean);
}
