// Photos taken on a phone, made ready to upload: shrunk in the browser (1600 px on the long side, JPEG), which keeps files small and drops the
// EXIF data (such as GPS location) by re-encoding. Any picture the browser can show is accepted, so a phone's camera or gallery both work.
export const dataUrl = (b: Blob) => new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.onerror = () => rej(new Error('Could not preview this photo')); r.readAsDataURL(b); });   // data: (not blob:) keeps the strict image policy

export async function shrinkPhoto(file: File, maxBytes: number): Promise<Blob> {
  if (file.type && !file.type.startsWith('image/')) throw new Error('Choose a photo');
  if (file.size > 30 * 1024 * 1024) throw new Error('This photo is too large (over 30 MB)');
  const bmp = await createImageBitmap(file).catch(() => { throw new Error('This photo could not be read. Try taking it again, or choose a JPEG or PNG.'); });
  const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(bmp.width * scale)); c.height = Math.max(1, Math.round(bmp.height * scale));
  c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height); bmp.close();
  const out = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/jpeg', 0.82));
  if (!out) throw new Error('This photo could not be prepared');
  if (out.size > maxBytes) throw new Error('This photo is still larger than 5 MB after resizing');
  return out;
}
