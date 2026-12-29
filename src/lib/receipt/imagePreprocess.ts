import {
  processReceiptSource,
  ReceiptImageError,
  type CanvasAdapter,
  type PreprocessedReceiptResult,
  type PreprocessImageOptions,
} from "./preprocessCore";
import type {
  WorkerPreprocessErrorResponse,
  WorkerPreprocessResponse,
} from "./preprocessWorker";

export { ReceiptImageError } from "./preprocessCore";
export type { PreprocessedReceiptResult, PreprocessImageOptions } from "./preprocessCore";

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

/**
 * Main-thread <canvas> fallback path used automatically whenever Web Worker
 * or OffscreenCanvas 2D encoding is unavailable or fails on older browsers/iOS WebViews.
 */
export async function preprocessReceiptOnMainThread(
  file: Blob,
  options?: PreprocessImageOptions,
  startedAtMs = performance.now()
): Promise<PreprocessedReceiptResult> {
  if (typeof createImageBitmap === "function") {
    let bitmap: ImageBitmap | null = null;
    try {
      try {
        bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
      } catch {
        bitmap = await createImageBitmap(file);
      }
      return await processReceiptSource({
        source: bitmap,
        sourceWidth: bitmap.width,
        sourceHeight: bitmap.height,
        originalBytes: file.size,
        adapter: htmlCanvasAdapter,
        options,
        startedAtMs,
        usedWorker: false,
        usedFallbackPath: true,
      });
    } catch (err) {
      if (err instanceof ReceiptImageError) throw err;
      // Fall through to HTMLImageElement decode
    } finally {
      bitmap?.close();
    }
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () =>
        reject(new ReceiptImageError("invalid", "Format gambar tidak didukung."));
      el.src = objectUrl;
    });

    return await processReceiptSource({
      source: img,
      sourceWidth: img.naturalWidth || img.width,
      sourceHeight: img.naturalHeight || img.height,
      originalBytes: file.size,
      adapter: htmlCanvasAdapter,
      options,
      startedAtMs,
      usedWorker: false,
      usedFallbackPath: true,
    });
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

let sharedWorker: Worker | null = null;
let workerDisabled = false;
let workerReqSeq = 0;

function getOrCreateWorker(): Worker | null {
  if (
    workerDisabled ||
    typeof Worker === "undefined" ||
    typeof OffscreenCanvas === "undefined"
  ) {
    return null;
  }
  if (!sharedWorker) {
    try {
      sharedWorker = new Worker(new URL("./preprocessWorker.ts", import.meta.url), {
        type: "module",
      });
    } catch {
      workerDisabled = true;
      return null;
    }
  }
  return sharedWorker;
}

async function runInBackgroundWorker(
  file: Blob,
  options: PreprocessImageOptions | undefined,
  startedAtMs: number
): Promise<PreprocessedReceiptResult> {
  const worker = getOrCreateWorker();
  if (!worker) {
    throw new Error("WORKER_UNAVAILABLE");
  }

  const id = ++workerReqSeq;
  return await new Promise<PreprocessedReceiptResult>((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error("WORKER_TIMEOUT"));
    }, 10_000);

    function onMessage(
      ev: MessageEvent<WorkerPreprocessResponse | WorkerPreprocessErrorResponse>
    ) {
      const data = ev.data;
      if (!data || data.id !== id) return;
      cleanup();
      if (!data.ok) {
        if (
          data.errorCode === "invalid" ||
          data.errorCode === "blurry" ||
          data.errorCode === "cropped"
        ) {
          reject(new ReceiptImageError(data.errorCode, data.errorMessage));
          return;
        }
        workerDisabled = true;
        reject(new Error(data.errorMessage || data.errorCode));
        return;
      }

      const blob = new Blob([data.buffer], { type: data.mimeType });
      resolve({
        blob,
        mimeType: data.mimeType,
        width: data.width,
        height: data.height,
        originalWidth: data.originalWidth,
        originalHeight: data.originalHeight,
        originalBytes: data.originalBytes,
        outputBytes: blob.size,
        preprocessMs: Math.max(1, Math.round(performance.now() - startedAtMs)),
        usedWorker: true,
        usedFallbackPath: false,
        metrics: data.metrics,
      });
    }

    function onError(err: ErrorEvent) {
      cleanup();
      workerDisabled = true;
      reject(new Error(err.message || "WORKER_ERROR"));
    }

    function cleanup() {
      clearTimeout(timer);
      worker?.removeEventListener("message", onMessage);
      worker?.removeEventListener("error", onError);
    }

    worker.addEventListener("message", onMessage);
    worker.addEventListener("error", onError);
    worker.postMessage({ id, file, options });
  });
}

/**
 * Preprocesses a receipt photo on a background Web Worker (OffscreenCanvas) when supported,
 * seamlessly falling back to the main-thread <canvas> path if Worker/OffscreenCanvas is unavailable.
 */
export async function preprocessReceiptImage(
  file: Blob,
  options?: PreprocessImageOptions & { forceMainThread?: boolean }
): Promise<PreprocessedReceiptResult> {
  const startedAtMs = performance.now();

  if (options?.useOpenCV) {
    const mod = await import("./opencvPreprocess");
    return await mod.preprocessReceiptWithOpenCV(file as File, {
      maxOutputWidth: options.maxWidth ?? 1000,
      quality: options.quality ?? 0.8,
      enablePerspectiveCrop: options.enablePerspectiveCrop ?? true,
      enableDeskew: options.enableDeskew ?? true,
      enableClahe: options.enableClahe ?? true,
      preferWebP: options.preferWebP ?? true,
    });
  }

  if (!options?.forceMainThread) {
    try {
      return await runInBackgroundWorker(file, options, startedAtMs);
    } catch (err) {
      // Propagate real image validation failures (too small, blurry, etc.) directly
      if (err instanceof ReceiptImageError) throw err;
    }
  }

  return await preprocessReceiptOnMainThread(file, options, startedAtMs);
}
