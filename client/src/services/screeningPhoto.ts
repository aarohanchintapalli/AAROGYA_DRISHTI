// Keep gallery photos within the server's 8 MiB upload limit. Re-encoding
// also removes the original filename and embedded location metadata.
export async function prepareScreeningPhoto(source: File): Promise<File> {
  if (!source.size || source.size > 32 * 1024 * 1024 || !/^image\/(jpeg|png|webp)$/i.test(source.type)) {
    throw new Error('Unsupported image');
  }
  const url = URL.createObjectURL(source);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const { naturalWidth: w, naturalHeight: h } = image;
    if (!w || !h || w * h > 64_000_000) throw new Error('Invalid dimensions');
    const scale = Math.min(1, 1920 / Math.max(w, h));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(w * scale));
    canvas.height = Math.max(1, Math.round(h * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Photo conversion unavailable');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    const jpeg = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.92));
    if (!jpeg?.size || jpeg.size > 8388608) throw new Error('Photo conversion failed');
    return new File([jpeg], 'oral-photo.jpg', { type: 'image/jpeg' });
  } finally { URL.revokeObjectURL(url); }
}

export function temporaryScreeningFailure(status: number, code?: string) {
  return [502, 503, 504].includes(status) || (status === 500 && code === 'AI_ANALYSIS_ERROR');
}
