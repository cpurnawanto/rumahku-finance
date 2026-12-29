import type { IncomingMessage } from "node:http";

export interface ParsedMultipartFile {
  fieldName: string;
  filename: string;
  mimeType: string;
  buffer: Buffer;
}

export interface ParsedMultipartForm {
  fields: Record<string, string>;
  files: Record<string, ParsedMultipartFile>;
}

const DEFAULT_MAX_UPLOAD_BYTES = 6 * 1024 * 1024; // 6 MB safety cap

export async function readRawRequestBuffer(
  req: Partial<IncomingMessage>,
  maxBytes = DEFAULT_MAX_UPLOAD_BYTES
): Promise<Buffer> {
  if (typeof req.on !== "function") {
    return Buffer.alloc(0);
  }

  const chunks: Buffer[] = [];
  let total = 0;

  for await (const chunk of req as AsyncIterable<Buffer | string>) {
    const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
    total += buf.length;
    if (total > maxBytes) {
      throw new Error(`Ukuran upload melebihi batas (${Math.round(maxBytes / 1024)} KB).`);
    }
    chunks.push(buf);
  }

  return Buffer.concat(chunks);
}

function extractBoundary(contentType: string): string | null {
  const match = /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentType);
  const boundary = match?.[1] ?? match?.[2] ?? "";
  return boundary.trim() || null;
}

function parseHeadersBlock(headerText: string): {
  name?: string;
  filename?: string;
  contentType?: string;
} {
  let name: string | undefined;
  let filename: string | undefined;
  let contentType: string | undefined;

  for (const rawLine of headerText.split(/\r?\n/)) {
    const line = rawLine.trim();
    const lower = line.toLowerCase();
    if (lower.startsWith("content-disposition:")) {
      const nameMatch = /\bname="([^"]+)"/i.exec(line);
      if (nameMatch) name = nameMatch[1];
      const fileMatch = /\bfilename="([^"]*)"/i.exec(line);
      if (fileMatch) filename = fileMatch[1];
    } else if (lower.startsWith("content-type:")) {
      contentType = line.slice("content-type:".length).trim();
    }
  }

  return { name, filename, contentType };
}

/**
 * Parses multipart/form-data cleanly using Buffer offsets so binary image bytes
 * (WebP/JPEG) are never corrupted by UTF-8 string decoding.
 */
export function parseMultipartFormData(
  rawBody: Buffer,
  contentType: string
): ParsedMultipartForm {
  const boundary = extractBoundary(contentType);
  if (!boundary) {
    throw new Error("Header Content-Type multipart tidak memiliki boundary.");
  }

  const delimiter = Buffer.from(`--${boundary}`, "latin1");
  const fields: Record<string, string> = {};
  const files: Record<string, ParsedMultipartFile> = {};

  let cursor = rawBody.indexOf(delimiter, 0);
  while (cursor !== -1) {
    const afterDelim = cursor + delimiter.length;
    // Closing boundary "--boundary--"
    if (
      afterDelim + 1 < rawBody.length &&
      rawBody[afterDelim] === 0x2d &&
      rawBody[afterDelim + 1] === 0x2d
    ) {
      break;
    }

    // Advance past CRLF or LF after boundary
    let partStart = afterDelim;
    if (rawBody[partStart] === 0x0d && rawBody[partStart + 1] === 0x0a) {
      partStart += 2;
    } else if (rawBody[partStart] === 0x0a) {
      partStart += 1;
    }

    const nextBoundary = rawBody.indexOf(delimiter, partStart);
    if (nextBoundary === -1) break;

    // Trim trailing CRLF or LF right before next boundary
    let partEnd = nextBoundary;
    if (partEnd >= 2 && rawBody[partEnd - 2] === 0x0d && rawBody[partEnd - 1] === 0x0a) {
      partEnd -= 2;
    } else if (partEnd >= 1 && rawBody[partEnd - 1] === 0x0a) {
      partEnd -= 1;
    }

    // Locate header/body separator (\r\n\r\n or \n\n)
    let headerEnd = rawBody.indexOf(Buffer.from("\r\n\r\n", "latin1"), partStart);
    let bodyStart = -1;
    if (headerEnd !== -1 && headerEnd < partEnd) {
      bodyStart = headerEnd + 4;
    } else {
      headerEnd = rawBody.indexOf(Buffer.from("\n\n", "latin1"), partStart);
      if (headerEnd !== -1 && headerEnd < partEnd) {
        bodyStart = headerEnd + 2;
      }
    }

    if (bodyStart !== -1 && bodyStart <= partEnd) {
      const headerText = rawBody.subarray(partStart, headerEnd).toString("utf8");
      const meta = parseHeadersBlock(headerText);
      const bodyBuf = rawBody.subarray(bodyStart, partEnd);

      if (meta.name) {
        if (meta.filename !== undefined) {
          files[meta.name] = {
            fieldName: meta.name,
            filename: meta.filename || "receipt",
            mimeType: meta.contentType || "application/octet-stream",
            buffer: Buffer.from(bodyBuf),
          };
        } else {
          fields[meta.name] = bodyBuf.toString("utf8");
        }
      }
    }

    cursor = nextBoundary;
  }

  return { fields, files };
}
