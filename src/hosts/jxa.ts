import { createCocoaFilePort } from "../adapters/cocoa-fs";
import { createCocoaOcrBackend } from "../adapters/cocoa-ocr";
import { createAnyDocConverter } from "../core/engine";
import { createNativeOcrPort } from "../core/ocr-recovery";
import { processInputs } from "../core/processor";
import { decodeBase64 } from "../shared/base64";

/** Replaced with package bytes and esbuild-transformed glue by root build.js. */
declare const __EMBEDDED_WASM_B64__: string;
declare const __EMBEDDED_GLUE_CODE__: string;

export function run(argv: string[] = []): string {
  const converter = createAnyDocConverter({
    wasmBytes: decodeBase64(__EMBEDDED_WASM_B64__),
    glueCode: __EMBEDDED_GLUE_CODE__
  });
  const result = processInputs(
    Array.from(argv),
    createCocoaFilePort(),
    converter,
    "JXA",
    createNativeOcrPort(createCocoaOcrBackend())
  );
  return JSON.stringify(result, null, 2);
}
