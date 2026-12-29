/// <reference lib="webworker" />

import {
  processReceiptSource,
  ReceiptImageError,
  type CanvasAdapter,
  type PreprocessImageOptions,
  type ReceiptOutputMimeType,
} from "./preprocessCore";

export interface WorkerPreprocessRequest {
  id: number;
  file: Blob;
  options?: PreprocessImageOptions;
}

export interface WorkerPreprocessResponse {
  id: number;
  ok: true;
  buffer: ArrayBuffer;
  mimeType: ReceiptOutputMimeType;
  width: number;
  height: number;
  originalWidth: number;
  originalHeight: number;
  originalBytes: number;
  outputBytes: number;
  preprocessMs: number;
  metrics: {
    cropped: boolean;
    claheApplied: boolean;
    perspectiveCorrected: boolean;
    deskewAngleDeg: number;
    webpSupported: boolean;
  };
}

export interface WorkerPreprocessErrorResponse {
  id: number;
  ok: false;
  errorCode: string;
  errorMessage: string;
}

const offscreenAdapter: CanvasAdapter<OffscreenCanvas> = {
  createCanvas(width: number, height: number): OffscreenCanvas {
    return new OffscreenCanvas(width, height);
  },
  async encodeBlob(
    canvas: OffscreenCanvas,
    mimeType: string,
    quality: number
  ): Promise<Blob | null> {
    if (typeof canvas.convertToBlob !== "function") {
      return null;
    }
    try {
      return await canvas.convertToBlob({ type: mimeType, quality });
    } catch {
      return null;
    }
  },
};

async function decodeBitmapFromImage(blob: Blob): Promise<ImageBitmap> {
  try {
    return await createImageBitmap(blob, { imageOrientation: "from-image" });
  } catch {
    return await createImageBitmap(blob);
  }
}

self.onmessage = async (event: MessageEvent<WorkerPreprocessRequest>) => {
  const { id, file, options } = event.data;
  const startedAtMs = performance.now();

  if (typeof OffscreenCanvas === "undefined" || typeof createImageBitmap === "undefined") {
    const errRes: WorkerPreprocessErrorResponse = {
      id,
      ok: false,
      errorCode: "WORKER_UNSUPPORTED",
      errorMessage: "OffscreenCanvas atau createImageBitmap tidak tersedia di Worker.",
    };
    self.postMessage(errRes);
    return;
  }

  let bitmap: ImageBitmap | null = null;
  try {
    bitmap = await decodeBitmapFromImage(file);
    const processed = await processReceiptSource({
      source: bitmap,
      sourceWidth: bitmap.width,
      sourceHeight: bitmap.height,
      originalBytes: file.size,
      adapter: offscreenAdapter,
      options,
      startedAtMs,
      usedWorker: true,
      usedFallbackPath: false,
    });

    const buffer = await processed.blob.arrayBuffer();
    const okRes: WorkerPreprocessResponse = {
      id,
      ok: true,
      buffer,
      mimeType: processed.mimeType,
      width: processed.width,
      height: processed.height,
      originalWidth: processed.originalWidth,
      originalHeight: processed.originalHeight,
      originalBytes: processed.originalBytes,
      outputBytes: processed.outputBytes,
      preprocessMs: processed.preprocessMs,
      metrics: processed.metrics,
    };
    self.postMessage(okRes, [buffer]);
  } catch (err) {
    const isReceiptErr = err instanceof ReceiptImageError;
    const errRes: WorkerPreprocessErrorResponse = {
      id,
      ok: false,
      errorCode: isReceiptErr ? err.code : "WORKER_FAILED",
      errorMessage: err instanceof Error ? err.message : String(err),
    };
    self.postMessage(errRes);
  } finally {
    bitmap?.close();
  }
};
