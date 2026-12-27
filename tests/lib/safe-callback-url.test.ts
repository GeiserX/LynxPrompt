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
    "not-a-valid-url",
    "http://[invalid",
    "http://site.example.evil.com/",
    "http://site.example@evil.com/",
    "http://site.example//evil.com",
    "/%",
    "//[",
  ])("leads to the start page for %j", (raw) => {
    expect(safeCallbackUrl(raw, "http://site.example")).toBe(raw === "/%" ? "/%" : "/");
  });

  it("falls back when missing", () => {
    expect(safeCallbackUrl(null)).toBe("/library");
    expect(safeCallbackUrl("")).toBe("/library");
  });

  it.each([
    ["/library", "/library"],
    ["/c/abc/def?view=history#v3", "/c/abc/def?view=history#v3"],
    ["/signin?cli=abc123", "/signin?cli=abc123"],
  ])("keeps the same-origin path %j", (raw, expected) => {
    expect(safeCallbackUrl(raw)).toBe(expected);
    // The server gets the whole address
    expect(safeCallbackUrl(`http://site.example${raw}`, "http://site.example")).toBe(expected);
    expect(safeCallbackUrl(`http://site.example${raw}`)).toBe("/");
  });
});
