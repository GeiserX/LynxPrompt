import "fake-indexeddb/auto";
import { render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import CollectionPage from "@/app/c/[collection]/page";

const at = new Date();
const state = vi.hoisted(() => ({ mine: true }));
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => new Map() }));
vi.mock("@/components/shell", () => ({ Shell: ({ children }: { children: React.ReactNode }) => <main>{children}</main> }));
vi.mock("@/server/collections", () => ({ getCollection: async () => ({ id: "c", name: "Tools", description: null, visibility: "private", personal: true, itemCount: 0, createdAt: at, updatedAt: at, mine: state.mine }) }));
vi.mock("@/server/items", () => ({ listItems: async () => ({ data: [], nextCursor: null }) }));
vi.mock("@/server/lists", () => ({ all: async () => [], allCollections: async () => [], placesOf: () => [] }));
vi.mock("@/server/placement", () => ({ withoutPlace: async () => [] }));
vi.mock("@/server/tokens", () => ({ listTokens: async () => [] }));
vi.mock("@/server/web", () => ({
  one: (query: Record<string, string>, key: string) => query[key],
  shown: async (work: Promise<unknown>) => work,
  listQuery: ({ q }: { q?: string }) => ({ q, sort: "updated" }),
  visitor: async () => ({ rt: { origin: "http://localhost:3000", site: {} }, who: {}, me: { id: "me" } }),
}));
const open = async (query: Record<string, string>) => render(await CollectionPage({ params: Promise.resolve({ collection: "c" }), searchParams: Promise.resolve(query) }));
beforeEach(() => { state.mine = true; });

it("says after a deletion that the item was deleted, to its owner", async () => {
  const { unmount } = await open({ deleted: "1" });
  expect(screen.getByText("The item was deleted")).toBeTruthy();
  unmount();
  state.mine = false;
  await open({ deleted: "1" });
  expect(screen.queryByText("The item was deleted")).toBeNull();
});

it("dates the details of the collection, not its items", async () => {
  await open({});
  expect(screen.getByText(/^Details changed/)).toBeTruthy();
});
