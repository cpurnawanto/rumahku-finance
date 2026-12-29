import {
  encodeCanvasWithWebPFallback,
  normalizeQuality,
  ReceiptImageError,
  type CanvasAdapter,
  type PreprocessedReceiptResult,
} from "./preprocessCore";

export { ReceiptImageError };
export type PreprocessedReceiptImage = PreprocessedReceiptResult;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type CvInstance = any;

let cvReadyPromise: Promise<CvInstance> | null = null;

/**
 * Silently preloads OpenCV WASM in the background so receipt scanning starts immediately.
 */
export function warmUpOpenCV(): void {
  void getOpenCV().catch(() => {
    // Ignore background preload errors; handled explicitly when scanning
  });
}
async function getOpenCV(): Promise<CvInstance> {
  if (!cvReadyPromise) {
    cvReadyPromise = (async () => {
      const mod = await import("@techstark/opencv-js");
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const candidate: any = (mod as any).default ?? mod;
      if (candidate instanceof Promise) {
        return candidate;
      }
      if (candidate?.Mat) {
        return candidate;
      }
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error("Inisialisasi OpenCV timeout")),
          20000
        );
        candidate.onRuntimeInitialized = () => {
          clearTimeout(timer);
          resolve();
        };
      });
      return candidate;
    })();
  }
  return cvReadyPromise;
}

/**
 * Reads JPEG EXIF Orientation tag (1..8) without external dependencies.
 */
async function readExifOrientation(file: File): Promise<number> {
  try {
    const slice = file.slice(0, 128 * 1024);
    const buf = await slice.arrayBuffer();
    const view = new DataView(buf);
    if (view.byteLength < 12 || view.getUint16(0, false) !== 0xffd8) return 1;

    let offset = 2;
    while (offset + 4 < view.byteLength) {
      const marker = view.getUint16(offset, false);
      offset += 2;
      if (marker === 0xffe1) {
        // APP1
        if (offset + 8 >= view.byteLength) break;
        const exifHeader = view.getUint32(offset + 2, false);
        if (exifHeader !== 0x45786966) break; // "Exif"
        const tiffStart = offset + 8;
        const littleEndian = view.getUint16(tiffStart, false) === 0x4949;
        const firstIfdOffset = view.getUint32(tiffStart + 4, littleEndian);
        const ifdStart = tiffStart + firstIfdOffset;
        if (ifdStart + 2 > view.byteLength) break;
        const entries = view.getUint16(ifdStart, littleEndian);
        for (let i = 0; i < entries; i++) {
          const entryOffset = ifdStart + 2 + i * 12;
          if (entryOffset + 12 > view.byteLength) break;
          if (view.getUint16(entryOffset, littleEndian) === 0x0112) {
            return view.getUint16(entryOffset + 8, littleEndian) || 1;
          }
        }
        break;
      } else if ((marker & 0xff00) !== 0xff00) {
        break;
      } else {
        if (offset + 2 > view.byteLength) break;
        const len = view.getUint16(offset, false);
        offset += len;
      }
    }
  } catch {
    // Fallback to normal orientation
  }
  return 1;
}

async function loadImageUprightCanvas(
  file: File,
  orientation: number,
  maxDim = 1100
): Promise<HTMLCanvasElement> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () =>
        reject(new ReceiptImageError("invalid", "Format gambar tidak didukung."));
      el.src = objectUrl;
    });

    const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
    const rawW = Math.max(1, Math.round(img.width * scale));
    const rawH = Math.max(1, Math.round(img.height * scale));

    const swapDims = orientation >= 5 && orientation <= 8;
    const canvas = document.createElement("canvas");
    canvas.width = swapDims ? rawH : rawW;
    canvas.height = swapDims ? rawW : rawH;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new ReceiptImageError("invalid", "Canvas browser tidak tersedia.");
    }

    switch (orientation) {
      case 2:
        ctx.transform(-1, 0, 0, 1, rawW, 0);
        break;
      case 3:
        ctx.transform(-1, 0, 0, -1, rawW, rawH);
        break;
      case 4:
        ctx.transform(1, 0, 0, -1, 0, rawH);
        break;
      case 5:
        ctx.transform(0, 1, 1, 0, 0, 0);
        break;
      case 6:
        ctx.transform(0, 1, -1, 0, rawH, 0);
        break;
      case 7:
        ctx.transform(0, -1, -1, 0, rawH, rawW);
        break;
      case 8:
        ctx.transform(0, -1, 1, 0, 0, rawW);
        break;
      default:
        break;
    }

    ctx.drawImage(img, 0, 0, rawW, rawH);
    return canvas;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

interface Point2D {
  x: number;
  y: number;
}

function orderQuadPoints(pts: Point2D[]): [Point2D, Point2D, Point2D, Point2D] {
  const bySum = pts.slice().sort((a, b) => a.x + a.y - (b.x + b.y));
  const tl = bySum[0];
  const br = bySum[3];
  const byDiff = pts.slice().sort((a, b) => a.y - a.x - (b.y - b.x));
  const tr = byDiff[0];
  const bl = byDiff[3];
  return [tl, tr, br, bl];
}

function dist(a: Point2D, b: Point2D): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function computeLaplacianVariance(cv: CvInstance, grayMat: CvInstance): number {
  const lap = new cv.Mat();
  const mean = new cv.Mat();
  const stddev = new cv.Mat();
  try {
    cv.Laplacian(grayMat, lap, cv.CV_64F);
    cv.meanStdDev(lap, mean, stddev);
    const sd = stddev.doubleAt(0, 0);
    return sd * sd;
  } finally {
    lap.delete();
    mean.delete();
    stddev.delete();
  }
}

/**
 * Checks whether dark ink pixels run directly into >= 3 image borders,
 * indicating the receipt text/paper was cut off by the camera frame.
 */
function checkBorderInkClipping(cv: CvInstance, grayMat: CvInstance): number {
  const w = grayMat.cols;
  const h = grayMat.rows;
  const bin = new cv.Mat();
  try {
    cv.adaptiveThreshold(
      grayMat,
      bin,
      255,
      cv.ADAPTIVE_THRESH_GAUSSIAN_C,
      cv.THRESH_BINARY_INV,
      21,
      12
    );

    const band = Math.max(4, Math.round(Math.min(w, h) * 0.015));
    const edgeRatio = (x: number, y: number, rw: number, rh: number) => {
      const roi = bin.roi(new cv.Rect(x, y, rw, rh));
      const nonZero = cv.countNonZero(roi);
      roi.delete();
      return nonZero / Math.max(1, rw * rh);
    };

    const top = edgeRatio(0, 0, w, band);
    const bottom = edgeRatio(0, h - band, w, band);
    const left = edgeRatio(0, 0, band, h);
    const right = edgeRatio(w - band, 0, band, h);

    // High dark-ink ratio right against a frame border means content is clipped
    let clippedBorders = 0;
    if (top > 0.22) clippedBorders += 1;
    if (bottom > 0.22) clippedBorders += 1;
    if (left > 0.22) clippedBorders += 1;
    if (right > 0.22) clippedBorders += 1;
    return clippedBorders;
  } finally {
    bin.delete();
  }
}

function estimateDeskewAngle(cv: CvInstance, grayMat: CvInstance): number {
  const thresh = new cv.Mat();
  const kernel = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(15, 3));
  const dilated = new cv.Mat();
  const nonZero = new cv.Mat();
  try {
    cv.adaptiveThreshold(
      grayMat,
      thresh,
      255,
      cv.ADAPTIVE_THRESH_GAUSSIAN_C,
      cv.THRESH_BINARY_INV,
      25,
      14
    );
    cv.dilate(thresh, dilated, kernel);
    cv.findNonZero(dilated, nonZero);
    if (nonZero.rows < 50) return 0;

    const rect = cv.minAreaRect(nonZero);
    let angle = rect.angle as number;
    // Normalize OpenCV minAreaRect angle into [-45, 45]
    if (angle < -45) angle += 90;
    if (angle > 45) angle -= 90;

    // Only deskew subtle skew; ignore 90-degree aspect flips
    if (Math.abs(angle) < 1.0 || Math.abs(angle) > 18) return 0;
    return -angle;
  } catch {
    return 0;
  } finally {
    thresh.delete();
    kernel.delete();
    dilated.delete();
    nonZero.delete();
  }
}

/**
 * OpenCV preprocessing pipeline:
 * 1. Fix EXIF orientation
 * 2. Detect paper edges & apply 4-point perspective correction
 * 3. Reject blurry or severely cropped receipts with actionable error messages
 * 4. Deskew tilted text lines
 * 5. Apply gentle CLAHE luminance contrast enhancement WITHOUT aggressive binarization
 */
export interface OpenCVPreprocessOptions {
  maxInputDim?: number;
  maxOutputWidth?: number;
  quality?: number;
  jpegQuality?: number;
  enablePerspectiveCrop?: boolean;
  enableDeskew?: boolean;
  enableClahe?: boolean;
  preferWebP?: boolean;
}

const htmlCanvasAdapter: CanvasAdapter<HTMLCanvasElement> = {
  createCanvas(width: number, height: number): HTMLCanvasElement {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    return canvas;
  },
  encodeBlob(
    canvas: HTMLCanvasElement,
    mimeType: string,
    quality: number
  ): Promise<Blob | null> {
    return new Promise((resolve) => {
      if (typeof canvas.toBlob !== "function") {
        resolve(null);
        return;
      }
      try {
        canvas.toBlob((blob) => resolve(blob), mimeType, quality);
      } catch {
        resolve(null);
      }
    });
  },
};

export async function preprocessReceiptWithOpenCV(
  file: Blob,
  opts: OpenCVPreprocessOptions = {}
): Promise<PreprocessedReceiptImage> {
  const startedAtMs = performance.now();
  const maxDim = opts.maxInputDim ?? 1600;
  const maxOutW = opts.maxOutputWidth ?? 1000;
  const quality = normalizeQuality(opts.quality ?? opts.jpegQuality ?? 0.8);
  const enablePerspectiveCrop = opts.enablePerspectiveCrop ?? true;
  const enableDeskew = opts.enableDeskew ?? true;
  const enableClahe = opts.enableClahe ?? true;
  const preferWebP = opts.preferWebP ?? true;

  const exifOrientation =
    file instanceof File ? await readExifOrientation(file) : 1;
  const uprightCanvas = await loadImageUprightCanvas(
    file as File,
    exifOrientation,
    maxDim
  );

  if (uprightCanvas.width < 220 || uprightCanvas.height < 220) {
    throw new ReceiptImageError(
      "invalid",
      "Resolusi gambar terlalu kecil. Gunakan foto struk yang lebih jelas."
    );
  }

  const cv = await getOpenCV();
  const src = cv.imread(uprightCanvas);
  const gray = new cv.Mat();
  const smallGray = new cv.Mat();
  const blurred = new cv.Mat();
  const edged = new cv.Mat();
  const morphKernel = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(5, 5));
  const contours = new cv.MatVector();
  const hierarchy = new cv.Mat();

  let working: CvInstance = src;
  let warpedMat: CvInstance | null = null;
  let rotatedMat: CvInstance | null = null;
  let finalRgb: CvInstance | null = null;
  let perspectiveCorrected = false;
  let deskewAngleDeg = 0;

  try {
    cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY, 0);

    // 1. Detect receipt contour on a downscaled copy for speed
    const detectScale = Math.min(1, 700 / Math.max(src.cols, src.rows));
    const detectW = Math.max(1, Math.round(src.cols * detectScale));
    const detectH = Math.max(1, Math.round(src.rows * detectScale));
    cv.resize(gray, smallGray, new cv.Size(detectW, detectH), 0, 0, cv.INTER_AREA);
    cv.GaussianBlur(smallGray, blurred, new cv.Size(5, 5), 0);
    cv.Canny(blurred, edged, 45, 140);
    cv.dilate(edged, edged, morphKernel);

    cv.findContours(
      edged,
      contours,
      hierarchy,
      cv.RETR_EXTERNAL,
      cv.CHAIN_APPROX_SIMPLE
    );

    const frameArea = detectW * detectH;
    let bestQuad: Point2D[] | null = null;
    let bestArea = 0;

    for (let i = 0; i < contours.size(); i++) {
      const cnt = contours.get(i);
      const area = cv.contourArea(cnt);
      if (area < frameArea * 0.18) {
        cnt.delete();
        continue;
      }
      const peri = cv.arcLength(cnt, true);
      const approx = new cv.Mat();
      cv.approxPolyDP(cnt, approx, 0.025 * peri, true);
      if (approx.rows === 4 && area > bestArea) {
        const pts: Point2D[] = [];
        for (let r = 0; r < 4; r++) {
          pts.push({
            x: approx.intAt(r, 0) / detectScale,
            y: approx.intAt(r, 1) / detectScale,
          });
        }
        bestQuad = pts;
        bestArea = area;
      }
      approx.delete();
      cnt.delete();
    }

    // 2. Apply 4-point perspective correction if a clean receipt quad was found
    if (enablePerspectiveCrop && bestQuad) {
      const [tl, tr, br, bl] = orderQuadPoints(bestQuad);
      const targetW = Math.round(Math.max(dist(br, bl), dist(tr, tl)));
      const targetH = Math.round(Math.max(dist(tr, br), dist(tl, bl)));

      if (targetW >= 240 && targetH >= 240) {
        const srcTri = cv.matFromArray(4, 1, cv.CV_32FC2, [
          tl.x,
          tl.y,
          tr.x,
          tr.y,
          br.x,
          br.y,
          bl.x,
          bl.y,
        ]);
        const dstTri = cv.matFromArray(4, 1, cv.CV_32FC2, [
          0,
          0,
          targetW - 1,
          0,
          targetW - 1,
          targetH - 1,
          0,
          targetH - 1,
        ]);
        const M = cv.getPerspectiveTransform(srcTri, dstTri);
        warpedMat = new cv.Mat();
        cv.warpPerspective(
          src,
          warpedMat,
          M,
          new cv.Size(targetW, targetH),
          cv.INTER_LINEAR,
          cv.BORDER_REPLICATE,
          new cv.Scalar()
        );
        srcTri.delete();
        dstTri.delete();
        M.delete();

        working = warpedMat;
        perspectiveCorrected = true;
      }
    }

    // 3. Quality checks (blur & clipped edges) on normalized working image
    const workGray = new cv.Mat();
    const checkMat = new cv.Mat();
    try {
      cv.cvtColor(working, workGray, cv.COLOR_RGBA2GRAY, 0);
      const checkScale = Math.min(1, 900 / Math.max(workGray.cols, workGray.rows));
      cv.resize(
        workGray,
        checkMat,
        new cv.Size(
          Math.max(1, Math.round(workGray.cols * checkScale)),
          Math.max(1, Math.round(workGray.rows * checkScale))
        ),
        0,
        0,
        cv.INTER_AREA
      );

      // Focus check on the central 70% area where receipt text sits
      const rx = Math.round(checkMat.cols * 0.15);
      const ry = Math.round(checkMat.rows * 0.15);
      const rw = Math.max(50, Math.round(checkMat.cols * 0.7));
      const rh = Math.max(50, Math.round(checkMat.rows * 0.7));
      const centerRoi = checkMat.roi(new cv.Rect(rx, ry, rw, rh));
      const laplacianVariance = computeLaplacianVariance(cv, centerRoi);
      centerRoi.delete();

      if (laplacianVariance < 38) {
        throw new ReceiptImageError(
          "blurry",
          "Foto struk terlalu buram atau goyang. Pastikan teks terlihat fokus lalu foto ulang."
        );
      }

      if (!perspectiveCorrected) {
        const clippedBorders = checkBorderInkClipping(cv, checkMat);
        if (clippedBorders >= 3) {
          throw new ReceiptImageError(
            "cropped",
            "Struk terlihat terpotong di tepi foto. Mundurkan kamera sedikit agar seluruh kertas struk masuk dalam frame."
          );
        }
      }

      // 4. Deskew subtle tilt
      deskewAngleDeg = enableDeskew ? estimateDeskewAngle(cv, checkMat) : 0;
      if (deskewAngleDeg !== 0) {
        const center = new cv.Point(working.cols / 2, working.rows / 2);
        const rotM = cv.getRotationMatrix2D(center, deskewAngleDeg, 1.0);
        rotatedMat = new cv.Mat();
        cv.warpAffine(
          working,
          rotatedMat,
          rotM,
          new cv.Size(working.cols, working.rows),
          cv.INTER_LINEAR,
          cv.BORDER_REPLICATE,
          new cv.Scalar()
        );
        rotM.delete();
        working = rotatedMat;
      }

      // 5. Optional gentle CLAHE contrast enhancement on Lab L-channel (NO aggressive binarization)
      if (enableClahe) {
        const rgb = new cv.Mat();
        const lab = new cv.Mat();
        const channels = new cv.MatVector();
        const clahe = new cv.CLAHE(2.0, new cv.Size(8, 8));
        const enhancedL = new cv.Mat();
        try {
          cv.cvtColor(working, rgb, cv.COLOR_RGBA2RGB, 0);
          cv.cvtColor(rgb, lab, cv.COLOR_RGB2Lab, 0);
          cv.split(lab, channels);
          const lChannel = channels.get(0);
          clahe.apply(lChannel, enhancedL);
          channels.set(0, enhancedL);
          cv.merge(channels, lab);
          cv.cvtColor(lab, rgb, cv.COLOR_Lab2RGB, 0);
          finalRgb = new cv.Mat();
          cv.cvtColor(rgb, finalRgb, cv.COLOR_RGB2RGBA, 0);
          lChannel.delete();
        } finally {
          rgb.delete();
          lab.delete();
          channels.delete();
          clahe.delete();
          enhancedL.delete();
        }
      }

      const outputSource = finalRgb ?? working;
      // Resize strictly by width without EVER upscaling smaller images
      const outCanvas = document.createElement("canvas");
      if (outputSource.cols > maxOutW) {
        const outH = Math.round((outputSource.rows * maxOutW) / outputSource.cols);
        const resizedOut = new cv.Mat();
        cv.resize(
          outputSource,
          resizedOut,
          new cv.Size(maxOutW, outH),
          0,
          0,
          cv.INTER_AREA
        );
        cv.imshow(outCanvas, resizedOut);
        resizedOut.delete();
      } else {
        cv.imshow(outCanvas, outputSource);
      }

      const encoded = await encodeCanvasWithWebPFallback(
        outCanvas,
        htmlCanvasAdapter,
        quality,
        preferWebP
      );

      return {
        blob: encoded.blob,
        mimeType: encoded.mimeType,
        width: outCanvas.width,
        height: outCanvas.height,
        originalWidth: src.cols,
        originalHeight: src.rows,
        originalBytes: file.size,
        outputBytes: encoded.blob.size,
        preprocessMs: Math.max(1, Math.round(performance.now() - startedAtMs)),
        usedWorker: false,
        usedFallbackPath: true,
        metrics: {
          cropped: perspectiveCorrected,
          claheApplied: enableClahe,
          perspectiveCorrected,
          deskewAngleDeg: Number(deskewAngleDeg.toFixed(2)),
          webpSupported: encoded.webpSupported,
        },
      };
    } finally {
      workGray.delete();
      checkMat.delete();
    }
  } finally {
    src.delete();
    gray.delete();
    smallGray.delete();
    blurred.delete();
    edged.delete();
    morphKernel.delete();
    contours.delete();
    hierarchy.delete();
    if (warpedMat) warpedMat.delete();
    if (rotatedMat) rotatedMat.delete();
    if (finalRgb) finalRgb.delete();
  }
}
