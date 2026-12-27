import "fake-indexeddb/auto";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DeleteCollection } from "@/components/collection-actions";
import { DeleteItem } from "@/components/item-actions";
import { item } from "./editor-page";

vi.mock("@/components/code-editor", () => ({ CodeEditor: () => null }));
beforeEach(() => { HTMLDialogElement.prototype.showModal = function () { this.open = true; }; });
afterEach(() => { vi.unstubAllGlobals(); });

it("a deletion names what the zip does not have", () => {
  const { unmount } = render(<DeleteItem item={item} versions="its one version" accountId="me" />);
  fireEvent.click(screen.getByRole("button", { name: "Delete" }));
  expect(document.body.textContent).toContain("download the zip first. Copies");
  unmount();
  render(<DeleteItem item={{ ...item, version: 3 }} versions="every version of the item" accountId="me" />);
  fireEvent.click(screen.getByRole("button", { name: "Delete" }));
  expect(document.body.textContent).toContain("download the zip first, or export all versions in the settings.");
});

it("a deletion says before it what comes back, and the next page says that it is done", async () => {
  const assign = vi.fn();
  vi.stubGlobal("location", { assign });
  vi.stubGlobal("fetch", async () => new Response(null, { status: 204 }));
  render(<DeleteItem item={item} versions="its one version" accountId="me" />);
  fireEvent.click(screen.getByRole("button", { name: "Delete" }));
  expect(screen.getByText(/This cannot be undone\. If you may need it again/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Delete the item" }));
  await waitFor(() => expect(assign).toHaveBeenCalledWith("/c/c?deleted=1"));
});

it.each([[1, "Its 1 token or read link stops working."], [2, "Its 2 tokens and read links stop working."]])("the deletion of a collection names what stops: %i", async (links, says) => {
  const at = "2026-01-01T00:00:00.000Z";
  const collection = { id: "c", name: "Tools", description: null, visibility: "private", personal: false, itemCount: 0, createdAt: at, updatedAt: at, mine: true };
  vi.stubGlobal("fetch", async (address: string) => Response.json(address.includes("/tokens") ? { data: Array.from({ length: links }, () => ({ collectionId: "c" })), nextCursor: null } : collection));
  render(<DeleteCollection collection={collection} />);
  fireEvent.click(screen.getByRole("button", { name: "Delete" }));
  await waitFor(() => expect(document.body.textContent).toContain(says));
});
