// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import archive from "../../spec/archive.json";
import errors from "../../spec/errors.json";
import kinds from "../../spec/kinds.json";
import paths from "../../spec/paths.json";
import { checkKind, LIMITS, Refused, type Limit } from "../../packages/core/src";
import { ApiError, errorResponse, fromRefused, invalid, overLimit } from "@/server/api/errors";
import { file } from "./world";

// The text of a refusal is for a person who reads the answer, such as in a
// terminal with curl. It names what is wrong in words, not by the key of a rule.

const said = async (error: ApiError) => (await errorResponse(error).json()).message as string;
const KEY = /\b(path|skill|not|file)_[a-z_]+\b|\b[a-z]+(Characters|Bytes|Per[A-Z]\w+|Max)\b|undefined|NaN|\[object/;

describe("the message of a refusal", () => {
  it("names the field and the limit", async () => {
    const limit = (field: string, name: Limit) => invalid({ field, reason: "limit", limit: name });
    expect(await said(limit("meta.name", "nameCharacters"))).toBe("meta.name is over the limit of 200 characters.");
    expect(await said(limit("limit", "pageSizeMax"))).toBe("limit is over the limit of 100 rows.");
    expect(await said(limit("expiresInDays", "tokenDaysMax"))).toBe("expiresInDays is over the limit of 365 days.");
  });

  it("names every kind of problem with a field, and the first few of many", async () => {
    expect(await said(invalid({ field: "kind", reason: "missing" }, { field: "color", reason: "unknown" }, { field: "note", reason: "type" }, { field: "a\u202eb", reason: "value" }))).toBe(
      "kind is missing. color is not a field of this request. note has the wrong type. a[U+202E]b has a value that is not valid.",
    );
    expect(await said(invalid({ field: "body", reason: "value" }))).toContain("did not arrive whole");
    expect(await said(invalid(...Array.from({ length: 1200 }, (_, i) => ({ field: `f${i}`, reason: "unknown" as const }))))).toMatch(/^f0 is .* f4 is not a field of this request\. And 1,195 more\.$/);
  });

  it.each([...paths.rules, ...paths.setRules].map((r) => r.id))("says in words what %s means, and in which file", async (rule) => {
    const text = await said(new ApiError("path_refused", { paths: [{ path: "a:b.md", rule }] }));
    expect(text).toMatch(/^a:b\.md: [A-Z].+\.$/);
    expect(text).not.toMatch(KEY);
    expect(text).not.toContain("This path is not allowed");
  });

  it("names the limit of a path and of a name in it", async () => {
    const refused = (rule: string) => said(new ApiError("path_refused", { paths: [{ path: "a.md", rule }] }));
    expect(await refused("path_too_long")).toBe("a.md: The path is longer than 1,024 bytes.");
    expect(await refused("path_segment_too_long")).toBe("a.md: A name in the path is longer than 255 bytes.");
  });

  it.each(Object.keys(kinds.rules))("says in words what %s means", async (rule) => {
    const text = await said(new ApiError("kind_refused", { kind: "skill", rule }));
    expect(text).not.toMatch(KEY);
    expect(text).not.toContain("These files cannot be saved");
  });
  it.each(archive.rules.map((r) => r.id))("says in words what is wrong with a zip: %s", async (rule) => {
    const text = await said(new ApiError("archive_refused", { rule, path: "a.md" }));
    expect(text).toMatch(/^a\.md: [A-Z].+\.$/);
    expect(text).not.toContain("These files cannot be saved");
  });

  it("helps with a colon in the description of a skill", async () => {
    const files = [file("SKILL.md", "---\nname: tidy-notes\ndescription: Use it when: notes are long.\n---\n")];
    let refused: unknown;
    try { checkKind("skill", files); } catch (error) { refused = error; }
    const text = await said(fromRefused(refused as Refused));
    expect(text).toMatch(/SKILL\.md has to start with.*at most 64 characters.*at most 1,024 characters.*colon.*quotes\.$/);
  });

  it("names the limit of files, and the file that broke it", async () => {
    const max = LIMITS.unpackedBytesPerVersion;
    expect(await said(new ApiError("limit_exceeded", { limit: "unpackedBytesPerVersion", max, actual: max + 1, path: "AGENTS.md" }))).toBe("AGENTS.md: The files are larger than 5 MB in total.");
    expect(await said(overLimit("collectionsPerUser", 51))).toContain("50 collections");
  });

  it("counts one item as one", async () => {
    expect(await said(new ApiError("collection_not_empty", { itemCount: 1 }))).toBe("This collection still holds 1 item. Move or delete it first.");
    expect(await said(new ApiError("collection_not_empty", { itemCount: 1200 }))).toBe("This collection still holds 1,200 items. Move or delete them first.");
  });

  it("counts one second as one", async () => {
    expect(await said(new ApiError("rate_limited", { retryAfterSeconds: 1 }))).toBe("Too many requests. Wait 1 second.");
    expect(await said(new ApiError("rate_limited", { retryAfterSeconds: 60 }))).toBe("Too many requests. Wait 60 seconds.");
  });

  it("does not say that a token with a typing error was valid before", async () => {
    const text = await said(new ApiError("invalid_credential"));
    expect(text).toMatch(/mistyped.*expired.*revoked.*Check the token/);
    expect(text).not.toContain("any more");
  });

  it("is the one that the contract shows", async () => {
    const shown = JSON.parse(/^\{ "error": .*$/m.exec(readFileSync("spec/api-v2.md", "utf8"))![0]);
    expect(await errorResponse(new ApiError(shown.error, shown.details)).json()).toEqual(shown);
    expect(Object.keys(errors.errors)).toContain(shown.error);
  });
});
