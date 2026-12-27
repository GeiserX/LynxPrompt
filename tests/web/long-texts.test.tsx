import "fake-indexeddb/auto";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Filters } from "@/components/filters";
import { EditItem } from "@/components/item-actions";
import { ReadLinks } from "@/components/collection-actions";
import { NewCollection } from "@/components/collection-forms";
import { NewItems } from "@/components/new-items";
import { NameForm, Tokens } from "@/components/settings";
import type { CollectionDetail } from "@/lib/types";
import { item } from "./editor-page";
import { idle } from "./idle";

vi.mock("@/components/code-editor", () => ({ CodeEditor: () => null }));
beforeEach(() => { HTMLDialogElement.prototype.showModal = function () { this.open = true; }; });
afterEach(idle);

it("cuts no name and no description, and says when one is too long", () => {
  render(<EditItem item={item} visibility="private" />);
  fireEvent.click(screen.getByRole("button", { name: "Edit details" }));
  for (const [label, max] of [["Name in the library", 200], [/^Description/, 1024]] as const) {
    const field = screen.getByLabelText<HTMLInputElement>(label);
    expect(field.maxLength).toBe(-1);
    // The server counts characters and leaves out the spaces around them
    fireEvent.change(field, { target: { value: ` ${"\u{1f600}".repeat(max)} ` } });
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.change(field, { target: { value: "x".repeat(max + 1) } });
    expect(screen.getByRole("alert").textContent).toBe(`This is too long. At most ${max} characters fit. Now there are ${max + 1}.`);
    fireEvent.change(field, { target: { value: "x" } });
  }
});

it("cuts no search either", () => {
  render(<Filters />);
  const field = screen.getByRole<HTMLInputElement>("searchbox");
  expect(field.maxLength).toBe(-1);
  fireEvent.change(field, { target: { value: "x".repeat(200) } });
  expect(field.checkValidity()).toBe(true);
  fireEvent.change(field, { target: { value: "x".repeat(201) } });
  expect([field.checkValidity(), field.title]).toEqual([false, "At most 200 characters"]);
});

const at = "2026-01-01T00:00:00.000Z";
const place: CollectionDetail = { id: "c", name: "Tools", description: null, visibility: "private", personal: false, itemCount: 0, createdAt: at, updatedAt: at, mine: true };
const press = async (name: string) => { await waitFor(() => expect(screen.getByRole<HTMLButtonElement>("button", { name }).matches(":disabled")).toBe(false)); fireEvent.click(screen.getByRole("button", { name })); };
it.each([
  ["a new collection", <NewCollection key="n" names={[]} />, () => press("New collection"), [["Name", 200], [/^Description/, 1024]]],
  ["your name", <NameForm key="n" name="Ann" />, async () => {}, [["Your name", 200]]],
  ["a token", <Tokens key="n" origin="https://lynx.example" first={[]} places={[]} now={0} />, () => press("New token"), [["Name", 200]]],
  ["a read link", <ReadLinks key="n" collection={place} first={[]} now={0} />, async () => {}, [["For whom", 200]]],
  ["a new item", <NewItems key="n" accountId="me" places={[{ id: "own", name: "Personal", public: false }]} title="Drop" />, async () => {
    await press("Start with an instructions file");
    fireEvent.change(await screen.findByLabelText("Save in"), { target: { value: "+" } });
  }, [["Name in the library", 200], [/^Description/, 1024], ["Name of the collection", 200]]],
] as [string, React.ReactElement, () => Promise<void>, [string | RegExp, number][]][])("cuts nothing in the form for %s", async (_, form, open, fields) => {
  vi.stubGlobal("fetch", async () => Response.json({ data: [], nextCursor: null }));
  render(form);
  await open();
  for (const [label, max] of fields) {
    const field = await screen.findByLabelText<HTMLInputElement>(label);
    expect(field.maxLength).toBe(-1);
    fireEvent.change(field, { target: { value: "\u{1f600}".repeat(max) } });
    expect(screen.queryByText(/^This is too long/)).toBeNull();
    fireEvent.change(field, { target: { value: "x".repeat(max + 1) } });
    expect(screen.getByText(/^This is too long/).textContent).toContain(`At most ${max} characters fit.`);
    fireEvent.change(field, { target: { value: "x" } });
  }
});

it("takes no spaces for a folder, and sends its name in the form that the server takes", async () => {
  const sent: { repositoryPath?: string }[] = [];
  vi.stubGlobal("fetch", async (_: string, { body }: { body: string }) => { sent.push(JSON.parse(body)); return Response.json({ error: "internal" }, { status: 500 }); });
  render(<EditItem item={{ ...item, kind: "instructions" }} visibility="private" />);
  fireEvent.click(screen.getByRole("button", { name: "Edit details" }));
  fireEvent.change(screen.getByLabelText("Where it goes in a repository"), { target: { value: "folder" } });
  const field = screen.getByLabelText<HTMLInputElement>("Folder in the repository");
  fireEvent.change(field, { target: { value: "   " } });
  expect(field.checkValidity()).toBe(false);
  fireEvent.change(field, { target: { value: " A\u030a docs " } });
  expect(field.checkValidity()).toBe(true);
  await press("Save");
  await waitFor(() => expect(sent.map((s) => s.repositoryPath)).toEqual(["\u00c5 docs"]));
});
