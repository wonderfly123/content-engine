/**
 * The two places a reviewed cut can live (see ./types.ts). Routes pick the store from the request:
 * a `ref` means an uploaded cut (cloud), anything else is today's disk path.
 */
import { cloudStore } from "./cloud";
import { diskStore } from "./disk";
import type { CutSource, ReelStore } from "./types";

export const storeFor = (source: CutSource): ReelStore => (source === "uploaded" ? cloudStore : diskStore);

export { asDiskView } from "./disk";
export * from "./types";
