import "fake-indexeddb/auto";
import { cloneElement, isValidElement } from "react";
import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import ItemPage from "@/app/c/[collection]/[item]/page";
import { ApiError } from "@/server/api/errors";
import { file, HEAD, item } from "./editor-page";

// On a phone the page of an item is long. A tap leads to what it is about.

const seen = vi.hoisted(() => ({ mine: true, getVersion: vi.fn(async (): Promise<object> => ({ size: 1 })) }));
const at = new Date();
const files = [file("SKILL.md", HEAD), file("run.sh", "echo ok\n", true)];
vi.mock("@/components/code-editor", () => ({ CodeEditor: () => null }));
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => new Map() }));
vi.mock("@/components/shell", () => ({ Shell: ({ children }: { children: React.ReactNode }) => <main>{children}</main> }));
vi.mock("@/server/collections", () => ({ getCollection: async () => ({ id: "c", name: "Tools", visibility: "private" }) }));
vi.mock("@/server/items", () => ({
  readItem: async () => ({ item: { ...item, version: 2, mine: seen.mine, manifest: { files: files.map(({ path }) => ({ path })) } }, files }),
  getVersion: seen.getVersion, downloadVersion: async () => null, filesIn: () => files,
  listVersions: async () => ({ data: [2, 1].map((number) => ({ id: `${number}`, number, current: number === 2, fileCount: 2, size: 1, createdAt: at, hasNote: false })), nextCursor: null }),
}));
vi.mock("@/server/lists", () => ({ allCollections: async () => [], placesOf: () => [] }));
vi.mock("@/server/web", () => ({
  one: (query: Record<string, string>, key: string) => query[key],
  versionIn: (query: Record<string, string>, key: string) => (query[key] ? Number(query[key]) : undefined),
  listQuery: () => ({}),
  shown: async (work: Promise<unknown>) => work,
  address: (path: string, query: Record<string, unknown>) => `${path}?${new URLSearchParams(Object.entries(query).filter(([, value]) => value !== undefined).map(([key, value]) => [key, String(value)]))}`,
  visitor: async () => ({ rt: { origin: "http://localhost:3000" }, who: {}, me: { id: "me" } }),
}));

/** The parts of the page wait for the server too, each by itself. */
async function settled(node: React.ReactNode): Promise<React.ReactNode> {
  if (Array.isArray(node)) return Promise.all(node.map(settled));
  if (!isValidElement<{ children?: React.ReactNode }>(node)) return node;
  if (typeof node.type === "function" && node.type.constructor.name === "AsyncFunction") return settled(await (node.type as (props: object) => Promise<React.ReactNode>)(node.props));
  const { children } = node.props;
  return Array.isArray(children) ? cloneElement(node, {}, ...(await Promise.all(children.map(settled)))) : children ? cloneElement(node, {}, await settled(children)) : node;
}
const open = async (query: Record<string, string>) => render(await settled(await ItemPage({ params: Promise.resolve({ collection: "c", item: "i" }), searchParams: Promise.resolve(query) })));

it("'Go to the files' leads to the list of the files, and a file with a finding to its text", async () => {
  await open({});
  const target = document.querySelector(screen.getByRole<HTMLAnchorElement>("link", { name: "Go to the files" }).hash)!;
  expect(target.nextElementSibling!.className).toBe("files");
  const found = document.querySelectorAll<HTMLAnchorElement>(".findings a");
  expect(found.length).toBeGreaterThan(0);
  for (const { hash } of found) expect(document.querySelector(`${hash}.phone`)!.parentElement!.className).toBe("sheet");
});

it("'compare the two' on an old version leads to the changes", async () => {
  await open({ v: "1" });
  expect(screen.getByRole<HTMLAnchorElement>("link", { name: "compare the two" }).hash).toBe("#changes");
});

it("the button 'Compare' leads to the changes", async () => {
  await open({ view: "compare" });
  expect(new URL(screen.getByRole<HTMLButtonElement>("button", { name: "Compare" }).form!.action).hash).toBe("#changes");
  expect(document.querySelector("#changes.phone")).toBeTruthy();
});

it("the address of a version that is gone says so to the owner, with the way to the item, and to nobody else", async () => {
  seen.getVersion.mockRejectedValue(new ApiError("not_found"));
  await open({ v: "1" });
  expect(screen.getByText("There is no version 1").closest(".notice")!.textContent).toContain("It was deleted, or never saved.");
  expect(screen.getByRole<HTMLAnchorElement>("link", { name: "Go to the current version" }).pathname).toBe("/c/c/i");
  seen.mine = false;
  await expect(open({ v: "1" })).rejects.toMatchObject({ code: "not_found" });
});
