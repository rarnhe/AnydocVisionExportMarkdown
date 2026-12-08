import { planOcrPages } from "./needs-ocr";
import type {
  NativeOcrBackend,
  OcrPort,
  OcrRequest,
  PdfOcrSession
} from "../ports/ocr-port";

export function joinOcrLines(lines: string[]): string {
  return lines.filter((line) => line.trim()).join("\n");
}

export function assembleOcrChunks(chunks: string[]): string {
  // Ignore image-only pages with no recognized text. If every chunk is empty,
  // return an empty string so the processor can omit the Markdown file entirely.
  const nonEmpty = chunks.filter((chunk) => chunk.trim().length > 0);
  return nonEmpty.length ? nonEmpty.join("\n\n---\n\n") + "\n" : "";
}

export function executePdfOcrPlan(
  request: OcrRequest,
  session: PdfOcrSession,
  convertPdfBytes: (bytes: Uint8Array) => string
): string {
  try {
    if (session.pageCount !== request.pageCount) {
      throw new Error(
        "PDFKit/AnyDoc page count mismatch: " + session.pageCount + " vs " + request.pageCount
      );
    }
    const chunks: string[] = [];
    for (const task of planOcrPages(request)) {
      if (task.ocr) {
        chunks.push(joinOcrLines(session.ocrPageLines(task.start)));
      } else {
        chunks.push(convertPdfBytes(session.extractPdfRangeBytes(task.start, task.end)));
      }
    }
    return assembleOcrChunks(chunks);
  } finally {
    session.close();
  }
}

export function createNativeOcrPort(backend: NativeOcrBackend): OcrPort {
  return {
    ocrImage(inputPath: string): string {
      return joinOcrLines(backend.recognizeImageLines(inputPath));
    },
    recoverPdf(
      inputPath: string,
      request: OcrRequest,
      convertPdfBytes: (bytes: Uint8Array) => string
    ): string {
      return executePdfOcrPlan(request, backend.openPdfSession(inputPath), convertPdfBytes);
    }
  };
}
