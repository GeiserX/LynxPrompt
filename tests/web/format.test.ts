// @vitest-environment node
import { describe, expect, it } from "vitest";
import { ago, bytes, count, day, minute } from "@/lib/format";

const NOW = Date.parse("2026-03-10T12:00:00Z");
const [MINUTE, HOUR, DAY] = [60_000, 3_600_000, 86_400_000];

describe("numbers and dates for people", () => {
  it.each([[0, "0 bytes"], [1, "1 byte"], [999, "999 bytes"], [1000, "1 kB"], [1500, "1.5 kB"], [33_400, "33 kB"], [999_499, "999 kB"], [999_500, "1 MB"], [999_499_999, "999 MB"], [999_500_000, "1 GB"], [100e6, "100 MB"], [2.5e9, "2.5 GB"]])("%d bytes are %s", (n, text) => expect(bytes(n)).toBe(text));
  it("counts one and many", () => expect([count(1, "file"), count(1200, "file"), count(2, "copy", "copies")]).toEqual(["1 file", "1,200 files", "2 copies"]));
  it.each([
    [10_000, "just now"], [MINUTE, "1 minute ago"], [59 * MINUTE, "59 minutes ago"], [HOUR, "1 hour ago"], [2 * DAY, "2 days ago"], [60 * DAY, "60 days ago"], [61 * DAY, "on 8 Jan 2026"],
    [-10_000, "in a moment"], [-5 * MINUTE, "in 5 minutes"], [-90 * DAY, "in 90 days"],
    [6_000 - 7 * DAY, "in 7 days"], [6_000 - DAY, "in 1 day"], [6_000 - HOUR, "in 1 hour"], [6_000 - 15 * MINUTE, "in 15 minutes"], [6_000 - 7 * DAY + DAY, "in 6 days"], [7 * DAY - 6_000, "6 days ago"],
  ])("%d ms before now is %s", (ms, text) => expect(ago(new Date(NOW - ms), NOW)).toBe(text));
  it("writes the same day and minute in every time zone", () => {
    expect(day("2026-01-31T23:30:00Z")).toBe("31 Jan 2026");
    expect(minute("2026-01-31T23:30:45Z")).toBe("2026-01-31 23:30 UTC");
  });
});
