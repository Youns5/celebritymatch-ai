const MAX = 1024;
/** Redimensionne et recompresse en JPEG (supprime aussi les métadonnées EXIF). */
export async function toImage(source) {
  const bmp = await createImageBitmap(source, { imageOrientation: "from-image" });
  const width = bmp.width;
  const height = bmp.height;
  const k = Math.min(1, MAX / Math.max(bmp.width, bmp.height));
  const c = document.createElement("canvas");
  c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
  c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
  const blob = await new Promise(r => c.toBlob(r, "image/jpeg", 0.88));
  bmp.close?.();
  return {
    blob,
    dataUrl: c.toDataURL("image/jpeg", 0.88),
    width,
    height,
    processedWidth: c.width,
    processedHeight: c.height,
  };
}
export function frameFromVideo(video) {
  if (!video.videoWidth || !video.videoHeight) {
    throw new Error("La caméra n'est pas encore prête. Attendez quelques instants puis réessayez.");
  }
  const c = document.createElement("canvas");
  c.width = video.videoWidth; c.height = video.videoHeight;
  const x = c.getContext("2d"); x.translate(c.width, 0); x.scale(-1, 1); x.drawImage(video, 0, 0);
  return createImageBitmap(c);
}

export async function evaluateImageQuality(image) {
  const bmp = await createImageBitmap(
    image.blob ?? await (await fetch(image.dataUrl)).blob(),
    { imageOrientation: "from-image" },
  );
  const size = 240;
  const scale = Math.min(1, size / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bmp.width * scale));
  canvas.height = Math.max(1, Math.round(bmp.height * scale));
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  bmp.close?.();
  const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  let sum = 0;
  let sumSquares = 0;
  let count = 0;
  const gray = new Uint8Array(canvas.width * canvas.height);
  for (let i = 0, p = 0; i < pixels.length; i += 4, p++) {
    const y = 0.299 * pixels[i] + 0.587 * pixels[i + 1] + 0.114 * pixels[i + 2];
    gray[p] = y;
    sum += y;
    sumSquares += y * y;
    count++;
  }
  const mean = sum / count;
  const variance = Math.max(0, sumSquares / count - mean * mean);

  let laplaceSum = 0;
  let laplaceCount = 0;
  let highlightCount = 0;
  for (let y = 1; y < canvas.height - 1; y++) {
    for (let x = 1; x < canvas.width - 1; x++) {
      const i = y * canvas.width + x;
      const laplace =
        4 * gray[i] - gray[i - 1] - gray[i + 1] - gray[i - canvas.width] - gray[i + canvas.width];
      laplaceSum += laplace * laplace;
      laplaceCount++;
      if (gray[i] > 248) highlightCount++;
    }
  }
  const blurVariance = laplaceCount ? laplaceSum / laplaceCount : 0;
  return {
    width: image.width,
    height: image.height,
    brightness: mean,
    contrast: Math.sqrt(variance),
    blurVariance,
    overexposed: highlightCount / Math.max(1, laplaceCount) > 0.12,
  };
}
