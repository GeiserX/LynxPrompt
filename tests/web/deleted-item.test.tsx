import "fake-indexeddb/auto";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import NewPage from "@/app/new/page";
import { NEW, Session } from "@/lib/drafts";
import { ApiError } from "@/server/api/errors";
import { file, HEAD, item, openEditor } from "./editor-page";

// An item can be deleted while a page about it is open. What a person wrote stays.

const readItem = vi.hoisted(() => vi.fn());
vi.mock("@/components/code-editor", () => ({
  CodeEditor: ({ value, onChange }: { value: string; onChange: (value: string) => void }) => <textarea aria-label="Text" value={value} onChange={(e) => onChange(e.target.value)} />,
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => new Map() }));
vi.mock("@/components/shell", () => ({ Shell: ({ children }: { children: React.ReactNode }) => <main>{children}</main> }));
vi.mock("@/server/items", () => ({ readItem }));
vi.mock("@/server/lists", () => ({ allCollections: async () => [], placesOf: () => [] }));
vi.mock("@/server/web", () => ({
  one: (query: Record<string, string>, key: string) => query[key],
  shown: async (work: Promise<unknown>) => work,
  visitor: async () => ({ rt: {}, who: {}, me: { id: "me" } }),
}));

afterEach(() => { vi.unstubAllGlobals(); sessionStorage.clear(); });
const text = () => screen.getByLabelText<HTMLTextAreaElement>("Text");
/** What waits on the page for new items. */
const kept = async () => (await new Session<{ entries: { typed: object; given?: object; note?: string; open?: boolean; files: { data: Uint8Array }[] }[] }>("me", NEW).read())!.draft.entries;
const type = (value: string) => fireEvent.change(text(), { target: { value } });

it("a draft of an item that is gone does not take away the text, which can become a new item", async () => {
  await new Session("me", item.id).keep({ baseVersion: 1, files: [file("SKILL.md", `${HEAD}other`)], note: "" });
  sessionStorage.clear();
  const { server, place } = await openEditor([file("SKILL.md", HEAD), file("a.md", "a")]);
  type(`${HEAD}mine`);
  const open = screen.getByRole("button", { name: /^Open this draft/ });

  // No answer says nothing about the item
  server.down = true;
  fireEvent.click(open);
  await screen.findByText(/The server did not answer/);
  expect(screen.queryByText("This item no longer exists")).toBeNull();

  Object.assign(server, { down: false, gone: true });
  await waitFor(() => expect(open.matches(":enabled")).toBe(true));
  fireEvent.click(open);
  await screen.findByText("This item no longer exists");
  expect(place.reload).not.toHaveBeenCalled();
  expect(text().value).toBe(`${HEAD}mine`);

  fireEvent.click(screen.getByRole("button", { name: "Make a new item of them" }));
  await waitFor(() => expect(place.assign).toHaveBeenCalledWith("/new"));
  // The page for new items, in the same tab
  const found = await new Session<{ entries: { kind: string; files: { path: string; data: Uint8Array }[] }[] }>("me", NEW).read();
  expect(found!.draft.entries.map((e) => [e.kind, e.files.map((f) => [f.path, new TextDecoder().decode(f.data)])])).toEqual([["skill", [["SKILL.md", `${HEAD}mine`], ["a.md", "a"]]]]);
});

it.each([
  ["follow the files as long as nobody gave the item others", { name: "a.md", description: "old" }, {}],
  ["are the ones that somebody gave the item", { name: "Mine", description: "My words" }, { name: "Mine", description: "My words" }],
  ["have no description when somebody took it away", { name: "a.md", description: null }, { description: "" }],
])("the texts of the new item %s", async (_, texts, typed) => {
  const agent = (description: string) => `---\nname: a\ndescription: ${description}\n---\n`;
  const { server, place } = await openEditor([file("a.md", agent("old"))], undefined, { kind: "agent", ...texts });
  type(agent("new"));
  server.gone = true;
  fireEvent.click(screen.getByRole("button", { name: "Save as version 2" }));
  fireEvent.click(await screen.findByRole("button", { name: "Make a new item of them" }));
  await waitFor(() => expect(place.assign).toHaveBeenCalledWith("/new"));
  const found = await new Session<{ entries: { typed: object }[] }>("me", NEW).read();
  expect(found!.draft.entries.map((e) => e.typed)).toEqual([typed]);
});

it("nothing can be typed while the text goes to the page for new items, and again when the browser does not take it", async () => {
  const { server, place } = await openEditor([file("SKILL.md", HEAD)]);
  type(`${HEAD}mine`);
  server.gone = true;
  fireEvent.click(screen.getByRole("button", { name: "Save as version 2" }));
  const move = await screen.findByRole("button", { name: "Make a new item of them" });
  await waitFor(() => expect(move.matches(":enabled")).toBe(true));
  const broken = vi.spyOn(indexedDB, "open").mockImplementation(() => { throw new Error("no store"); });
  fireEvent.click(move);
  expect(text().matches(":disabled")).toBe(true);
  await screen.findByText(/^This browser cannot keep what you have here/);
  expect(text().matches(":enabled")).toBe(true);
  expect(place.assign).not.toHaveBeenCalled();

  broken.mockRestore();
  type(`${HEAD}more`);
  fireEvent.click(move);
  expect(text().matches(":disabled")).toBe(true);
  expect(screen.getByLabelText<HTMLInputElement>(/^What did you change/).readOnly).toBe(true);
  type(`${HEAD}late`);
  expect(text().value).toBe(`${HEAD}more`);
  await waitFor(() => expect(place.assign).toHaveBeenCalledWith("/new"));
  // The page is on its way, so it stays as it is
  expect(text().matches(":disabled")).toBe(true);
  expect((await kept())[0].files.map((f) => new TextDecoder().decode(f.data))).toEqual([`${HEAD}more`]);
});

it("the note goes with the text", async () => {
  const { server, place } = await openEditor([file("SKILL.md", HEAD)]);
  type(`${HEAD}mine`);
  fireEvent.change(screen.getByLabelText(/^What did you change/), { target: { value: "Two hours of work" } });
  server.gone = true;
  fireEvent.click(screen.getByRole("button", { name: "Save as version 2" }));
  fireEvent.click(await screen.findByRole("button", { name: "Make a new item of them" }));
  await waitFor(() => expect(place.assign).toHaveBeenCalledWith("/new"));
  expect(await kept()).toMatchObject([{ note: "Two hours of work", open: false }]);
});

it("a skill that cannot be saved comes with its text open, and with the name that it had", async () => {
  const broken = "---\nname: notes\n---\n";
  const { server, place } = await openEditor([file("SKILL.md", HEAD), file("a.md", "a")], undefined, { name: "Mine" });
  type(`${HEAD}y`);
  server.gone = true;
  fireEvent.click(screen.getByRole("button", { name: "Save as version 2" }));
  const move = await screen.findByRole("button", { name: "Make a new item of them" });
  await waitFor(() => expect(move.matches(":enabled")).toBe(true));
  type(broken);
  fireEvent.click(move);
  await waitFor(() => expect(place.assign).toHaveBeenCalledWith("/new"));
  expect(await kept()).toMatchObject([{ open: true, typed: {}, given: { name: "Mine" } }]);
});

it("a save into an item that is gone says so and keeps the text", async () => {
  const { server } = await openEditor([file("SKILL.md", HEAD)]);
  type(`${HEAD}mine`);
  server.gone = true;
  fireEvent.click(screen.getByRole("button", { name: "Save as version 2" }));
  await screen.findByText("This item no longer exists");
  expect(text().value).toBe(`${HEAD}mine`);
});

it("the draft of another tab opens when the item is there", async () => {
  await new Session("me", item.id).keep({ baseVersion: 1, files: [file("SKILL.md", `${HEAD}other`)], note: "" });
  sessionStorage.clear();
  const { place } = await openEditor([file("SKILL.md", HEAD)]);
  fireEvent.click(screen.getAllByRole("button", { name: /^Open this draft/ })[0]);
  await waitFor(() => expect(place.reload).toHaveBeenCalled());
});

it("the page that converts an item opens without the item too, because a draft can be on it", async () => {
  vi.stubGlobal("fetch", async () => Response.json({ data: [], nextCursor: null }));
  readItem.mockRejectedValue(new ApiError("not_found"));
  render(await NewPage({ searchParams: Promise.resolve({ convert: "gone" }) }));
  expect(screen.getByRole("heading", { name: "Add to your library" })).toBeTruthy();
  // Only the part of the page that knows what is chosen says this
  expect(screen.getAllByText(/Nothing is sent before you save/)).toHaveLength(1);
  readItem.mockRejectedValue(new ApiError("internal"));
  await expect(NewPage({ searchParams: Promise.resolve({ convert: "gone" }) })).rejects.toThrow();
});
