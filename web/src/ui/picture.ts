/** Longest side and size after scaling; the document store takes 256 KB per document. */
const MAX_SIDE = 1600;
const MAX_CHARS = 240_000;

/** A picture small enough for a document, as a data address, and its height : width. Null when it is no picture. */
export async function shrink(file: Blob): Promise<{ url: string; ratio: number } | null> {
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap || bitmap.width === 0 || bitmap.height === 0) return null;
  const ratio = bitmap.height / bitmap.width;
  const url = fit(bitmap);
  bitmap.close();
  return url ? { url, ratio } : null;
}

/** Smaller and smaller until it fits. WebP where the browser writes it, else JPEG. */
function fit(bitmap: ImageBitmap): string | null {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  for (let side = Math.min(MAX_SIDE, Math.max(bitmap.width, bitmap.height)); side >= 100; side *= 0.75) {
    const k = side / Math.max(bitmap.width, bitmap.height);
    canvas.width = Math.max(1, Math.round(bitmap.width * k));
    canvas.height = Math.max(1, Math.round(bitmap.height * k));
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    for (const quality of [0.9, 0.75]) {
      const webp = canvas.toDataURL('image/webp', quality);
      const url = webp.startsWith('data:image/webp') ? webp : canvas.toDataURL('image/jpeg', quality);
      if (url.length <= MAX_CHARS) return url;
    }
  }
  return null;
}
