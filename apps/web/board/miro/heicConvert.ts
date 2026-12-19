/**
 * Client-side HEIC/HEIF -> PNG conversion for Miro .rtb imports.
 *
 * Strategy:
 * 1. Always try native browser decoding first (`createImageBitmap` + canvas).
 *    Safari decodes HEIC natively with zero extra bundle cost.
 * 2. On browsers without native HEIC support (Chrome, Firefox, Edge), lazily
 *    import `heic2any` so users who don't import HEIC files never download it.
 * 3. If neither path succeeds (e.g. headless/test environments), return a
 *    structured failure so the importer can surface an honest warning instead
 *    of inserting a broken image element.
 */

const HEIC_BRANDS = new Set([
  "heic",
  "heix",
  "hevc",
  "hevx",
  "heim",
  "heis",
  "hevm",
  "hevs",
  "heif",
  "mif1",
  "msf1",
]);

export type HeicConvertResult =
  | {
      ok: true;
      bytes: Uint8Array;
      mimeType: "image/png";
      ext: "png";
      method: "native" | "heic2any";
    }
  | {
      ok: false;
      reason: "heic-unsupported";
      detail: string;
    };

/**
 * Returns true if `bytes` (or optional extension hint) identify a HEIC/HEIF file.
 */
export const isHeicBytes = (bytes: Uint8Array, extHint?: string): boolean => {
  const ext = extHint?.toLowerCase();
  if (ext === "heic" || ext === "heif") {
    return true;
  }
  if (bytes.length < 12) {
    return false;
  }
  const ftyp =
    String.fromCharCode(bytes[4], bytes[5], bytes[6], bytes[7]) === "ftyp";
  if (!ftyp) {
    return false;
  }
  const brand = String.fromCharCode(
    bytes[8],
    bytes[9],
    bytes[10],
    bytes[11],
  ).toLowerCase();
  return HEIC_BRANDS.has(brand);
};

const blobToUint8Array = async (blob: Blob): Promise<Uint8Array> => {
  if (typeof blob.arrayBuffer === "function") {
    return new Uint8Array(await blob.arrayBuffer());
  }
  return await new Promise<Uint8Array>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(blob);
  });
};

const tryNativeDecode = async (
  bytes: Uint8Array,
): Promise<Uint8Array | null> => {
  if (
    typeof createImageBitmap !== "function" ||
    typeof document === "undefined"
  ) {
    return null;
  }
  try {
    const blob = new Blob([bytes as BlobPart], { type: "image/heic" });
    const bitmap = await createImageBitmap(blob);
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      bitmap.close?.();
      return null;
    }
    ctx.drawImage(bitmap, 0, 0);
    bitmap.close?.();
    const pngBlob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((b) => resolve(b), "image/png"),
    );
    if (!pngBlob) {
      return null;
    }
    return await blobToUint8Array(pngBlob);
  } catch {
    return null;
  }
};

export const convertHeicToPng = async (
  bytes: Uint8Array,
): Promise<HeicConvertResult> => {
  const nativePng = await tryNativeDecode(bytes);
  if (nativePng && nativePng.byteLength > 0) {
    return {
      ok: true,
      bytes: nativePng,
      mimeType: "image/png",
      ext: "png",
      method: "native",
    };
  }

  try {
    const mod = (await import("heic2any")) as unknown as {
      default?: (opts: {
        blob: Blob;
        toType?: string;
        quality?: number;
      }) => Promise<Blob | Blob[]>;
    };
    const heic2any = mod.default;
    if (typeof heic2any !== "function") {
      return {
        ok: false,
        reason: "heic-unsupported",
        detail: "HEIC decoder module did not expose a callable default export.",
      };
    }
    const blob = new Blob([bytes as BlobPart], { type: "image/heic" });
    const result = await heic2any({ blob, toType: "image/png" });
    const pngBlob = Array.isArray(result) ? result[0] : result;
    if (!pngBlob) {
      return {
        ok: false,
        reason: "heic-unsupported",
        detail: "HEIC decoder returned empty output.",
      };
    }
    const pngBytes = await blobToUint8Array(pngBlob);
    return {
      ok: true,
      bytes: pngBytes,
      mimeType: "image/png",
      ext: "png",
      method: "heic2any",
    };
  } catch (err) {
    return {
      ok: false,
      reason: "heic-unsupported",
      detail:
        err instanceof Error
          ? err.message
          : "HEIC image could not be decoded in this browser.",
    };
  }
};
