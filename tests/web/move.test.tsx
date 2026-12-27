import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LibraryList } from "@/components/library-list";
import type { ItemSummary } from "@/lib/types";

const at = "2026-01-01T00:00:00.000Z";
const item = (id: string): ItemSummary => ({ id, collectionId: "personal", kind: "skill", name: id, description: null, version: 1, size: 1, fileCount: 1, createdAt: at, updatedAt: at });
const assign = vi.fn();
let sent: [string, any][];
let refuse: boolean;
beforeEach(() => {
  [sent, refuse] = [[], false];
  assign.mockClear();
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  vi.stubGlobal("location", { assign });
  vi.stubGlobal("fetch", async (address: string, { body }: { body: string }) => {
    sent.push([address, JSON.parse(body)]);
    if (address.endsWith("/collections")) return Response.json({ id: "made", name: JSON.parse(body).name });
    return refuse ? Response.json({ error: "internal" }, { status: 500 }) : Response.json({ items: [] });
  });
});
afterEach(() => { vi.unstubAllGlobals(); });

it("moves the selected items into a collection that it makes, and makes it once", async () => {
  render(<LibraryList first={{ data: ["one", "two", "three"].map(item), nextCursor: null }} query={{}} now={0} names places={[{ id: "personal", name: "Personal", public: false }]} />);
  fireEvent.click(screen.getByLabelText("Select one"));
  fireEvent.click(screen.getByLabelText("Select three"));
  fireEvent.click(screen.getByRole("button", { name: "Move…" }));
  fireEvent.change(screen.getByLabelText("Name of the collection"), { target: { value: "Operations" } });
  refuse = true;
  fireEvent.click(screen.getByRole("button", { name: "Create it and move" }));
  await screen.findByText(/The server failed/);
  expect(screen.getByText("2 items selected")).toBeTruthy();
  refuse = false;
  fireEvent.click(screen.getByRole("button", { name: "Move to Operations" }));
  await waitFor(() => expect(assign).toHaveBeenCalledWith("/c/made"));
  const move = ["/api/v2/items/move", { items: ["one", "three"].map((itemId) => ({ itemId, baseVersion: 1, baseCollectionId: "personal" })), toCollectionId: "made" }];
  expect(sent).toEqual([["/api/v2/collections", { name: "Operations" }], move, move]);
});

it("offers the collections that there are", () => {
  render(<LibraryList first={{ data: [item("one")], nextCursor: null }} query={{}} now={0} names places={[{ id: "other", name: "Other", public: false }]} />);
  fireEvent.click(screen.getByLabelText("Select one"));
  fireEvent.click(screen.getByRole("button", { name: "Move…" }));
  expect(screen.getByRole("button", { name: "Move to Other" })).toBeTruthy();
});

it("tells two collections with one name apart, and says so before it makes another one", () => {
  const twin = (id: string, second: string) => ({ id, name: "Twins", public: false, items: 0, createdAt: `2026-01-01T00:00:${second}.000Z` });
  render(<LibraryList first={{ data: [item("one")], nextCursor: null }} query={{}} now={0} names places={[{ id: "personal", name: "Personal", public: false }, twin("a", "05"), twin("b", "40")]} />);
  fireEvent.click(screen.getByLabelText("Select one"));
  fireEvent.click(screen.getByRole("button", { name: "Move…" }));
  const to = screen.getByLabelText<HTMLSelectElement>("To");
  expect([...to.options].map((o) => o.text)).toEqual(["1 of 2", "2 of 2"].map((n) => `Twins, 0 items, created 2026-01-01 00:00 UTC (${n}, oldest first)`).concat("A new collection…"));
  fireEvent.change(to, { target: { value: "+" } });
  const says = (name: string) => { fireEvent.change(screen.getByLabelText("Name of the collection"), { target: { value: name } }); return screen.queryAllByText(/^You already have a collection with this name\./).length; };
  expect([says("Twin"), says(" Twins ")]).toEqual([0, 1]);
  expect(screen.getByRole("button", { name: "Create it and move" }).matches(":disabled")).toBe(false);
});
