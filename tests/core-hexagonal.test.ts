import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import ts from "typescript";
import { requireCocoa } from "../src/adapters/cocoa-bridge";
import { createCocoaFilePort } from "../src/adapters/cocoa-fs";
import { createNodeJxaOcrPort } from "../src/adapters/node-ocr-bridge";
import { createAnyDocConverter, type AnyDocAssets, type DocumentConverter } from "../src/core/engine";
import { planConversions, processInputs } from "../src/core/processor";
import type { OcrPort } from "../src/ports/ocr-port";
import { installAnyDocPolyfills, utf8Decode, utf8Encode } from "../src/shared/polyfills";
import { basename, dirname, join, normalize, relativePath } from "../src/shared/posix-path";
import { createMemoryFilePort } from "./memory-file-port";

const ROOT = process.cwd();
const SRC = path.join(ROOT, "src");

function collectTsFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? collectTsFiles(full) : full.endsWith(".ts") ? [full] : [];
  });
}

function inspectTsFile(absPath: string): {
  layer: string;
  relPath: string;
  specifiers: string[];
  identifiers: Set<string>;
} {
  const relPath = path.relative(SRC, absPath).replace(/\\/g, "/");
  const layer = relPath.split("/")[0];
  const sourceText = readFileSync(absPath, "utf8");
  const sf = ts.createSourceFile(absPath, sourceText, ts.ScriptTarget.ES2020, true);
  const specifiers: string[] = [];
  const identifiers = new Set<string>();

  function visit(node: ts.Node): void {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      specifiers.push(node.moduleSpecifier.text);
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference) &&
      ts.isStringLiteral(node.moduleReference.expression)
    ) {
      specifiers.push(node.moduleReference.expression.text);
    } else if (ts.isCallExpression(node)) {
      if (
        (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
          (ts.isIdentifier(node.expression) && node.expression.text === "require")) &&
        node.arguments.length > 0 &&
        ts.isStringLiteral(node.arguments[0])
      ) {
        specifiers.push(node.arguments[0].text);
      }
    }

    if (ts.isIdentifier(node)) {
      const parent = node.parent;
      const isPropertyName =
        (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
        (ts.isPropertyAssignment(parent) && parent.name === node) ||
        (ts.isPropertySignature(parent) && parent.name === node) ||
        (ts.isMethodDeclaration(parent) && parent.name === node) ||
        (ts.isMethodSignature(parent) && parent.name === node);
      if (!isPropertyName) {
        identifiers.add(node.text);
      }
    }

    ts.forEachChild(node, visit);
  }

  visit(sf);
  return { layer, relPath, specifiers, identifiers };
}

function resolveLayerTarget(fromFile: string, specifier: string): string | null {
  if (!specifier.startsWith(".")) return null;
  const resolved = path.resolve(path.dirname(fromFile), specifier);
  const rel = path.relative(SRC, resolved).replace(/\\/g, "/");
  if (rel.startsWith("..")) return "__outside_src__";
  return rel;
}

test("full src tree strictly enforces hexagonal architecture layer boundaries", () => {
  const files = collectTsFiles(SRC);
  assert.ok(files.length >= 12);

  for (const file of files) {
    const info = inspectTsFile(file);
    const { layer, relPath, specifiers, identifiers } = info;

    if (layer === "shared") {
      for (const spec of specifiers) {
        assert.ok(!spec.startsWith("node:") && spec !== "esbuild", `${relPath} forbids ${spec}`);
        const target = resolveLayerTarget(file, spec);
        assert.ok(target && target.startsWith("shared/"), `${relPath} may only import shared/: ${spec}`);
      }
      for (const forbidden of ["ObjC", "$", "process", "Buffer", "require"]) {
        assert.ok(!identifiers.has(forbidden), `${relPath} must not reference ${forbidden}`);
      }
    } else if (layer === "ports") {
      for (const spec of specifiers) {
        assert.ok(!spec.startsWith("node:") && spec !== "esbuild", `${relPath} forbids ${spec}`);
        const target = resolveLayerTarget(file, spec);
        assert.ok(target && target.startsWith("ports/"), `${relPath} may only import ports/: ${spec}`);
      }
      for (const forbidden of ["ObjC", "$", "process", "Buffer", "require"]) {
        assert.ok(!identifiers.has(forbidden), `${relPath} must not reference ${forbidden}`);
      }
    } else if (layer === "core") {
      for (const spec of specifiers) {
        assert.ok(!spec.startsWith("node:") && spec !== "esbuild", `${relPath} forbids ${spec}`);
        const target = resolveLayerTarget(file, spec);
        assert.ok(
          target &&
            (target.startsWith("core/") ||
              target.startsWith("ports/") ||
              target.startsWith("shared/")),
          `${relPath} may only import core/, ports/, or shared/: ${spec}`
        );
      }
      for (const forbidden of ["ObjC", "$", "process", "Buffer", "require"]) {
        assert.ok(!identifiers.has(forbidden), `${relPath} must not reference ${forbidden}`);
      }
    } else if (layer === "adapters") {
      const fileName = path.basename(relPath);
      const isCocoa = fileName.startsWith("cocoa-");
      const isNode = fileName.startsWith("node-");
      assert.ok(isCocoa || isNode, `${relPath} should be prefixed by platform (cocoa-* or node-*)`);

      for (const spec of specifiers) {
        if (spec.startsWith("node:")) {
          assert.ok(isNode, `${relPath} must not import ${spec}`);
          continue;
        }
        if (spec === "esbuild") {
          assert.equal(relPath, "adapters/node-assets.ts", `${relPath} must not import esbuild`);
          continue;
        }
        const target = resolveLayerTarget(file, spec);
        assert.ok(target !== null, `${relPath} unexpected bare import: ${spec}`);
        assert.ok(!target.startsWith("core/") && !target.startsWith("hosts/"), `${relPath} must not import ${target}`);
        assert.ok(
          target.startsWith("ports/") ||
            target.startsWith("shared/") ||
            target.startsWith("adapters/"),
          `${relPath} invalid import target: ${target}`
        );
        if (isCocoa) {
          assert.ok(!target.startsWith("adapters/node-"), `${relPath} must not import Node adapter ${target}`);
        }
        if (isNode) {
          assert.ok(!target.startsWith("adapters/cocoa-"), `${relPath} must not import Cocoa adapter ${target}`);
        }
      }
      if (isCocoa) {
        for (const forbidden of ["process", "Buffer", "require"]) {
          assert.ok(!identifiers.has(forbidden), `${relPath} must not reference ${forbidden}`);
        }
      }
      if (isNode) {
        for (const forbidden of ["ObjC", "$"]) {
          assert.ok(!identifiers.has(forbidden), `${relPath} must not reference ${forbidden}`);
        }
      }
    } else if (layer === "hosts") {
      if (relPath === "hosts/jxa.ts") {
        for (const spec of specifiers) {
          assert.ok(!spec.startsWith("node:") && spec !== "esbuild", `${relPath} forbids ${spec}`);
          const target = resolveLayerTarget(file, spec);
          assert.ok(target !== null, `${relPath} unexpected bare import: ${spec}`);
          assert.ok(!target.startsWith("adapters/node-") && !target.startsWith("hosts/node"), `${relPath} forbids ${target}`);
        }
        for (const forbidden of ["process", "Buffer", "require"]) {
          assert.ok(!identifiers.has(forbidden), `${relPath} must not reference ${forbidden}`);
        }
      } else if (relPath === "hosts/node.ts") {
        for (const spec of specifiers) {
          const target = resolveLayerTarget(file, spec);
          if (target) {
            assert.ok(!target.startsWith("adapters/cocoa-") && target !== "hosts/jxa", `${relPath} forbids ${target}`);
          }
        }
        for (const forbidden of ["ObjC", "$"]) {
          assert.ok(!identifiers.has(forbidden), `${relPath} must not reference ${forbidden}`);
        }
      } else {
        assert.fail(`Unexpected host file ${relPath}; src/hosts/ may only contain jxa.ts and node.ts`);
      }
    } else {
      assert.fail(`Unexpected top-level src layer in ${relPath}`);
    }
  }

  const hostFiles = files
    .map((f) => path.relative(SRC, f).replace(/\\/g, "/"))
    .filter((rel) => rel.startsWith("hosts/"))
    .sort();
  assert.deepEqual(hostFiles, ["hosts/jxa.ts", "hosts/node.ts"]);
});

test("posix-path utilities normalize, join, dirname, basename, and check relative containment", () => {
  assert.equal(normalize("/a//b/./c/../d/"), "/a/b/d");
  assert.equal(normalize("///"), "/");
  assert.equal(normalize("a/b/../c"), "a/c");
  assert.equal(normalize("./"), ".");
  assert.equal(normalize("../a"), "../a");

  assert.equal(join("/root/dir/", "sub//file.pdf"), "/root/dir/sub/file.pdf");
  assert.equal(join("/", "file.pdf"), "/file.pdf");

  assert.equal(dirname("/a/b/c.pdf"), "/a/b");
  assert.equal(dirname("/c.pdf"), "/");
  assert.equal(dirname("c.pdf"), ".");

  assert.equal(basename("/a/b/c.pdf"), "c.pdf");
  assert.equal(basename("/"), "/");
  assert.equal(basename("c.pdf"), "c.pdf");

  assert.equal(relativePath("/a/b", "/a/b/sub/doc.pdf"), "sub/doc.pdf");
  assert.equal(relativePath("/", "/doc.pdf"), "doc.pdf");
  assert.throws(() => relativePath("/a/b", "/a/bc/doc.pdf"), /outside input tree/);
});

test("chunked UTF-8 polyfills match native TextDecoder/TextEncoder without deprecated escape/unescape", () => {
  const polyfillsInfo = inspectTsFile(path.join(SRC, "shared/polyfills.ts"));
  assert.equal(polyfillsInfo.identifiers.has("escape"), false);
  assert.equal(polyfillsInfo.identifiers.has("unescape"), false);

  const nativeDecoder = new TextDecoder("utf-8", { fatal: false });
  const nativeFatalDecoder = new TextDecoder("utf-8", { fatal: true });
  const nativeEncoder = new TextEncoder();

  const samples = [
    "",
    "Hello, AnyDoc!",
    "中文标题\n\n正文内容与标点：，。！？",
    "📄 Emoji & Astral: 🚀 𐍈 𠮷野家",
    // Exceed 4096-unit chunk size and place a 4-byte emoji right across chunk boundary.
    "a".repeat(4095) + "🚀" + "汉".repeat(5000) + "b".repeat(4000)
  ];

  for (const text of samples) {
    const encoded = utf8Encode(text);
    assert.deepEqual(encoded, nativeEncoder.encode(text));
    assert.equal(utf8Decode(encoded), nativeDecoder.decode(encoded));
  }

  // BOM handling
  const withBom = new Uint8Array([0xef, 0xbb, 0xbf, 0x41, 0x42]);
  assert.equal(utf8Decode(withBom), "AB");
  assert.equal(utf8Decode(withBom, { ignoreBOM: true }), "\ufeffAB");

  // Unpaired surrogates
  const unpaired = "A\ud800B\udfffC";
  assert.deepEqual(utf8Encode(unpaired), nativeEncoder.encode(unpaired));

  // Malformed UTF-8 maximal subpart handling
  const malformedSequences = [
    new Uint8Array([0x80]),
    new Uint8Array([0xc0, 0xaf]),
    new Uint8Array([0xe1, 0x80, 0x41]),
    new Uint8Array([0xed, 0xa0, 0x80]),
    new Uint8Array([0xf0, 0x9f, 0x98]),
    new Uint8Array([0xf4, 0x90, 0x80, 0x80]),
    new Uint8Array([0xf0, 0x9f, 0x98, 0x41])
  ];
  for (const bytes of malformedSequences) {
    assert.equal(utf8Decode(bytes, { fatal: false }), nativeDecoder.decode(bytes));
    assert.throws(() => nativeFatalDecoder.decode(bytes));
    assert.throws(() => utf8Decode(bytes, { fatal: true }), TypeError);
  }
});

test("MemoryFilePort + processor handle 0-byte CSV, symlinks, numbering, and single converter initialization", () => {
  const port = createMemoryFilePort({
    "/work/tiny.csv": "a,b",
    "/work/empty.csv": "",
    "/work/report.pdf": "%PDF-1.7\ncontent",
    "/work/link.pdf": { kind: "symlink" },
    "/work/.hidden.pdf": "%PDF-1.7\nhidden",
    "/work/~$lock.docx": "lock"
  });

  let convertCalls = 0;
  const converter: DocumentConverter = {
    convert(bytes, type) {
      convertCalls++;
      return `# Converted ${type} (${bytes.length} bytes)\n\n` + "content ".repeat(10);
    },
    convertPdf() {
      throw new Error("unexpected");
    },
    getInitializationCount: () => (convertCalls > 0 ? 1 : 0)
  };

  // Single 3-byte CSV file works identically in memory without PDF-size assumptions.
  const single = processInputs(["/work/tiny.csv"], port, converter, "Node");
  assert.equal(single.failureCount, 0);
  assert.equal(single.conversionCount, 1);
  assert.equal(single.wasmInitializationCount, 1);
  assert.equal(port.readText("/work/tiny.md").includes("Converted csv (3 bytes)"), true);

  // Directory mode ignores symlinks, hidden files, and Office locks, creating /work_md.
  const dirResult = processInputs(["/work"], port, converter, "JXA");
  assert.equal(dirResult.failureCount, 0);
  assert.equal(dirResult.discoveredCount, 3);
  assert.equal(dirResult.conversionCount, 3);
  assert.equal(port.stat("/work_md/link.md"), "missing");
  assert.equal(port.stat("/work_md/.hidden.md"), "missing");
  assert.equal(port.readBytes("/work_md/empty.md").length > 0, true);
  assert.equal(port.readText("/work_md/empty.md").includes("Converted csv (0 bytes)"), true);

  // Subsequent runs plan /work_md 2, /work_md 3, ... cleanly in memory.
  const nextPlan = planConversions(["/work"], port);
  assert.deepEqual(
    nextPlan.map((t) => t.output),
    ["/work_md 2/empty.md", "/work_md 2/report.md", "/work_md 2/tiny.md"]
  );
  port.ensureDirectory("/work_md 2");
  assert.equal(planConversions(["/work"], port)[0].output, "/work_md 3/empty.md");
});

test("processInputs routes image OCR without initializing WASM and skips blank OCR", () => {
  const port = createMemoryFilePort({
    "/img/has-text.png": new Uint8Array([1, 2, 3]),
    "/img/blank.jpg": new Uint8Array([4, 5, 6])
  });

  let wasmInitCount = 0;
  const converter: DocumentConverter = {
    convert() {
      wasmInitCount++;
      throw new Error("WASM must not be invoked for images");
    },
    convertPdf() {
      wasmInitCount++;
      throw new Error("WASM must not be invoked for images");
    },
    getInitializationCount: () => wasmInitCount
  };

  const ocrPort: OcrPort = {
    ocrImage(inputPath) {
      return inputPath.endsWith("has-text.png") ? "Extracted image text" : "   \n  ";
    },
    recoverPdf() {
      throw new Error("unexpected");
    }
  };

  const res = processInputs(["/img"], port, converter, "JXA", ocrPort);
  assert.equal(res.wasmInitializationCount, 0);
  assert.equal(res.discoveredCount, 2);
  assert.equal(res.conversionCount, 1);
  assert.equal(res.skippedCount, 1);
  assert.equal(res.failureCount, 0);
  assert.equal(port.readText("/img_md/has-text.md"), "Extracted image text");
  assert.equal(port.stat("/img_md/blank.md"), "missing");
});

test("processInputs handles needsOcr PDF recovery and missing ocrPort failures cleanly", () => {
  const port = createMemoryFilePort({
    "/docs/mixed.pdf": "%PDF-1.7\nmixed",
    "/docs/photo.png": new Uint8Array([1, 2])
  });

  let initCount = 0;
  const converter: DocumentConverter = {
    convert() {
      initCount = 1;
      throw new Error("pages 2 of 3 need OCR");
    },
    convertPdf(bytes) {
      return `chunk(${bytes.length})`;
    },
    getInitializationCount: () => initCount
  };

  // Without ocrPort, both image and needsOcr PDF report failures cleanly.
  const withoutOcr = processInputs(["/docs"], port, converter, "Node");
  assert.equal(withoutOcr.conversionCount, 0);
  assert.equal(withoutOcr.failureCount, 2);
  assert.match(withoutOcr.failures[0].message, /pages 2 of 3 need OCR/);
  assert.match(withoutOcr.failures[1].message, /Vision OCR host is required/);

  // With ocrPort, mixed PDF recovers with structured ocrRecovery metadata.
  const ocrPort: OcrPort = {
    ocrImage: () => "Photo text",
    recoverPdf(inputPath, request, convertPdfBytes) {
      assert.equal(inputPath, "/docs/mixed.pdf");
      assert.deepEqual(request, { pages: [2], pageCount: 3 });
      return convertPdfBytes(new Uint8Array([1, 2, 3])) + "\n\n---\n\nOCR page 2\n";
    }
  };

  const withOcr = processInputs(["/docs"], port, converter, "JXA", ocrPort);
  assert.equal(withOcr.failureCount, 0);
  assert.equal(withOcr.conversionCount, 2);
  assert.equal(withOcr.wasmInitializationCount, 1);
  assert.deepEqual(withOcr.conversions[0].ocrRecovery, {
    code: "needsOcr",
    pages: [2],
    pageCount: 3
  });
  assert.equal(port.readText("/docs_md/mixed.md"), "chunk(3)\n\n---\n\nOCR page 2\n");
  assert.equal(port.readText("/docs_md/photo.md"), "Photo text");
});

test("createAnyDocConverter keeps state isolated per converter instance with zero global counter", () => {
  const invalidAssets: AnyDocAssets = {
    wasmBytes: new Uint8Array([0, 1, 2]),
    glueCode: ""
  };
  const converterA = createAnyDocConverter(invalidAssets);
  const converterB = createAnyDocConverter(invalidAssets);
  assert.equal(converterA.getInitializationCount(), 0);
  assert.equal(converterB.getInitializationCount(), 0);
  assert.throws(() => converterA.convert(new Uint8Array([1]), "csv"));
  assert.equal(converterA.getInitializationCount(), 0);
  assert.equal(converterB.getInitializationCount(), 0);
});

test("installAnyDocPolyfills installs working TextDecoder, TextEncoder, and crypto shims when absent", () => {
  const keys = ["TextDecoder", "TextEncoder", "crypto"] as const;
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of keys) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    delete (globalThis as any)[key];
  }

  try {
    installAnyDocPolyfills();

    const ShimEncoder = (globalThis as any).TextEncoder;
    const ShimDecoder = (globalThis as any).TextDecoder;
    const shimCrypto = (globalThis as any).crypto;

    assert.equal(typeof ShimEncoder, "function");
    assert.equal(typeof ShimDecoder, "function");
    assert.equal(typeof shimCrypto.getRandomValues, "function");

    const encoded = new ShimEncoder().encode("你好🚀");
    assert.equal(new ShimDecoder("utf-8").decode(encoded), "你好🚀");
    assert.equal(new ShimDecoder("utf-8").decode(encoded.buffer), "你好🚀");

    // Non-zero byteOffset DataView slicing
    const padded = new Uint8Array(encoded.length + 4);
    padded.set(encoded, 2);
    const slicedView = new DataView(padded.buffer, 2, encoded.length);
    assert.equal(new ShimDecoder("utf-8").decode(slicedView), "你好🚀");
    assert.equal(new ShimDecoder("utf-8").decode(undefined), "");

    const withBom = new Uint8Array([0xef, 0xbb, 0xbf, 0x41]);
    assert.equal(new ShimDecoder("utf-8", { ignoreBOM: true }).decode(withBom), "\ufeffA");
    assert.throws(
      () => new ShimDecoder("utf-8", { fatal: true }).decode(new Uint8Array([0xff])),
      TypeError
    );

    const randomBuf = new Uint8Array(8);
    const returned = shimCrypto.getRandomValues(randomBuf);
    assert.equal(returned, randomBuf);
    assert.equal(returned.length, 8);
  } finally {
    for (const key of keys) {
      const desc = saved.get(key);
      if (desc) {
        Object.defineProperty(globalThis, key, desc);
      } else {
        delete (globalThis as any)[key];
      }
    }
  }
});

test("createNodeJxaOcrPort handles missing bundle, noisy JSON output, blank skips, metadata mismatches, and path traversal", () => {
  const missingPort = createNodeJxaOcrPort("/tmp/nonexistent-anydoc-bundle-does-not-exist.js");
  assert.throws(
    () => missingPort.ocrImage("/tmp/sample.png"),
    /Native Vision OCR in Node requires the JXA bundle; run npm run build first/
  );

  const fixtureDir = mkdtempSync(path.join(os.tmpdir(), "anydoc-ocr-bridge-test-"));
  try {
    const outsideDir = path.join(fixtureDir, "outside");
    const helperScript = path.join(fixtureDir, "fake-jxa.cjs");
    const outsideOutput = path.join(outsideDir, "escaped.md");
    writeFileSync(
      helperScript,
      `
const fs = require("node:fs");
const source = process.argv[2];
const mode = fs.readFileSync(source, "utf8").trim();
const outMd = source.replace(/\\.[^.]+$/, ".md");

if (mode === "ok-image") {
  fs.writeFileSync(outMd, "# Image OCR\\n");
  console.log("diagnostic line before JSON");
  console.log(JSON.stringify({
    schema: 1,
    runtime: "JXA",
    mode: "single-process",
    wasmInitializationCount: 0,
    discoveredCount: 1,
    conversionCount: 1,
    conversions: [{ input: source, output: outMd, markdownCharacters: 12, note: "contains {braces} and \\"quotes\\"" }],
    skippedCount: 0,
    skipped: [],
    failureCount: 0,
    failures: []
  }, null, 2));
} else if (mode === "ok-pdf") {
  fs.writeFileSync(outMd, "# Recovered PDF\\n");
  console.log(JSON.stringify({
    schema: 1,
    runtime: "JXA",
    mode: "single-process",
    wasmInitializationCount: 1,
    discoveredCount: 1,
    conversionCount: 1,
    conversions: [{
      input: source,
      output: outMd,
      markdownCharacters: 16,
      ocrRecovery: { code: "needsOcr", pages: [2, 4], pageCount: 5 }
    }],
    skippedCount: 0,
    skipped: [],
    failureCount: 0,
    failures: []
  }));
} else if (mode === "blank") {
  console.log(JSON.stringify({
    schema: 1,
    runtime: "JXA",
    mode: "single-process",
    wasmInitializationCount: 0,
    discoveredCount: 1,
    conversionCount: 0,
    conversions: [],
    skippedCount: 1,
    skipped: [{ input: source, output: outMd }],
    failureCount: 0,
    failures: []
  }));
} else if (mode === "bad-meta") {
  fs.writeFileSync(outMd, "# Bad meta\\n");
  console.log(JSON.stringify({
    schema: 1,
    runtime: "JXA",
    mode: "single-process",
    wasmInitializationCount: 1,
    discoveredCount: 1,
    conversionCount: 1,
    conversions: [{
      input: source,
      output: outMd,
      markdownCharacters: 11,
      ocrRecovery: { code: "needsOcr", pages: [1], pageCount: 5 }
    }],
    skippedCount: 0,
    skipped: [],
    failureCount: 0,
    failures: []
  }));
} else if (mode === "traversal") {
  console.log(JSON.stringify({
    schema: 1,
    runtime: "JXA",
    mode: "single-process",
    wasmInitializationCount: 0,
    discoveredCount: 1,
    conversionCount: 1,
    conversions: [{ input: source, output: ${JSON.stringify(outsideOutput)}, markdownCharacters: 5 }],
    skippedCount: 0,
    skipped: [],
    failureCount: 0,
    failures: []
  }));
}
`,
      "utf8"
    );

    const ocrPort = createNodeJxaOcrPort({
      bundlePath: helperScript,
      command: process.execPath,
      commandArgs: []
    });

    const imgOk = path.join(fixtureDir, "ok.png");
    writeFileSync(imgOk, "ok-image");
    assert.equal(ocrPort.ocrImage(imgOk), "# Image OCR\n");

    const pdfOk = path.join(fixtureDir, "ok.pdf");
    writeFileSync(pdfOk, "ok-pdf");
    assert.equal(
      ocrPort.recoverPdf(pdfOk, { pages: [2, 4], pageCount: 5 }, () => ""),
      "# Recovered PDF\n"
    );

    const imgBlank = path.join(fixtureDir, "blank.png");
    writeFileSync(imgBlank, "blank");
    assert.equal(ocrPort.ocrImage(imgBlank), "");

    const pdfBadMeta = path.join(fixtureDir, "bad.pdf");
    writeFileSync(pdfBadMeta, "bad-meta");
    assert.throws(
      () => ocrPort.recoverPdf(pdfBadMeta, { pages: [2, 4], pageCount: 5 }, () => ""),
      /JXA recovery metadata mismatch/
    );

    const imgTraversal = path.join(fixtureDir, "traversal.png");
    writeFileSync(imgTraversal, "traversal");
    assert.throws(
      () => ocrPort.ocrImage(imgTraversal),
      /outside its temporary directory/
    );
  } finally {
    rmSync(fixtureDir, { recursive: true, force: true });
  }
});

test("cocoa-bridge and cocoa-fs handle missing bridge, 0-byte and short files, and overwrite protection", () => {
  assert.throws(() => requireCocoa("Foundation"), /JXA Objective-C bridge unavailable/);

  const savedObjC = (globalThis as any).ObjC;
  const savedDollar = (globalThis as any).$;
  try {
    const existingFiles = new Map<string, string>([
      ["/root/empty.csv", ""],
      ["/root/tiny.csv", "YSxi"], // "a,b"
      ["/root/exist.md", "b2xk"]
    ]);
    const dirs = new Map<string, string[]>([["/root", ["empty.csv", "tiny.csv", "sub"]]]);
    dirs.set("/root/sub", []);

    (globalThis as any).ObjC = {
      import(_framework: string) {},
      unwrap(v: any) {
        return v;
      }
    };
    (globalThis as any).$ = {
      NSFileType: "NSFileType",
      NSFileTypeDirectory: "NSFileTypeDirectory",
      NSFileTypeRegular: "NSFileTypeRegular",
      NSFileTypeSymbolicLink: "NSFileTypeSymbolicLink",
      NSUTF8StringEncoding: 4,
      NSDictionary: { dictionary: {} },
      NSString: {
        stringWithString: (s: string) => ({
          toString: () => s,
          dataUsingEncoding: () => s
        })
      },
      NSData: {
        dataWithContentsOfFile: (p: any) => {
          const pathStr = String(p);
          if (!existingFiles.has(pathStr)) return null;
          const b64 = existingFiles.get(pathStr)!;
          return {
            length: b64 === "" ? 0 : Buffer.from(b64, "base64").length,
            base64EncodedStringWithOptions: () => b64
          };
        }
      },
      NSFileManager: {
        defaultManager: {
          attributesOfItemAtPathError: (p: any) => {
            const pathStr = String(p);
            if (dirs.has(pathStr)) return { NSFileType: "NSFileTypeDirectory" };
            if (existingFiles.has(pathStr)) return { NSFileType: "NSFileTypeRegular" };
            return null;
          },
          contentsOfDirectoryAtPathError: (p: any) =>
            dirs.get(String(p).replace(/\/+$/, "") || "/") ?? null,
          createFileAtPathContentsAttributes: (p: any, data: any) => {
            existingFiles.set(String(p), Buffer.from(String(data)).toString("base64"));
            return true;
          },
          createDirectoryAtPathWithIntermediateDirectoriesAttributesError: (p: any) => {
            dirs.set(String(p), []);
            return true;
          }
        }
      }
    };

    const port = createCocoaFilePort();
    assert.deepEqual(port.readBytes("/root/empty.csv"), new Uint8Array(0));
    assert.deepEqual(port.readBytes("/root/tiny.csv"), new Uint8Array([97, 44, 98]));
    assert.throws(() => port.readBytes("/root/missing.csv"), /Cannot read file/);
    assert.deepEqual(port.listEntries("/root/"), [
      { name: "empty.csv", kind: "file" },
      { name: "tiny.csv", kind: "file" },
      { name: "sub", kind: "directory" }
    ]);
    assert.throws(() => port.writeText("/root/exist.md", "new"), /Markdown already exists/);
  } finally {
    if (savedObjC === undefined) delete (globalThis as any).ObjC;
    else (globalThis as any).ObjC = savedObjC;
    if (savedDollar === undefined) delete (globalThis as any).$;
    else (globalThis as any).$ = savedDollar;
  }
});

test("adapters/node-assets loads WASM/glue while hosts/node.ts remains a minimal composition root", async () => {
  const nodeHost = readFileSync(path.join(SRC, "hosts/node.ts"), "utf8");
  assert.doesNotMatch(nodeHost, /isDirectEntry/);
  assert.doesNotMatch(nodeHost, /esbuild/);
  const { loadPackageAssets } = await import("../src/adapters/node-assets");
  const { wasmBytes, glueCode } = loadPackageAssets();
  assert.ok(wasmBytes.length > 100_000);
  assert.deepEqual(Array.from(wasmBytes.subarray(0, 4)), [0, 97, 115, 109]);
  assert.match(glueCode, /\bWasmGlue\b/);
});


