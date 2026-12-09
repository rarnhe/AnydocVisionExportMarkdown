/** Host-neutral OCR and mixed-PDF recovery contracts; no Node, Objective-C, or core dependencies. */

/** Structured AnyDoc OCR request. Page numbers are 1-based. */
export interface OcrRequest {
  pages: number[];
  pageCount: number;
}

export interface PdfPageSegment {
  start: number;
  end: number;
  ocr: boolean;
}

export interface PdfOcrSession {
  readonly pageCount: number;
  ocrPageLines(pageNumber: number): string[];
  extractPdfRangeBytes(startPage: number, endPage: number): Uint8Array;
  close(): void;
}

export interface NativeOcrBackend {
  recognizeImageLines(inputPath: string): string[];
  openPdfSession(inputPath: string): PdfOcrSession;
}

export interface OcrPort {
  ocrImage(inputPath: string): string;
  recoverPdf(
    inputPath: string,
    request: OcrRequest,
    convertPdfBytes: (bytes: Uint8Array) => string
  ): string;
}
