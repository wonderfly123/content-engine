declare module "heic-convert" {
  interface Options {
    buffer: Buffer | Uint8Array | ArrayBuffer;
    format: "JPEG" | "PNG";
    /** 0 to 1 (JPEG only). */
    quality?: number;
  }
  /** Decodes a HEIC/HEIF image (pure JavaScript, libheif compiled to WASM). Resolves to the encoded bytes. */
  export default function convert(options: Options): Promise<ArrayBuffer | Uint8Array>;
}
