// @vitest-environment node
import { describe, expect, it } from "vitest";
import { GET as llmsFull } from "@/app/llms-full.txt/route";

describe("llms-full.txt", () => {
  it("describes the v1 API and the marketplace as they are", async () => {
    const text = await (await llmsFull()).text();
    expect(text).not.toMatch(/\bsell\b/i);
    expect(text).not.toMatch(/List public blueprints/);
    expect(text).toContain("GET /api/v1/blueprints - List your own blueprints (token required)");
    // No unauthenticated call to the v1 API, which answers 401
    expect(text).not.toMatch(/curl \S*\/api\/v1\//);
  });
});
