import { installAnyDocPolyfills } from "../shared/polyfills";

export interface AnyDocAssets {
  readonly wasmBytes: Uint8Array;
  readonly glueCode: string;
}

export interface DocumentConverter {
  convert(bytes: Uint8Array, type: string): string;
  convertPdf(bytes: Uint8Array): string;
  getInitializationCount(): number;
}

interface AnyDocGlue {
  initSync?: (options: { module: WebAssembly.Module }) => unknown;
  default?: {
    initSync?: (options: { module: WebAssembly.Module }) => unknown;
    toMarkdownBytes?: (bytes: Uint8Array, format?: string) => Uint8Array | string;
  };
  toMarkdownBytes?: (bytes: Uint8Array, format?: string) => Uint8Array | string;
  to_markdown_bytes?: (bytes: Uint8Array, format?: string) => Uint8Array | string;
}

export class AnyDocEngine {
  private readonly convertFn: (bytes: Uint8Array, format?: string) => Uint8Array | string;

  constructor(assets: AnyDocAssets) {
    installAnyDocPolyfills();
    // TS 5.9 DOM BufferSource excludes Uint8Array<ArrayBufferLike>; create a real ArrayBuffer-backed view.
    const wasmBytes = new Uint8Array(new ArrayBuffer(assets.wasmBytes.length));
    wasmBytes.set(assets.wasmBytes);
    if (typeof WebAssembly === "undefined" || !WebAssembly.validate(wasmBytes)) {
      throw new Error("Actual AnyDoc WebAssembly module is invalid or unavailable");
    }
    // Convert wasm-bindgen ESM to IIFE at build time; evaluate the same glue in Node and JXA.
    // Assets are from the pinned trusted npm package, NEVER from untrusted user input.
    const glue = new Function(assets.glueCode + "\nreturn WasmGlue;")() as AnyDocGlue;
    const init = glue.initSync || glue.default?.initSync;
    if (typeof init !== "function") throw new Error("AnyDoc wasm-bindgen initSync missing");
    const module = new WebAssembly.Module(wasmBytes);
    // wasm-bindgen initializes the instance and connects imports to the glue.
    init.call(glue.initSync ? glue : glue.default, { module });
    const convert = glue.toMarkdownBytes || glue.to_markdown_bytes || glue.default?.toMarkdownBytes;
    if (typeof convert !== "function") throw new Error("AnyDoc toMarkdownBytes export missing");
    this.convertFn = convert;
  }

  convert(bytes: Uint8Array, type: string): string {
    if (type === "pdf" && (bytes.length < 5 || String.fromCharCode(...bytes.subarray(0, 5)) !== "%PDF-")) {
      throw new Error("Input is not a PDF");
    }
    // Let AnyDoc inspect the document bytes for all self-describing formats.
    // CSV has no dependable magic signature, so it is the sole format passed explicitly.
    const result = type.toLowerCase() === "csv"
      ? this.convertFn(bytes, "csv")
      : this.convertFn(bytes);
    const markdown = typeof result === "string"
      ? result
      : new TextDecoder("utf-8").decode(new Uint8Array(result));
    if (markdown.trim().length < 30) throw new Error("Converted Markdown empty or too short");
    return markdown;
  }

  convertPdf(bytes: Uint8Array): string {
    return this.convert(bytes, "pdf");
  }
}

/** Lazy, session-scoped WASM engine wrapper; avoids module-global mutable state. */
export function createAnyDocConverter(assets: AnyDocAssets): DocumentConverter {
  let instance: AnyDocEngine | undefined;
  let initializationCount = 0;

  const getEngine = (): AnyDocEngine => {
    if (!instance) {
      instance = new AnyDocEngine(assets);
      initializationCount += 1;
    }
    return instance;
  };

  return {
    convert(bytes, type) {
      return getEngine().convert(bytes, type);
    },
    convertPdf(bytes) {
      return getEngine().convertPdf(bytes);
    },
    getInitializationCount() {
      return initializationCount;
    }
  };
}
