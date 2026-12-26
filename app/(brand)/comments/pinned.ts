/**
 * The linked comment each brand's list must reach. Kept outside React so every refetch of the first page asks for it
 * again and the row does not drop off; forgotten when the Comments page is left.
 */
const pins = new Map<string, string>();

export const pinnedComment = (brandId: string): string | undefined => pins.get(brandId);
export const pinComment = (brandId: string, replyId: string): void => void pins.set(brandId, replyId);
export const unpinComment = (brandId: string): void => void pins.delete(brandId);
