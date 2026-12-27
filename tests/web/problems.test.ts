// @vitest-environment node
import { describe, expect, it } from "vitest";
import archive from "../../spec/archive.json";
import errors from "../../spec/errors.json";
import kinds from "../../spec/kinds.json";
import paths from "../../spec/paths.json";
import { problemsOf } from "@/lib/files";
import { explain, pathText, ruleText } from "@/lib/problems";

const DETAILS: Record<string, any> = {
  collection_not_empty: { itemCount: 2 }, login_closed: { reason: "expired" }, request_too_large: { limit: "requestBytes", max: 6e6 }, invalid_request: { fields: [{ field: "meta.name", reason: "limit", limit: "nameCharacters" }] },
  limit_exceeded: { limit: "itemsPerUser", max: 1000, actual: 1001 }, path_refused: { paths: [{ path: "a?", rule: "path_reserved_character" }] }, archive_refused: { rule: "link", path: "a" }, junk_files: { paths: [".DS_Store"] },
  kind_refused: { kind: "skill", rule: "skill_file_missing" }, wrong_code: { triesLeft: 1 }, rate_limited: { retryAfterSeconds: 3 },
};
const VAGUE = [explain("no such code"), ruleText("no such rule"), pathText("no such rule")];

describe("the text of a refusal", () => {
  // A program sends these two, a page never does
  it.each(Object.keys(errors.errors).filter((code) => !["method_not_allowed", "unsupported_media_type"].includes(code)))("%s says what to do", (code) => {
    const text = explain(code, DETAILS[code]);
    expect(VAGUE).not.toContain(text);
    expect(text).not.toMatch(/undefined|NaN|\[object/);
    expect(text).toMatch(/[.?/]$|DS_Store$/);
  });
  it.each([...Object.keys(kinds.rules), ...archive.rules.map((r) => r.id)])("the rule %s has a text", (rule) => expect(VAGUE).not.toContain(ruleText(rule)));
  it.each([...paths.rules, ...paths.setRules].map((r: any) => r.id))("the rule %s has a text", (rule) => expect(VAGUE).not.toContain(pathText(rule)));
  it.each(["filesPerVersion", "rawZipEntries", "unpackedBytesPerVersion", "storedBytesPerUser", "itemsPerUser", "collectionsPerUser", "tokensPerUser", "entries", "bytes"])("the limit %s has a text of its own", (limit) => {
    const text = explain("limit_exceeded", { limit, max: 2000, actual: 2001 });
    expect(text).not.toMatch(/undefined|NaN|goes over a limit/);
    expect(text).toMatch(/2,?000|2 kB/);
  });
  it("names an unknown limit by its numbers", () => expect(explain("limit_exceeded", { limit: "new", max: 5, actual: 1200 })).toBe("This goes over a limit: 1,200, and at most 5 are allowed."));
  it("shows what is hidden in every name, wherever the server puts one", () => {
    const name = "a\u202eb";
    for (const details of [
      ["invalid_request", { fields: [{ field: name, reason: "value" }] }], ["path_refused", { paths: [{ path: name, rule: "path_reserved_character" }] }], ["archive_refused", { rule: "link", path: name }],
      ["junk_files", { paths: [name] }], ["kind_refused", { kind: "skill", rule: "skill_file_missing", path: name }], ["limit_exceeded", { limit: "x", max: 1, actual: 2, path: name }], ["other_account", { who: name }],
    ] as [string, any][]) expect(explain(...details), details[0]).not.toContain("\u202e");
  });
  it.each([["I \u2764\ufe0f rules.md", "U+FE0F"], ["\u{1f469}\u200d\u{1f4bb}.md", "U+200D"], ["\u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645.md", "U+200C"], ["a\u00a0b\u200b.md", "U+00A0, U+200B"]])("names the character that %j cannot have, and does not ask for the same name again", (path, codes) => {
    const text = `The name holds a character that nobody sees, or an unusual space: ${codes}. Some emoji and some words have one inside. Choose a name without it.`;
    expect(pathText("path_hidden_character", path)).toBe(text);
    expect(explain("path_refused", { paths: [{ path, rule: "path_hidden_character" }] })).toContain(text);
    expect(problemsOf("instructions", [{ path, data: new Uint8Array(), executable: false }]).map((p) => p.text)).toEqual([text]);
  });
  it("goes without a reason that it does not know", () => expect(explain("login_closed", { reason: "new" })).toMatch(/^This login is closed\. +Start again in the terminal\.$/));
  it.each(["approved", "collected"])("sends nobody back to a login that was already %s", (reason) => {
    const text = explain("login_closed", { reason });
    expect(text).toContain("already approved");
    expect(text).not.toContain("Start again");
  });
  it("says what to do when something is gone", () => expect(explain("not_found")).toBe("It no longer exists, or you do not have access to it. Reload the page to see what is there now."));
  it("names every field that does not fit", () =>
    expect(explain("invalid_request", { fields: [{ field: "meta.name", reason: "missing" }, { field: "note", reason: "limit" }, { field: "sort", reason: "invalid" }] })).toBe("The name is missing. The note is too long or too large. The field sort is not valid."));
  it("says where a field stands that is one of many, and every problem of one request", () =>
    expect(explain("invalid_request", { fields: [{ field: "archive", reason: "missing" }, { field: "reviewed.3.version", reason: "value" }, { field: "items.2.name", reason: "limit" }, { field: "meta.color", reason: "unknown" }] })).toBe(
      "The files did not arrive, so nothing was saved. Try again. The field reviewed.3.version is not valid. The name (items.2.name) is too long or too large. The server does not know the field meta.color. Reload the page and try again.",
    ));
  it.each([
    ["name", "value", undefined, "The name is empty, or it holds a tab or another control character. Type it again."],
    ["meta.name", "limit", "nameCharacters", "The name is longer than 200 characters."],
    ["description", "limit", "descriptionCharacters", "The description is longer than 1,024 characters."],
    ["repositoryRoot", "limit", "pathBytes", "The repository is longer than 1,024 bytes."],
    ["expiresInDays", "limit", "tokenDaysMax", "The number of days is more than 365."],
    ["repositoryPath", "value", undefined, "The folder in the repository has a name that only the operating system or git uses, such as .git. Choose another one."],
  ])("says what is wrong with %s: %s", (field, reason, limit, text) => expect(explain("invalid_request", { fields: [{ field, reason, limit }] })).toBe(text));
  it("shows only the start of a path that is too long", () => {
    expect(explain("path_refused", { paths: [{ path: "a".repeat(1201), rule: "path_too_long" }] })).toBe(`${"a".repeat(100)}…: The path is longer than 1,024 bytes.`);
    expect(explain("path_refused", { paths: [{ path: "a".repeat(120) + "?", rule: "path_reserved_character" }] })).toContain("a?: ");
  });
  it("counts one item as one", () => {
    expect(explain("collection_not_empty", { itemCount: 1 })).toBe("The collection still holds 1 item. Move or delete it first.");
    expect(explain("collection_not_empty", { itemCount: 2 })).toBe("The collection still holds 2 items. Move or delete them first.");
  });
  it("asks for another try when a request did not arrive whole", () => expect(explain("invalid_request", { fields: [{ field: "body", reason: "value" }] })).toContain("did not get the whole request"));
  it("tells a request that is too long from files that are too large", () => {
    expect(explain("request_too_large", { limit: "jsonRequestBytes", max: 500_000 })).toBe("This is more than the 500 kB that one request can have. Send less at a time.");
    expect(explain("request_too_large", { limit: "requestBytes", max: 6_000_000 })).toBe("The files are larger than 6 MB in total.");
    // From a proxy in front, without a number
    expect(explain("request_too_large", {})).not.toMatch(/undefined|NaN/);
  });
});
