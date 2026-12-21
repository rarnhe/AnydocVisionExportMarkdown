/** Host-neutral POSIX path utilities; no Node or Objective-C dependencies. */

export function normalize(input: string): string {
  const absolute = input.startsWith("/");
  const parts: string[] = [];
  for (const segment of input.split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") {
      if (parts.length && parts[parts.length - 1] !== "..") parts.pop();
      else if (!absolute) parts.push("..");
    } else {
      parts.push(segment);
    }
  }
  return (absolute ? "/" : "") + parts.join("/") || (absolute ? "/" : ".");
}

export function join(base: string, name: string): string {
  return normalize(base.replace(/\/+$/, "") + "/" + name);
}

export function dirname(filePath: string): string {
  const value = normalize(filePath);
  const slash = value.lastIndexOf("/");
  return slash < 0 ? "." : slash === 0 ? "/" : value.slice(0, slash);
}

export function basename(filePath: string): string {
  const value = normalize(filePath);
  if (value === "/") return "/";
  const slash = value.lastIndexOf("/");
  return slash < 0 ? value : value.slice(slash + 1);
}

export function relativePath(parent: string, child: string): string {
  const normalizedParent = normalize(parent);
  const normalizedChild = normalize(child);
  const prefix = normalizedParent === "/" ? "/" : normalizedParent + "/";
  if (!normalizedChild.startsWith(prefix)) {
    throw new Error("Path is outside input tree: " + child);
  }
  return normalizedChild.slice(prefix.length);
}
