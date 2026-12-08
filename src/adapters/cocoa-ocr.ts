import { decodeBase64 } from "../shared/base64";
import type { NativeOcrBackend, PdfOcrSession } from "../ports/ocr-port";
import { ns, requireCocoa, unwrapString } from "./cocoa-bridge";

function writeAtomically(data: any, path: string): void {
  if (!data || !data.writeToFileAtomically(ns(path), true)) {
    throw new Error("Cannot write temporary PDF/image: " + path);
  }
}

function ocrImageLines(path: string, $: any): string[] {
  const url = $.NSURL.fileURLWithPath(ns(path));
  const request = $.VNRecognizeTextRequest.alloc.init;
  request.setRecognitionLevel($.VNRequestTextRecognitionLevelAccurate);
  request.setUsesLanguageCorrection(true);
  const languages = ["zh-Hans", "en-US"];
  request.setRecognitionLanguages($(languages));
  const handler = $.VNImageRequestHandler.alloc.initWithURLOptions(url, $.NSDictionary.dictionary);
  if (!handler.performRequestsError($([request]), null)) {
    throw new Error("Vision OCR failed: " + path);
  }
  const observations = request.results;
  const count = observations ? Number(observations.count) : 0;
  const lines: string[] = [];
  for (let i = 0; i < count; i++) {
    const item = observations.objectAtIndex(i);
    const candidates = item.topCandidates(1);
    if (candidates && Number(candidates.count) > 0) {
      const line = unwrapString(candidates.objectAtIndex(0).string);
      if (line.trim()) lines.push(line);
    }
  }
  // A photograph or blank scan may contain no recognizable text. This is a valid
  // empty page, not a document-level failure: later pages must still be processed.
  return lines;
}

/**
 * Atomic JXA PDFKit + Vision backend adapter; contains no core/imports or business formatting.
 * No JSC, NSTask, npm OCR library or additional WASM instance.
 */
export function createCocoaOcrBackend(): NativeOcrBackend {
  return {
    recognizeImageLines(inputPath: string): string[] {
      const { $ } = requireCocoa("Foundation", "Vision");
      return ocrImageLines(inputPath, $);
    },
    openPdfSession(inputPath: string): PdfOcrSession {
      const { $ } = requireCocoa("Foundation", "AppKit", "PDFKit", "Vision");
      const document = $.PDFDocument.alloc.initWithURL($.NSURL.fileURLWithPath(ns(inputPath)));
      if (!document) throw new Error("PDFKit cannot open source: " + inputPath);
      const pageCount = Number(document.pageCount);
      const manager = $.NSFileManager.defaultManager;
      const uuid = unwrapString($.NSUUID.UUID.UUIDString);
      const temp = unwrapString($.NSTemporaryDirectory()).replace(/\/$/, "") + "/anydoc-ocr-" + uuid;
      if (
        !manager.createDirectoryAtPathWithIntermediateDirectoriesAttributesError(
          ns(temp),
          true,
          $.NSDictionary.dictionary,
          null
        )
      ) {
        throw new Error("Cannot create OCR temporary directory");
      }

      let closed = false;
      return {
        pageCount,
        ocrPageLines(pageNumber: number): string[] {
          const page = document.pageAtIndex(pageNumber - 1);
          if (!page) throw new Error("PDFKit page missing: " + pageNumber);
          const image = page.thumbnailOfSizeForBox(
            $.NSMakeSize(2200, 3100),
            $.kPDFDisplayBoxMediaBox
          );
          if (!image) throw new Error("PDFKit could not render page " + pageNumber);
          const tiff = image.TIFFRepresentation;
          const bitmap = $.NSBitmapImageRep.imageRepWithData(tiff);
          if (!bitmap) throw new Error("Cannot encode OCR image for page " + pageNumber);
          const png = bitmap.representationUsingTypeProperties(
            $.NSPNGFileType,
            $.NSDictionary.dictionary
          );
          const pngPath = temp + "/page-" + pageNumber + ".png";
          writeAtomically(png, pngPath);
          return ocrImageLines(pngPath, $);
        },
        extractPdfRangeBytes(startPage: number, endPage: number): Uint8Array {
          const sub = $.PDFDocument.alloc.init;
          for (let page = startPage; page <= endPage; page++) {
            const item = document.pageAtIndex(page - 1);
            if (!item) throw new Error("PDFKit page missing: " + page);
            sub.insertPageAtIndex(item, Number(sub.pageCount));
          }
          const pdfPath = temp + "/pages-" + startPage + "-" + endPage + ".pdf";
          if (!sub.writeToURL($.NSURL.fileURLWithPath(ns(pdfPath)))) {
            throw new Error("PDFKit cannot split text pages " + startPage + "-" + endPage);
          }
          const data = $.NSData.dataWithContentsOfFile(ns(pdfPath));
          if (!data || Number(data.length) === 0) throw new Error("Cannot read temporary PDF " + pdfPath);
          return decodeBase64(unwrapString(data.base64EncodedStringWithOptions(0)));
        },
        close(): void {
          if (closed) return;
          closed = true;
          if (!manager.removeItemAtPathError(ns(temp), null)) {
            throw new Error("Cannot remove OCR temporary directory: " + temp);
          }
        }
      };
    }
  };
}
