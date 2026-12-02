/**
 * The closed vocabularies of the Assets library. Stored as plain text (validated here and in the API,
 * never by a database CHECK, so a value can be added without a migration).
 */
export const eventTypeValues = ["wedding", "corporate", "brand_activation", "festival", "conference", "private_party", "wholesale", "other"] as const;
export type EventType = (typeof eventTypeValues)[number];

/** Who may use an event's footage: public, only with the client's OK, or internal. Null = not set yet. */
export const usageRightsValues = ["public", "needs_client_ok", "internal_only"] as const;
export type UsageRights = (typeof usageRightsValues)[number];

export const orientationValues = ["vertical", "horizontal", "square"] as const;
export type Orientation = (typeof orientationValues)[number];

export const captureSourceValues = ["iphone", "pro_camera", "unknown"] as const;
export type CaptureSource = (typeof captureSourceValues)[number];

export const sectionValues = ["events", "finished_edits", "brand_kit"] as const;
export type Section = (typeof sectionValues)[number];

const SQUARE_TOLERANCE = 0.03;

/** vertical, horizontal or square from the displayed size (rotation already applied); null when unknown. */
export function orientationOf(width: number | null | undefined, height: number | null | undefined): Orientation | null {
  if (!width || !height || width < 1 || height < 1) return null;
  if (Math.abs(width - height) / Math.max(width, height) <= SQUARE_TOLERANCE) return "square";
  return height > width ? "vertical" : "horizontal";
}
