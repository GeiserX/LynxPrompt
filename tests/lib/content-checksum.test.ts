import { describe, it, expect } from "vitest";
import { contentChecksum } from "@/lib/content-checksum";

describe("blueprint content checksum", () => {
  it("ignores CRLF line endings and the blank space around the text", () => {
    expect(contentChecksum("a\r\nb\r\n")).toBe(contentChecksum("a\nb"));
  });

  it("still tells different content apart", () => {
    expect(contentChecksum("a\nb")).not.toBe(contentChecksum("a\nc"));
    expect(contentChecksum("a\nb")).toMatch(/^[0-9a-f]{16}$/);
  });
});
