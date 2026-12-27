import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Publish } from "@/components/collection-actions";
import type { CollectionDetail } from "@/lib/types";

// The question before a collection becomes public, when an answer of the server is missing.

const at = "2026-01-01T00:00:00.000Z";
const later = "2026-01-02T00:00:00.000Z";
const collection: CollectionDetail = { id: "c", name: "Tools", description: null, visibility: "private", personal: false, itemCount: 3, createdAt: at, updatedAt: at, mine: true };
const ITEMS = ["one", "two", "three"];
const failed = () => Response.json({ error: "internal" }, { status: 500 });
const assign = vi.fn();
let now: CollectionDetail;
/** What answers instead of the server, by the method and the path. */
let instead: Record<string, () => Response>;

beforeEach(() => {
  [now, instead] = [collection, {}];
  assign.mockClear();
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  vi.stubGlobal("location", { assign });
  vi.stubGlobal("fetch", async (address: string, { method = "GET", body }: { method?: string; body?: string } = {}) => {
    const key = `${method} ${address.replace("/api/v2", "").split("?")[0]}`;
    if (instead[key]) return instead[key]();
    if (key === "GET /collections/c") return Response.json(now);
    if (key === "GET /items") return Response.json({ data: ITEMS.map((id) => ({ id })), nextCursor: null });
    if (key === "POST /collections/c/publish") {
      if (JSON.parse(body!).baseUpdatedAt !== now.updatedAt) return Response.json({ error: "changed_since_read" }, { status: 409 });
      now = { ...now, visibility: "public", updatedAt: later };
      return Response.json(now);
    }
    return Response.json({ itemId: address.split("/")[4], version: 1, updatedAt: at, name: "notes", description: null, files: [], findings: [] });
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const words = () => document.body.textContent!;
function open() {
  render(<Publish collection={collection} />);
  fireEvent.click(button("Publish…"));
}
async function publish() {
  await screen.findByText(/^3 items\. Look at each one/);
  fireEvent.click(screen.getByRole("checkbox"));
  await act(async () => { fireEvent.click(button("Publish for everyone")); });
}

describe("a publish that has worked although its answer got lost", () => {
  it("is told at the next press, which leads to the page of the collection", async () => {
    open();
    const real = fetch;
    let lost = false;
    vi.stubGlobal("fetch", async (address: string, more?: RequestInit) => {
      const answer = await real(address, more);
      if (more?.method !== "POST" || lost) return answer;
      lost = true;
      throw new TypeError("lost");
    });
    await publish();
    await screen.findByText(/^The server's answer got lost/);
    await act(async () => { fireEvent.click(button("Publish for everyone")); });
    await screen.findByText(/^This collection is public already/);
    expect(words()).not.toContain("nothing was published");
    expect(assign).toHaveBeenCalledWith("/c/c?published=1");
  });
  it("is told also when the question opens again", async () => {
    now = { ...collection, visibility: "public", updatedAt: later };
    open();
    await screen.findByText(/^This collection is public already/);
    expect(assign).toHaveBeenCalledWith("/c/c?published=1");
  });
});

describe("a collection that changed after the look", () => {
  it("is shown again, and only a look says that nothing was published", async () => {
    open();
    await screen.findByText(/^3 items\. Look at each one/);
    now = { ...collection, name: "New name", updatedAt: later };
    instead["GET /collections/c"] = failed;
    await publish();
    await screen.findByText("The server failed. Try again in a moment.");
    expect(words()).not.toContain("nothing was published");
    // What was looked at is out of date by now
    expect([button("Publish for everyone").disabled, screen.getByRole<HTMLInputElement>("checkbox").checked]).toEqual([true, false]);
    instead = {};
    await act(async () => { fireEvent.click(button("Try again")); });
    await screen.findByText("New name");
    await screen.findByText(/^3 items\. Look at each one/);
    expect(button("Publish for everyone").disabled).toBe(true);
    expect(assign).not.toHaveBeenCalled();
  });
  it("says that nothing was published once it knows", async () => {
    open();
    await screen.findByText(/^3 items\. Look at each one/);
    now = { ...collection, name: "New name", updatedAt: later };
    await publish();
    await screen.findByText(/so nothing was published/);
    await screen.findByText("New name");
    expect(button("Publish for everyone").disabled).toBe(true);
  });
});

it.each(["GET /collections/c", "GET /items/two/review"])("a look that %s broke off names no number, and starts again", async (what) => {
  instead[what] = failed;
  open();
  await screen.findByText("The server failed. Try again in a moment.");
  expect(words()).not.toMatch(/\d items?\. Look at each one/);
  expect(words()).toContain("Not all files could be read");
  expect(button("Publish for everyone").disabled).toBe(true);
  instead = {};
  fireEvent.click(button("Try again"));
  await publish();
  await waitFor(() => expect(assign).toHaveBeenCalledWith("/c/c?published=1"));
});
