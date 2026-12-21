import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assembleOcrChunks,
  createNativeOcrPort,
  executePdfOcrPlan,
  joinOcrLines
} from "../src/core/ocr-recovery";
import type { NativeOcrBackend, PdfOcrSession } from "../src/ports/ocr-port";

test("Vision pages with no recognized text are valid empty chunks", () => {
  assert.equal(joinOcrLines([]), "");
  assert.equal(joinOcrLines(["  ", "\t"]), "");
  assert.equal(joinOcrLines(["第一行", "  ", "Second line"]), "第一行\nSecond line");
});

test("empty OCR chunks are omitted while non-empty chunks retain page order", () => {
  const markdown = assembleOcrChunks([
    "first page text",
    joinOcrLines([]),
    "",
    "last page text"
  ]);
  assert.equal(markdown, "first page text\n\n---\n\nlast page text\n");
});

test("all-empty OCR chunks produce no Markdown content", () => {
  assert.equal(assembleOcrChunks(["", joinOcrLines([]), "  ", "\n"]), "");
});

test("executePdfOcrPlan interleaves text ranges and OCR pages in order and closes session", () => {
  const events: string[] = [];
  let closed = false;
  const session: PdfOcrSession = {
    pageCount: 5,
    ocrPageLines(pageNumber) {
      events.push("ocr:" + pageNumber);
      return pageNumber === 2 ? ["Page 2 line 1", "  ", "Page 2 line 2"] : [];
    },
    extractPdfRangeBytes(startPage, endPage) {
      events.push(`extract:${startPage}-${endPage}`);
      return new TextEncoder().encode(`text(${startPage}-${endPage})`);
    },
    close() {
      closed = true;
      events.push("close");
    }
  };

  const markdown = executePdfOcrPlan(
    { pages: [2, 4], pageCount: 5 },
    session,
    (bytes) => {
      const text = new TextDecoder().decode(bytes);
      events.push("convert:" + text);
      return text;
    }
  );

  assert.equal(closed, true);
  assert.deepEqual(events, [
    "extract:1-1",
    "convert:text(1-1)",
    "ocr:2",
    "extract:3-3",
    "convert:text(3-3)",
    "ocr:4",
    "extract:5-5",
    "convert:text(5-5)",
    "close"
  ]);
  assert.equal(
    markdown,
    "text(1-1)\n\n---\n\nPage 2 line 1\nPage 2 line 2\n\n---\n\ntext(3-3)\n\n---\n\ntext(5-5)\n"
  );
});

test("executePdfOcrPlan closes session even when page count mismatches", () => {
  let closed = false;
  const session: PdfOcrSession = {
    pageCount: 3,
    ocrPageLines() {
      throw new Error("should not run");
    },
    extractPdfRangeBytes() {
      throw new Error("should not run");
    },
    close() {
      closed = true;
    }
  };

  assert.throws(
    () => executePdfOcrPlan({ pages: [1], pageCount: 4 }, session, () => ""),
    /page count mismatch: 3 vs 4/
  );
  assert.equal(closed, true);
});

test("createNativeOcrPort delegates image OCR and PDF recovery to NativeOcrBackend", () => {
  let closed = false;
  const backend: NativeOcrBackend = {
    recognizeImageLines(inputPath) {
      assert.equal(inputPath, "/tmp/sample.png");
      return ["Line A", " ", "Line B"];
    },
    openPdfSession(inputPath) {
      assert.equal(inputPath, "/tmp/mixed.pdf");
      return {
        pageCount: 2,
        ocrPageLines: (page) => (page === 2 ? ["Scanned page"] : []),
        extractPdfRangeBytes: (start, end) => new Uint8Array([start, end]),
        close: () => {
          closed = true;
        }
      };
    }
  };

  const ocrPort = createNativeOcrPort(backend);
  assert.equal(ocrPort.ocrImage("/tmp/sample.png"), "Line A\nLine B");
  const pdfMd = ocrPort.recoverPdf(
    "/tmp/mixed.pdf",
    { pages: [2], pageCount: 2 },
    (bytes) => `pdf[${bytes[0]}-${bytes[1]}]`
  );
  assert.equal(closed, true);
  assert.equal(pdfMd, "pdf[1-1]\n\n---\n\nScanned page\n");
});
