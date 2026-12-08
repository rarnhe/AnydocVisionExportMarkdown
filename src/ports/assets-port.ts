/** Host-neutral AnyDoc WASM & glue asset bundle contract; no Node, Objective-C, or core dependencies. */
export interface AnyDocAssets {
  readonly wasmBytes: Uint8Array;
  readonly glueCode: string;
}
