/** Shared JXA Objective-C bridge helpers; never evaluates ObjC/$ at module load time. */
declare const ObjC: any;
declare const $: any;

export function requireCocoa(...frameworks: string[]): { ObjC: any; $: any } {
  if (typeof ObjC === "undefined" || typeof $ === "undefined") {
    throw new Error("JXA Objective-C bridge unavailable");
  }
  for (const framework of frameworks) {
    ObjC.import(framework);
  }
  return { ObjC, $ };
}

export function ns(value: string): any {
  return $.NSString.stringWithString(String(value));
}

export function unwrap(value: any): any {
  return ObjC.unwrap(value);
}

export function unwrapString(value: any): string {
  return String(ObjC.unwrap(value));
}
