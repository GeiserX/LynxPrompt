import "fake-indexeddb/auto";
import { createElement } from "react";
import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import Admin from "@/app/admin/page";
import Settings from "@/app/settings/page";
import { Changes } from "@/components/changes";
import { FileView } from "@/components/file-view";
import { file } from "./editor-page";

// A screen reader lists the headings and the parts of a page. The rest of the layout needs a browser: see layout.e2e.ts.

const at = new Date("2026-01-01");
const ANN = { id: "ann", name: "Ann", email: "ann@example.com", role: "admin", canPublish: true, itemCount: 1, storedBytes: 1, createdAt: at, lastLoginAt: null };
vi.mock("@/components/code-editor", () => ({ CodeEditor: () => null }));
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => new Map() }));
vi.mock("@/components/shell", () => ({ Shell: ({ children }: { children: React.ReactNode }) => createElement("main", null, children) }));
vi.mock("@/server/web", async (real) => ({ ...(await real<object>()), signedIn: async () => ({ rt: { origin: "https://lynx.example", site: {} }, who: {}, me: ANN, storage: { usedBytes: 1, maxBytes: 10 } }) }));
vi.mock("@/server/admin", () => ({ getSettings: async () => ({ storedBytes: 1, maxBytes: 10, signupOpen: false, signupClosedByOperator: false }), listUsers: async () => ({ data: [ANN], nextCursor: null }) }));
vi.mock("@/server/tokens", () => ({ listTokens: async () => [{ id: "t", name: "Laptop", role: "read", scope: "all", collectionId: null, lastFour: "abcd", lastUsedAt: null, createdAt: "2026-01-01T00:00:00.000Z", expiresAt: "2099-01-01T00:00:00.000Z" }] }));
vi.mock("@/server/lists", async (real) => ({ ...(await real<object>()), all: async (page: (paging: object) => unknown) => page({}), allCollections: async () => [] }));

it.each([
  ["a comparison", () => <Changes kind="skill" before={[file("a.txt", "1\n")]} after={[file("a.txt", "2\n"), file("b.txt", "1\n")]} />],
  ["the files of a version", () => <FileView files={[file("a.txt", "1\n")]} open="a.txt" source={false} link={() => "/"} />],
])("the headings of %s come right below the name of the item", (_, part) => {
  render(<><h1>notes</h1>{part()}</>);
  const levels = screen.getAllByRole("heading").map((heading) => Number(heading.tagName[1]));
  expect(levels.length).toBeGreaterThan(1);
  expect(levels.slice(1).every((level) => level === 2), levels.join(" ")).toBe(true);
});

it.each([
  ["the settings", () => Settings(), "Tokens and read links"],
  ["the page of an admin", () => Admin({ searchParams: Promise.resolve({}) }), "Accounts"],
])("each part of %s has a name of its own, and the table keeps its name", async (_, page, table) => {
  render(await page());
  expect(screen.getAllByRole("region", { name: table })).toHaveLength(1);
  expect(screen.getByRole("table").parentElement!.getAttribute("aria-label")).toBe(table);
});
