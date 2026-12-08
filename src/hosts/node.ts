import * as fs from "node:fs";
import * as path from "node:path";
import * as esbuild from "esbuild";
import { createNodeFilePort } from "../adapters/node-fs";
import { createNodeJxaOcrPort } from "../adapters/node-ocr-bridge";
import { createAnyDocConverter, type AnyDocAssets } from "../core/engine";
import { processInputs } from "../core/processor";

/**
 * Node-only source of truth for package discovery, WASM validation and
 * wasm-bindgen glue transformation. Imported by build.js through tsx/cjs.
 * Never reachable from the JXA bundle entry point.
 */
export function loadPackageAssets(): AnyDocAssets {
  const packageDir = path.dirname(require.resolve("@firecrawl/anydoc-wasm"));
  const wasmPath = path.join(packageDir, "anydoc_wasm_bg.wasm");
  const gluePath = ["anydoc_wasm.js", "anydoc_wasm_bg.js"]
    .map((name) => path.join(packageDir, name))
    .find((candidate) => fs.existsSync(candidate));
  if (!gluePath) throw new Error("AnyDoc wasm-bindgen glue was not found");
  const wasmBytes = new Uint8Array(fs.readFileSync(wasmPath));
  if (
    wasmBytes.length < 8 ||
    wasmBytes[0] !== 0 ||
    wasmBytes[1] !== 97 ||
    wasmBytes[2] !== 115 ||
    wasmBytes[3] !== 109
  ) {
    throw new Error("Unexpected AnyDoc WASM magic");
  }
  const glueCode = esbuild.transformSync(fs.readFileSync(gluePath, "utf8"), {
    loader: "js",
    target: "es2020",
    format: "iife",
    globalName: "WasmGlue"
  }).code;
  return { wasmBytes, glueCode };
}

export function run(argv: string[] = process.argv.slice(2)): void {
  try {
    const converter = createAnyDocConverter(loadPackageAssets());
    const result = processInputs(
      argv,
      createNodeFilePort(),
      converter,
      "Node",
      createNodeJxaOcrPort()
    );
    console.log(JSON.stringify(result, null, 2));
    if (result.failureCount) process.exitCode = 1;
  } catch (error) {
    console.error("Node AnyDoc conversion failed:", error);
    process.exitCode = 1;
  }
}

function isDirectEntry(): boolean {
  if (typeof require !== "undefined" && typeof module !== "undefined" && require.main === module) {
    return true;
  }
  const entry = process.argv[1];
  return (
    typeof entry === "string" &&
    typeof __filename === "string" &&
    path.resolve(entry) === path.resolve(__filename)
  );
}

if (isDirectEntry()) {
  run();
}
