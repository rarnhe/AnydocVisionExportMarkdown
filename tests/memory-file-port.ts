import type { EntryKind, FileEntry, FilePort } from "../src/ports/file-port";
import { utf8Decode, utf8Encode } from "../src/shared/polyfills";
import { basename, dirname, normalize } from "../src/shared/posix-path";

export type MemorySeedEntry = string | Uint8Array | { kind: EntryKind };

export interface MemoryFilePort extends FilePort {
  readText(path: string): string;
}

export function createMemoryFilePort(
  initial: Record<string, MemorySeedEntry> = {}
): MemoryFilePort {
  const files = new Map<string, Uint8Array>();
  const dirs = new Set<string>(["/", "."]);
  const specials = new Map<string, EntryKind>();

  const ensureAncestors = (targetPath: string): void => {
    let parent = dirname(targetPath);
    while (parent !== "." && parent !== "/") {
      dirs.add(parent);
      const next = dirname(parent);
      if (next === parent) break;
      parent = next;
    }
    if (targetPath.startsWith("/")) {
      dirs.add("/");
    }
  };

  for (const [rawPath, value] of Object.entries(initial)) {
    const p = normalize(rawPath);
    ensureAncestors(p);
    if (typeof value === "string") {
      files.set(p, utf8Encode(value));
    } else if (value instanceof Uint8Array) {
      files.set(p, new Uint8Array(value));
    } else if (value.kind === "directory") {
      dirs.add(p);
    } else if (value.kind === "file") {
      files.set(p, new Uint8Array(0));
    } else {
      specials.set(p, value.kind);
    }
  }

  function stat(targetPath: string): EntryKind | "missing" {
    const p = normalize(targetPath);
    if (files.has(p)) return "file";
    if (dirs.has(p)) return "directory";
    if (specials.has(p)) return specials.get(p)!;
    return "missing";
  }

  function listEntries(dirPath: string): FileEntry[] {
    const p = normalize(dirPath);
    if (!dirs.has(p)) throw new Error("Directory does not exist: " + dirPath);
    const entries = new Map<string, EntryKind>();

    for (const filePath of files.keys()) {
      if (filePath !== p && dirname(filePath) === p) {
        entries.set(basename(filePath), "file");
      }
    }
    for (const subDir of dirs) {
      if (subDir !== p && subDir !== "/" && subDir !== "." && dirname(subDir) === p) {
        entries.set(basename(subDir), "directory");
      }
    }
    for (const [specialPath, kind] of specials.entries()) {
      if (specialPath !== p && dirname(specialPath) === p) {
        entries.set(basename(specialPath), kind);
      }
    }

    return Array.from(entries.entries()).map(([name, kind]) => ({ name, kind }));
  }

  function readBytes(filePath: string): Uint8Array {
    const p = normalize(filePath);
    const data = files.get(p);
    if (data === undefined) throw new Error("File not found: " + filePath);
    return new Uint8Array(data);
  }

  function writeText(filePath: string, content: string): void {
    const p = normalize(filePath);
    if (stat(p) !== "missing") throw new Error("File already exists: " + filePath);
    const parent = dirname(p);
    if (!dirs.has(parent)) {
      throw new Error("Parent directory does not exist: " + parent);
    }
    files.set(p, utf8Encode(content));
  }

  function ensureDirectory(dirPath: string): void {
    const p = normalize(dirPath);
    if (files.has(p) || specials.has(p)) {
      throw new Error("Path exists as non-directory: " + dirPath);
    }
    dirs.add(p);
    ensureAncestors(p);
  }

  function readText(filePath: string): string {
    return utf8Decode(readBytes(filePath), { fatal: true });
  }

  return {
    stat,
    listEntries,
    readBytes,
    writeText,
    ensureDirectory,
    readText
  };
}
