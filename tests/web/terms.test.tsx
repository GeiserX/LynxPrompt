import "fake-indexeddb/auto";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Publish } from "@/components/collection-actions";
import { MoveItem, Restore } from "@/components/item-actions";
import { NewItems } from "@/components/new-items";
import { Shell } from "@/components/shell";
import type { CollectionDetail, ItemDetail, Review } from "@/lib/types";
import { idle } from "./idle";

// Everybody who makes something public hears first that the terms of the server
// say what others may do with it, on a server that has terms. The editor asks
// with the same part as a move and a restore, and lost-work.e2e.ts looks at it.

const site = vi.hoisted((): { name: string; terms?: string } => ({ name: "Lynx" }));
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => new Map() }));
vi.mock("@/server/web", () => ({ visitor: async () => ({ rt: { site, origin: "http://localhost:3000" }, me: { id: "me", role: "user" } }) }));

const at = "2026-01-01T00:00:00.000Z";
const item: ItemDetail = { id: "i", collectionId: "c", kind: "skill", name: "notes", description: null, version: 2, size: 1, fileCount: 1, createdAt: at, updatedAt: at, manifest: { files: [] } };
const collection: CollectionDetail = { id: "c", name: "Tools", description: null, visibility: "private", personal: false, itemCount: 1, createdAt: at, updatedAt: at, mine: true };
const review: Review = { itemId: "i", version: 2, updatedAt: at, name: "notes", description: null, files: [], findings: [] };
const open = { id: "open", name: "Open", public: true };

const WAYS: [string, React.ReactNode, (string | RegExp)[]][] = [
  ["publish", <Publish key="p" collection={collection} />, ["Publish…"]],
  ["move", <MoveItem key="m" item={item} places={[open]} />, ["Move", "Move to Open"]],
  ["restore", <Restore key="r" item={item} number={1} />, [/^Restore ?version 1$/, /^Restore ?version 1$/]],
  ["add", <NewItems key="n" accountId="me" places={[open]} title="Drop it here" ready={{ kind: "skill", name: "notes", description: "d", files: [{ path: "SKILL.md", data: new TextEncoder().encode("---\nname: notes\ndescription: d\n---\n"), executable: false }] }} />, []],
];

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  vi.stubGlobal("fetch", async (address: string, { method = "GET" } = {}) => {
    if (method === "POST") return Response.json({ error: "review_required", details: { reviews: [review] } }, { status: 409 });
    const path = address.split("?")[0];
    return Response.json(path.endsWith("/review") ? review : path === "/api/v2/collections/c" ? collection : { data: path === "/api/v2/items" ? [item] : [], nextCursor: null });
  });
});
afterEach(async () => { await idle(); vi.unstubAllGlobals(); });

for (const [way, asks, buttons] of WAYS) {
  it.each([["names the terms of a server that has some", "Our own terms"], ["says nothing about terms on a server without them", undefined]])(`${way}: the question %s`, async (_, terms) => {
    site.terms = terms;
    render(await Shell({ title: "Page", children: asks }));
    for (const name of buttons) fireEvent.click((await screen.findAllByRole("button", { name })).at(-1)!);
    const consent = await screen.findByLabelText("I looked at the files, and everyone may read them");
    const link = screen.queryByRole<HTMLAnchorElement>("link", { name: /the terms of this server/ });
    expect(screen.queryAllByText(/^For how others may use it/)).toHaveLength(terms ? 1 : 0);
    expect(link && [link.getAttribute("href"), link.target]).toEqual(terms ? ["/terms", "_blank"] : null);
    // Before the box that they tick, not after it
    if (link) expect(link.compareDocumentPosition(consent) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
}
