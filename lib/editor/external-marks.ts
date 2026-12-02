/**
 * How a cut made outside the cloud editor (lib/editor/external-cut.ts) is told apart in the tables.
 * Kept in a file of its own so the thread list and the alerts can check it without pulling in storage.
 */

/** `editor_jobs.model` of a cut that was finished on someone's own computer and uploaded. */
export const EXTERNAL_MODEL = "external";

/** `editor_jobs.error` of an upload that was started and not yet finished (the job's status is `failed` meanwhile). */
export const UPLOAD_PENDING = "upload_pending";

/** `conversations.closed_reason` of the hidden thread that waits for that upload. */
export const UPLOAD_PENDING_REASON = "upload_pending";
