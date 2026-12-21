/** Host shims from the successful real-AnyDoc JXA probe.
 * Do not polyfill WebAssembly itself: actual native WASM support is required.
 */

export interface Utf8DecodeOptions {
  fatal?: boolean;
  ignoreBOM?: boolean;
}

const DECODE_CHUNK_SIZE = 4096;

/** Standards-compliant chunked UTF-8 decoder without deprecated escape()/unescape(). */
export function utf8Decode(bytes: Uint8Array, options?: Utf8DecodeOptions): string {
  if (!bytes || bytes.length === 0) return "";
  const fatal = Boolean(options?.fatal);
  const ignoreBOM = Boolean(options?.ignoreBOM);

  let i = 0;
  if (!ignoreBOM && bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    i = 3;
  }

  const parts: string[] = [];
  const units: number[] = [];

  const pushUnit = (unit: number): void => {
    units.push(unit);
    if (units.length >= DECODE_CHUNK_SIZE) {
      parts.push(String.fromCharCode(...units));
      units.length = 0;
    }
  };

  const handleInvalid = (advance: number): void => {
    if (fatal) {
      throw new TypeError("Invalid UTF-8 byte sequence");
    }
    pushUnit(0xfffd);
    i += advance;
  };

  while (i < bytes.length) {
    const b0 = bytes[i];
    if (b0 < 0x80) {
      pushUnit(b0);
      i += 1;
      continue;
    }

    if (b0 >= 0xc2 && b0 <= 0xdf) {
      if (i + 1 >= bytes.length) {
        handleInvalid(1);
        continue;
      }
      const b1 = bytes[i + 1];
      if (b1 < 0x80 || b1 > 0xbf) {
        handleInvalid(1);
        continue;
      }
      pushUnit(((b0 & 0x1f) << 6) | (b1 & 0x3f));
      i += 2;
      continue;
    }

    if (b0 >= 0xe0 && b0 <= 0xef) {
      if (i + 1 >= bytes.length) {
        handleInvalid(1);
        continue;
      }
      const b1 = bytes[i + 1];
      const minB1 = b0 === 0xe0 ? 0xa0 : 0x80;
      const maxB1 = b0 === 0xed ? 0x9f : 0xbf;
      if (b1 < minB1 || b1 > maxB1) {
        handleInvalid(1);
        continue;
      }
      if (i + 2 >= bytes.length) {
        handleInvalid(2);
        continue;
      }
      const b2 = bytes[i + 2];
      if (b2 < 0x80 || b2 > 0xbf) {
        handleInvalid(2);
        continue;
      }
      pushUnit(((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f));
      i += 3;
      continue;
    }

    if (b0 >= 0xf0 && b0 <= 0xf4) {
      if (i + 1 >= bytes.length) {
        handleInvalid(1);
        continue;
      }
      const b1 = bytes[i + 1];
      const minB1 = b0 === 0xf0 ? 0x90 : 0x80;
      const maxB1 = b0 === 0xf4 ? 0x8f : 0xbf;
      if (b1 < minB1 || b1 > maxB1) {
        handleInvalid(1);
        continue;
      }
      if (i + 2 >= bytes.length) {
        handleInvalid(2);
        continue;
      }
      const b2 = bytes[i + 2];
      if (b2 < 0x80 || b2 > 0xbf) {
        handleInvalid(2);
        continue;
      }
      if (i + 3 >= bytes.length) {
        handleInvalid(3);
        continue;
      }
      const b3 = bytes[i + 3];
      if (b3 < 0x80 || b3 > 0xbf) {
        handleInvalid(3);
        continue;
      }
      const cp =
        ((b0 & 0x07) << 18) |
        ((b1 & 0x3f) << 12) |
        ((b2 & 0x3f) << 6) |
        (b3 & 0x3f);
      const adj = cp - 0x10000;
      pushUnit(0xd800 + (adj >> 10));
      pushUnit(0xdc00 + (adj & 0x3ff));
      i += 4;
      continue;
    }

    handleInvalid(1);
  }

  if (units.length > 0) {
    parts.push(String.fromCharCode(...units));
  }
  return parts.join("");
}

/** Standards-compliant UTF-8 encoder without deprecated escape()/unescape(). */
export function utf8Encode(text: string): Uint8Array {
  if (!text) return new Uint8Array(0);
  const out = new Uint8Array(text.length * 3);
  let pos = 0;

  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) {
      out[pos++] = code;
    } else if (code < 0x800) {
      out[pos++] = 0xc0 | (code >> 6);
      out[pos++] = 0x80 | (code & 0x3f);
    } else if (code >= 0xd800 && code <= 0xdbff) {
      if (i + 1 < text.length) {
        const low = text.charCodeAt(i + 1);
        if (low >= 0xdc00 && low <= 0xdfff) {
          const cp = 0x10000 + ((code - 0xd800) << 10) + (low - 0xdc00);
          out[pos++] = 0xf0 | (cp >> 18);
          out[pos++] = 0x80 | ((cp >> 12) & 0x3f);
          out[pos++] = 0x80 | ((cp >> 6) & 0x3f);
          out[pos++] = 0x80 | (cp & 0x3f);
          i += 1;
          continue;
        }
      }
      // Unpaired high surrogate -> U+FFFD
      out[pos++] = 0xef;
      out[pos++] = 0xbf;
      out[pos++] = 0xbd;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      // Unpaired low surrogate -> U+FFFD
      out[pos++] = 0xef;
      out[pos++] = 0xbf;
      out[pos++] = 0xbd;
    } else {
      out[pos++] = 0xe0 | (code >> 12);
      out[pos++] = 0x80 | ((code >> 6) & 0x3f);
      out[pos++] = 0x80 | (code & 0x3f);
    }
  }

  return out.slice(0, pos);
}

function toUint8Array(input?: ArrayBufferView | ArrayBuffer): Uint8Array {
  if (!input) return new Uint8Array(0);
  if (input instanceof Uint8Array) return input;
  if (ArrayBuffer.isView(input)) {
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  }
  if (input instanceof ArrayBuffer) {
    return new Uint8Array(input);
  }
  return new Uint8Array(input as ArrayLike<number>);
}

export function installAnyDocPolyfills(): void {
  const host = globalThis as any;
  if (typeof host.window === "undefined") host.window = host;
  if (typeof host.self === "undefined") host.self = host;
  if (typeof host.navigator === "undefined") host.navigator = { userAgent: "JXA-AnyDoc" };
  if (typeof host.document === "undefined") host.document = { createElement: () => ({}) };
  if (typeof host.location === "undefined") host.location = { href: "http://localhost/" };
  if (typeof host.performance === "undefined") host.performance = { now: () => Date.now() };

  if (typeof host.TextDecoder === "undefined") {
    host.TextDecoder = class {
      private readonly options: Utf8DecodeOptions;
      constructor(_encoding?: string, options?: Utf8DecodeOptions) {
        this.options = {
          fatal: Boolean(options?.fatal),
          ignoreBOM: Boolean(options?.ignoreBOM)
        };
      }
      decode(input?: ArrayBufferView | ArrayBuffer): string {
        return utf8Decode(toUint8Array(input), this.options);
      }
    };
  }
  if (typeof host.TextEncoder === "undefined") {
    host.TextEncoder = class {
      encode(text?: string): Uint8Array {
        return utf8Encode(text ?? "");
      }
    };
  }
  if (typeof host.crypto === "undefined") {
    // Matches the reference prototype's non-cryptographic shim, only for wasm-bindgen compatibility.
    host.crypto = { getRandomValues: (array: Uint8Array): Uint8Array => {
      for (let i = 0; i < array.length; i++) array[i] = Math.floor(Math.random() * 256);
      return array;
    }};
  }
}
