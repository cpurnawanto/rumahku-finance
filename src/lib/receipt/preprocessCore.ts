export class ReceiptImageError extends Error {
  readonly code: "blurry" | "cropped" | "invalid";

  constructor(code: "blurry" | "cropped" | "invalid", message: string) {
    super(message);
    this.name = "ReceiptImageError";
    this.code = code;
  }
}

export type ReceiptOutputMimeType = "image/webp" | "image/jpeg";

export interface PreprocessImageOptions {
  /** Maximum width in pixels (for tall receipts, never limits by longest edge). Defaults to 1000. */
  maxWidth?: number;
  /** Quality in (0, 1] or percentage (70/80/90). Defaults to 0.80. */
  quality?: number;
  /** Automatically crop background borders around receipt paper. Defaults to true. */
  enableAutoCrop?: boolean;
  /** Apply gentle local luminance contrast boost (CLAHE). Defaults to false. */
  enableClahe?: boolean;
  /** Try encoding as WebP first, falling back to JPEG if blob.type !== "image/webp". Defaults to true. */
  preferWebP?: boolean;
  /** Optional OpenCV stage flags (ablation / advanced deskew+warp). */
  useOpenCV?: boolean;
  enablePerspectiveCrop?: boolean;
  enableDeskew?: boolean;
}

export interface PreprocessedReceiptResult {
  blob: Blob;
  mimeType: ReceiptOutputMimeType;
  width: number;
  height: number;
  originalWidth: number;
  originalHeight: number;
  originalBytes: number;
  outputBytes: number;
  preprocessMs: number;
  usedWorker: boolean;
  usedFallbackPath: boolean;
  metrics: {
    cropped: boolean;
    claheApplied: boolean;
    perspectiveCorrected: boolean;
    deskewAngleDeg: number;
    webpSupported: boolean;
  };
}

export interface CanvasLike {
  width: number;
  height: number;
  getContext(
    contextId: "2d"
  ): CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
}

export interface CanvasAdapter<C extends CanvasLike = CanvasLike> {
  createCanvas(width: number, height: number): C;
  encodeBlob(canvas: C, mimeType: string, quality: number): Promise<Blob | null>;
}

export function normalizeQuality(rawQuality?: number): number {
  if (rawQuality === undefined || Number.isNaN(rawQuality)) return 0.8;
  const q = rawQuality > 1 ? rawQuality / 100 : rawQuality;
  return Math.min(0.95, Math.max(0.4, q));
}

export function computeNoUpscaleDimensions(
  srcWidth: number,
  srcHeight: number,
  maxWidth = 1000
): { width: number; height: number } {
  const safeMaxW = Math.max(220, Math.round(maxWidth));
  if (srcWidth <= safeMaxW) {
    return { width: srcWidth, height: srcHeight };
  }
  const height = Math.max(1, Math.round((srcHeight * safeMaxW) / srcWidth));
  return { width: safeMaxW, height };
}

let cachedWebpEncodeSupported: boolean | null = null;

/**
 * Encodes canvas to WebP when preferWebP=true, explicitly checking blob.type === "image/webp".
 * Falls back to JPEG whenever WebP encoding is unsupported (e.g., iOS/Safari returning image/png or null).
 */
export async function encodeCanvasWithWebPFallback<C extends CanvasLike>(
  canvas: C,
  adapter: CanvasAdapter<C>,
  quality: number,
  preferWebP = true
): Promise<{ blob: Blob; mimeType: ReceiptOutputMimeType; webpSupported: boolean }> {
  const q = normalizeQuality(quality);

  if (preferWebP && cachedWebpEncodeSupported !== false) {
    try {
      const webpBlob = await adapter.encodeBlob(canvas, "image/webp", q);
      if (webpBlob && webpBlob.type === "image/webp" && webpBlob.size > 0) {
        cachedWebpEncodeSupported = true;
        return { blob: webpBlob, mimeType: "image/webp", webpSupported: true };
      }
      // Cache unsupported result only when tested on a real initialized canvas
      if (canvas.width > 16) {
        cachedWebpEncodeSupported = false;
      }
    } catch {
      if (canvas.width > 16) {
        cachedWebpEncodeSupported = false;
      }
    }
  }

  const jpegBlob = await adapter.encodeBlob(canvas, "image/jpeg", q);
  if (!jpegBlob || jpegBlob.size === 0) {
    throw new ReceiptImageError("invalid", "Gagal mengompresi foto struk ke JPEG/WebP.");
  }

  return {
    blob:
      jpegBlob.type === "image/jpeg"
        ? jpegBlob
        : new Blob([jpegBlob], { type: "image/jpeg" }),
    mimeType: "image/jpeg",
    webpSupported: false,
  };
}

export interface CropRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Fast pure-JS receipt bounding-box cropper using center paper luminance/saturation contrast.
 * Safely pads boundaries and returns null unless at least ~10% background is trimmed cleanly.
 */
export function detectReceiptCropRect(
  source: CanvasImageSource,
  srcWidth: number,
  srcHeight: number,
  adapter: CanvasAdapter
): CropRect | null {
  if (srcWidth < 260 || srcHeight < 260) return null;

  const sampleMaxW = 160;
  const sampleW = Math.min(sampleMaxW, srcWidth);
  const sampleH = Math.max(40, Math.round((srcHeight * sampleW) / srcWidth));
  const sampleCanvas = adapter.createCanvas(sampleW, sampleH);
  const ctx = sampleCanvas.getContext("2d");
  if (!ctx) return null;

  ctx.drawImage(source, 0, 0, sampleW, sampleH);
  const { data } = ctx.getImageData(0, 0, sampleW, sampleH);

  // Measure center-strip paper statistics (middle 40% horizontally, middle 60% vertically)
  const cx0 = Math.floor(sampleW * 0.3);
  const cx1 = Math.ceil(sampleW * 0.7);
  const cy0 = Math.floor(sampleH * 0.2);
  const cy1 = Math.ceil(sampleH * 0.8);

  const centerLumas: number[] = [];
  for (let y = cy0; y < cy1; y++) {
    for (let x = cx0; x < cx1; x++) {
      const idx = (y * sampleW + x) * 4;
      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];
      const chroma = Math.max(r, g, b) - Math.min(r, g, b);
      if (chroma < 45) {
        centerLumas.push(0.299 * r + 0.587 * g + 0.114 * b);
      }
    }
  }

  if (centerLumas.length < 30) return null;
  centerLumas.sort((a, b) => a - b);
  // 75th percentile avoids dark printed text and captures thermal paper brightness
  const paperLuma = centerLumas[Math.floor(centerLumas.length * 0.75)];
  const minPaperLuma = Math.max(80, paperLuma * 0.68);

  // Build binary foreground mask for neutral paper pixels
  const rowCounts = new Uint16Array(sampleH);
  const colCounts = new Uint16Array(sampleW);

  for (let y = 0; y < sampleH; y++) {
    for (let x = 0; x < sampleW; x++) {
      const idx = (y * sampleW + x) * 4;
      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];
      const luma = 0.299 * r + 0.587 * g + 0.114 * b;
      const chroma = Math.max(r, g, b) - Math.min(r, g, b);
      if (luma >= minPaperLuma && chroma <= 46) {
        rowCounts[y] += 1;
        colCounts[x] += 1;
      }
    }
  }

  const minRowSupport = Math.max(8, Math.floor(sampleW * 0.24));
  const minColSupport = Math.max(8, Math.floor(sampleH * 0.22));

  let top = 0;
  while (top < sampleH - 1 && rowCounts[top] < minRowSupport) top++;
  let bottom = sampleH - 1;
  while (bottom > top && rowCounts[bottom] < minRowSupport) bottom--;
  let left = 0;
  while (left < sampleW - 1 && colCounts[left] < minColSupport) left++;
  let right = sampleW - 1;
  while (right > left && colCounts[right] < minColSupport) right--;

  // Add generous safety padding (~4%) so shadowed receipt borders/logos are never clipped
  const padX = Math.max(2, Math.round(sampleW * 0.04));
  const padY = Math.max(2, Math.round(sampleH * 0.04));
  left = Math.max(0, left - padX);
  right = Math.min(sampleW - 1, right + padX);
  top = Math.max(0, top - padY);
  bottom = Math.min(sampleH - 1, bottom + padY);

  const scaleX = srcWidth / sampleW;
  const scaleY = srcHeight / sampleH;
  const rx = Math.max(0, Math.floor(left * scaleX));
  const ry = Math.max(0, Math.floor(top * scaleY));
  const rw = Math.min(srcWidth - rx, Math.ceil((right - left + 1) * scaleX));
  const rh = Math.min(srcHeight - ry, Math.ceil((bottom - top + 1) * scaleY));

  const areaRatio = (rw * rh) / (srcWidth * srcHeight);
  // Only crop if it trims meaningful background (>= 8%) without collapsing receipt area
  if (areaRatio > 0.92 || areaRatio < 0.25 || rw < 220 || rh < 220) {
    return null;
  }

  return { x: rx, y: ry, width: rw, height: rh };
}

/**
 * Pure-JS mild local luminance contrast boost (CLAHE-style tiled histogram equalization).
 * Keeps color information intact and avoids harsh binarization.
 */
export function applyGentleLuminanceContrast<C extends CanvasLike>(canvas: C): boolean {
  const ctx = canvas.getContext("2d");
  if (!ctx) return false;

  const { width, height } = canvas;
  const imgData = ctx.getImageData(0, 0, width, height);
  const { data } = imgData;

  const lumas = new Uint8Array(width * height);
  const hist = new Uint32Array(256);

  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    const l = Math.min(
      255,
      Math.max(0, Math.round(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]))
    );
    lumas[p] = l;
    hist[l] += 1;
  }

  // Clipped CDF (mild clip limit ~2.2x uniform average)
  const totalPixels = width * height;
  const clipLimit = Math.max(4, Math.floor((totalPixels / 256) * 2.2));
  let excess = 0;
  for (let b = 0; b < 256; b++) {
    if (hist[b] > clipLimit) {
      excess += hist[b] - clipLimit;
      hist[b] = clipLimit;
    }
  }
  const redistrib = Math.floor(excess / 256);
  const lut = new Uint8Array(256);
  let cdf = 0;
  for (let b = 0; b < 256; b++) {
    cdf += hist[b] + redistrib;
    lut[b] = Math.min(255, Math.round((cdf / Math.max(1, totalPixels)) * 255));
  }

  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    const origL = lumas[p];
    if (origL <= 1) continue;
    // Blend 45% equalized + 55% original so text ink stays crisp without noise halo
    const newL = origL * 0.55 + lut[origL] * 0.45;
    const gain = Math.min(1.6, Math.max(0.65, newL / origL));
    data[i] = Math.min(255, Math.round(data[i] * gain));
    data[i + 1] = Math.min(255, Math.round(data[i + 1] * gain));
    data[i + 2] = Math.min(255, Math.round(data[i + 2] * gain));
  }

  ctx.putImageData(imgData, 0, 0);
  return true;
}

/**
 * Shared worker/main-thread image processing core:
 * 1. Auto-crop receipt area (if enabled & background cleanly trims >= 8%)
 * 2. Resize strictly by width (never upscales, preserves tall receipt legibility)
 * 3. Optional gentle luminance contrast (CLAHE-like)
 * 4. Encode WebP, verifying blob.type === "image/webp" else falling back to JPEG
 */
export async function processReceiptSource<C extends CanvasLike>(params: {
  source: CanvasImageSource;
  sourceWidth: number;
  sourceHeight: number;
  originalBytes: number;
  adapter: CanvasAdapter<C>;
  options?: PreprocessImageOptions;
  startedAtMs?: number;
  usedWorker: boolean;
  usedFallbackPath: boolean;
}): Promise<PreprocessedReceiptResult> {
  const {
    source,
    sourceWidth,
    sourceHeight,
    originalBytes,
    adapter,
    options,
    startedAtMs = performance.now(),
    usedWorker,
    usedFallbackPath,
  } = params;

  if (sourceWidth < 220 || sourceHeight < 220) {
    throw new ReceiptImageError(
      "invalid",
      "Resolusi gambar terlalu kecil. Gunakan foto struk yang lebih jelas."
    );
  }

  const maxWidth = options?.maxWidth ?? 1000;
  const quality = normalizeQuality(options?.quality ?? 0.8);
  const enableAutoCrop = options?.enableAutoCrop ?? true;
  const enableClahe = options?.enableClahe ?? false;
  const preferWebP = options?.preferWebP ?? true;

  const cropRect = enableAutoCrop
    ? detectReceiptCropRect(source, sourceWidth, sourceHeight, adapter)
    : null;

  const croppedW = cropRect ? cropRect.width : sourceWidth;
  const croppedH = cropRect ? cropRect.height : sourceHeight;
  const sx = cropRect ? cropRect.x : 0;
  const sy = cropRect ? cropRect.y : 0;

  // Strictly width-based cap, NEVER upscaling smaller photos
  const target = computeNoUpscaleDimensions(croppedW, croppedH, maxWidth);

  const outCanvas = adapter.createCanvas(target.width, target.height);
  const ctx = outCanvas.getContext("2d");
  if (!ctx) {
    throw new ReceiptImageError("invalid", "Canvas 2D context tidak tersedia.");
  }

  ctx.imageSmoothingEnabled = true;
  if ("imageSmoothingQuality" in ctx) {
    ctx.imageSmoothingQuality = "high";
  }
  ctx.drawImage(source, sx, sy, croppedW, croppedH, 0, 0, target.width, target.height);

  let claheApplied = false;
  if (enableClahe) {
    claheApplied = applyGentleLuminanceContrast(outCanvas);
  }

  const encoded = await encodeCanvasWithWebPFallback(
    outCanvas,
    adapter,
    quality,
    preferWebP
  );

  const preprocessMs = Math.max(1, Math.round(performance.now() - startedAtMs));

  return {
    blob: encoded.blob,
    mimeType: encoded.mimeType,
    width: target.width,
    height: target.height,
    originalWidth: sourceWidth,
    originalHeight: sourceHeight,
    originalBytes,
    outputBytes: encoded.blob.size,
    preprocessMs,
    usedWorker,
    usedFallbackPath,
    metrics: {
      cropped: Boolean(cropRect),
      claheApplied,
      perspectiveCorrected: false,
      deskewAngleDeg: 0,
      webpSupported: encoded.webpSupported,
    },
  };
}
