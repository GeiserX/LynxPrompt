import { describe, it, expect } from "vitest";
import { safeCallbackUrl } from "@/lib/safe-callback-url";

describe("safeCallbackUrl", () => {
  it.each([
    "/\\evil.com",
    "/\\/evil.com",
    "//evil.com",
    "/\t/evil.com",
    "/.//evil.com",
    "/..//evil.com",
    "/a/..//evil.com",
    "/%2e//evil.com",
    "/./\\evil.com",
    "https://evil.com",
    "javascript:alert(1)",
    "evil.com",
    "",
  ])("rejects %j", (raw) => {
    expect(safeCallbackUrl(raw)).toBe("/library");
  });

  it("falls back when missing", () => {
    expect(safeCallbackUrl(null)).toBe("/library");
    expect(safeCallbackUrl(undefined, "/home")).toBe("/home");
  });

  it.each([
    ["/library", "/library"],
    ["/c/abc/def?view=history#v3", "/c/abc/def?view=history#v3"],
    ["/signin?cli=abc123", "/signin?cli=abc123"],
  ])("keeps the same-origin path %j", (raw, expected) => {
    expect(safeCallbackUrl(raw)).toBe(expected);
  });
});
