import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import ts from "typescript";
import { createAnyDocConverter, type AnyDocAssets, type DocumentConverter } from "../src/core/engine";
import { planConversions, processInputs } from "../src/core/processor";
import type { OcrPort } from "../src/ports/ocr-port";
import { utf8Decode, utf8Encode } from "../src/shared/polyfills";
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
      for (const forbidden of ["ObjC", "process", "Buffer", "require"]) {
        assert.ok(!identifiers.has(forbidden), `${relPath} must not reference ${forbidden}`);
      }
    } else if (layer === "ports") {
      for (const spec of specifiers) {
        assert.ok(!spec.startsWith("node:") && spec !== "esbuild", `${relPath} forbids ${spec}`);
        const target = resolveLayerTarget(file, spec);
        assert.ok(target && target.startsWith("ports/"), `${relPath} may only import ports/: ${spec}`);
      }
      for (const forbidden of ["ObjC", "process", "Buffer", "require"]) {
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
      for (const forbidden of ["ObjC", "process", "Buffer", "require"]) {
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
        assert.notEqual(spec, "esbuild", `${relPath} must not import esbuild`);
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
        assert.ok(!identifiers.has("ObjC"), `${relPath} must not reference ObjC`);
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
      } else if (relPath.startsWith("hosts/node")) {
        for (const spec of specifiers) {
          const target = resolveLayerTarget(file, spec);
          if (target) {
            assert.ok(!target.startsWith("adapters/cocoa-") && target !== "hosts/jxa", `${relPath} forbids ${target}`);
          }
        }
        assert.ok(!identifiers.has("ObjC"), `${relPath} must not reference ObjC`);
      }
    }
  }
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
