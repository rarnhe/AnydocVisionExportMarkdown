#!/usr/bin/env node
"use strict";
/*
 * Two standalone macOS JXA deliverables, sharing one TypeScript/WASM engine:
 * - osascript: CLI run(argv), executable shebang
 * - Automator: top-level WASM IIFE followed by run(input, parameters)
 * Build-time Node/esbuild only; no runtime Node, JSC or subprocess.
 */
const fs = require("node:fs");
const path = require("node:path");
const esbuild = require("esbuild");
const root = __dirname;

function loadPackageAssets() {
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

const {wasmBytes, glueCode} = loadPackageAssets();
const outDir = path.join(root, "dist");
fs.mkdirSync(outDir, {recursive: true});
const common = {
  entryPoints: [path.join(root, "src", "hosts", "jxa.ts")],
  bundle: true,
  platform: "neutral",
  format: "iife",
  globalName: "JxaAnyDoc",
  target: "es2020",
  define: {
    "__EMBEDDED_WASM_B64__": JSON.stringify(Buffer.from(wasmBytes).toString("base64")),
    "__EMBEDDED_GLUE_CODE__": JSON.stringify(glueCode)
  },
  logLevel: "info"
};
const cli = path.join(outDir, "anydoc-wasm.osascript.js");
const automator = path.join(outDir, "anydoc-wasm.automator.js");
esbuild.buildSync({
  ...common,
  outfile: cli,
  banner: {js: "#!/usr/bin/osascript -l JavaScript"},
  footer: {js: "\nfunction run(argv) { return JxaAnyDoc.run(argv); }\n"}
});
fs.chmodSync(cli, 0o755);
// The self-contained WASM engine is defined at top level, outside Automator's
// entrypoint. Automator's run() is a thin adapter for a single Finder selection.
esbuild.buildSync({
  ...common,
  outfile: automator,
  footer: {js: `
function run(input, parameters) {
  ObjC.import("Foundation");
  if (!input || input.length !== 1) {
    throw new Error("Select exactly one supported file or one folder in Finder.");
  }
  var item = input[0];
  var posixPath;
  if (typeof item === "string") {
    posixPath = item;
  } else {
    var raw = item.toString();
    posixPath = ObjC.unwrap($.NSURL.fileURLWithPath(raw).path);
  }
  if (typeof posixPath !== "string" || !posixPath) {
    throw new Error("Automator did not supply a valid POSIX path.");
  }
  var response = JxaAnyDoc.run([posixPath]);
  var result = JSON.parse(response);
  if (result.failureCount) {
    throw new Error("AnyDoc failed converting " + result.failureCount + " file(s): " +
      JSON.stringify(result.failures));
  }
  return input;
}
`}
});

console.log(JSON.stringify({
  artifacts: ["dist/anydoc-wasm.osascript.js", "dist/anydoc-wasm.automator.js"],
  wasmBytes: wasmBytes.length,
  glueBytes: Buffer.byteLength(glueCode),
  bundleBytes: {
    osascript: fs.statSync(cli).size,
    automator: fs.statSync(automator).size
  },
  jsc: false,
  runtimeDependencies: []
}));
