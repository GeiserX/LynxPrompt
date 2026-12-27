import "fake-indexeddb/auto";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ItemSummary } from "@/lib/types";
import { writeZip } from "../../packages/core/src";

// The page for new items, from the drop to the save, with a server that is made up.

const at = "2026-01-01T00:00:00.000Z";
const PLACES = [{ id: "own", name: "Personal", public: false }, { id: "tobias", name: "for-tobias", public: false }];
const skill = (name: string) => `---\nname: ${name}\ndescription: Made for ${name}.\n---\nText\n`;
type Row = Pick<ItemSummary, "id" | "kind" | "name" | "collectionId">;

let there: Row[];
let sent: { name?: string; kind: string; collectionId: string }[];
const address = { href: "", pathname: "", search: "", assign: vi.fn(), reload: vi.fn() };

beforeEach(async () => {
  await new Promise((done) => { indexedDB.deleteDatabase("lynxprompt-drafts").onsuccess = done; });
  sessionStorage.clear();
  [there, sent] = [[], []];
  address.assign.mockClear();
  vi.stubGlobal("location", address);
  vi.stubGlobal("BroadcastChannel", undefined);
  vi.stubGlobal("fetch", async (url: string, { method = "GET", body }: { method?: string; body?: FormData } = {}) => {
    const { pathname, searchParams } = new URL(url, "https://example.com");
    if (pathname !== "/api/v2/items") return Response.json({ data: [], nextCursor: null });
    if (method === "GET") return Response.json({ data: there.filter((i) => i.collectionId === searchParams.get("collection")).map((i) => ({ version: 3, ...i })), nextCursor: null });
    const meta = JSON.parse(body!.get("meta") as string);
    sent.push(meta);
    return Response.json({ id: `new${sent.length}`, version: 1, fileCount: 1, size: 1, createdAt: at, updatedAt: at, manifest: { files: [] }, name: meta.name ?? `item ${sent.length}`, description: null, ...meta });
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

/** Loads the page as a browser does: with modules of its own. */
async function open(to = "/new", accountId: string | null = "me", props = {}) {
  cleanup();
  const { href, pathname, search } = new URL(to, "https://example.com");
  Object.assign(address, { href, pathname, search });
  vi.resetModules();
  const [{ NewItems }, drafts] = await Promise.all([import("@/components/new-items"), import("@/lib/drafts")]);
  await act(async () => { render(<NewItems accountId={accountId} places={accountId ? PLACES : []} title="Drop it here" {...props} />); });
  return drafts;
}
const picked = (path: string, text: string | Uint8Array<ArrayBuffer>) => {
  const data = typeof text === "string" ? new TextEncoder().encode(text) : text;
  return { name: path.split("/").at(-1)!, webkitRelativePath: path.includes("/") ? path : "", size: data.length, arrayBuffer: async () => data.buffer };
};
/** Chooses a folder, or files, by their paths. */
const choose = (files: Record<string, string | Uint8Array<ArrayBuffer>>) =>
  act(async () => { fireEvent.change(screen.getByTestId("files"), { target: { files: Object.entries(files).map(([path, text]) => picked(path, text)) } }); });
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>("button", { name });
const press = async (name: string | RegExp) => { await waitFor(() => expect(button(name).disabled).toBe(false)); await act(async () => { fireEvent.click(button(name)); }); };
/** The notice with this title. */
const notice = (title: string | RegExp) => within(screen.getByText(title, { selector: ".notice > strong" }).parentElement!);
const KIT = { "kit/skills/a/SKILL.md": skill("a"), "kit/skills/b/SKILL.md": skill("b"), "kit/.DS_Store": "", "kit/agents/reviewer.md": "Review\n" };

describe("the files that a drop does not use", () => {
  const named = () => {
    expect(notice("1 file not used").getByText("kit/agents/reviewer.md")).toBeTruthy();
    expect(notice("1 file or folder left out").getByText("kit/.DS_Store")).toBeTruthy();
  };
  it("are named again after the sign-in, after a reload and after the save", async () => {
    const { afterSignIn, WAITING } = await open("/", null, { home: true });
    await choose(KIT);
    named();
    await press(/^Sign in/);
    await waitFor(() => expect(address.assign).toHaveBeenCalled());
    await open(afterSignIn(WAITING, false));
    await screen.findByText("2 items to save");
    named();
    await screen.findByText("A draft is kept in this browser.");
    await open();
    await screen.findByText("2 items to save");
    named();
    await press("Save 2 items");
    await screen.findByText(/^2 items saved/);
    named();
    await press("Add more");
    expect(screen.queryByText("1 file not used")).toBeNull();
  });
  it("are named again when the person goes back from the sign-in", async () => {
    await open("/new", null);
    await choose(KIT);
    await press(/^Sign in/);
    await waitFor(() => expect(address.assign).toHaveBeenCalled());
    vi.spyOn(performance, "getEntriesByType").mockReturnValue([{ type: "back_forward" }] as never);
    await open("/new", null);
    await screen.findByText("2 items to save");
    named();
  });
});

describe("an item that the collection has already", () => {
  const TITLE = "Personal already has an item called a";
  it("is named before the save, with the way to its new version", async () => {
    there = [{ id: "newer", kind: "skill", name: "a", collectionId: "own" }, { id: "older", kind: "skill", name: "a", collectionId: "own" }, { id: "agent", kind: "agent", name: "b", collectionId: "own" }];
    await open();
    await choose(KIT);
    await screen.findByText(TITLE);
    expect(notice(TITLE).getByRole("link", { name: /^open its editor/ }).getAttribute("href")).toBe("/c/own/newer/edit");
    // Another kind with the same name is no second one
    expect(screen.queryByText("Personal already has an item called b")).toBeNull();
    // It is about the chosen collection
    fireEvent.change(screen.getByLabelText("Save in"), { target: { value: "tobias" } });
    await waitFor(() => expect(screen.queryByText(TITLE)).toBeNull());
    fireEvent.change(screen.getByLabelText("Save in"), { target: { value: "own" } });
    await screen.findByText(TITLE);
    // A second one stays possible
    await press("Save 2 items");
    await screen.findByText(/^2 items saved/);
    expect(sent.map((meta) => meta.collectionId)).toEqual(["own", "own"]);
  });
  it("is found when it was saved a moment ago on the same page", async () => {
    await open();
    await choose(KIT);
    await press("Save 2 items");
    await screen.findByText(/^2 items saved/);
    there = [{ id: "one", kind: "skill", name: "a", collectionId: "own" }];
    await press("Add more");
    await choose({ "SKILL.md": skill("a") });
    await screen.findByText(TITLE);
  });
  it("is waited for before a save, also in another collection and after a save", async () => {
    const real = fetch;
    let answer = () => {};
    vi.stubGlobal("fetch", async (url: string, more?: RequestInit) => { if (url.startsWith("/api/v2/items?")) await new Promise<void>((done) => { answer = done; }); return real(url, more); });
    const waits = async () => {
      await screen.findByText("Checking what the collection already has…");
      expect(button(/^Save/).disabled).toBe(true);
      await act(async () => answer());
      await waitFor(() => expect(button(/^Save/).disabled).toBe(false));
      expect(screen.queryByText("Checking what the collection already has…")).toBeNull();
    };
    await open();
    await choose(KIT);
    await waits();
    fireEvent.change(screen.getByLabelText("Save in"), { target: { value: "tobias" } });
    await waits();
    await press("Save 2 items");
    await screen.findByText(/^2 items saved/);
    await press("Add more");
    await choose(KIT);
    await waits();
  });
  it("cannot be found without an answer, and the page says so", async () => {
    const real = fetch;
    vi.stubGlobal("fetch", async (url: string, more?: RequestInit) => { if (url.startsWith("/api/v2/items?")) throw new TypeError("no network"); return real(url, more); });
    await open();
    await choose({ "SKILL.md": skill("a") });
    await screen.findByText(/^The page could not check/);
    await waitFor(() => expect(button("Save").disabled).toBe(false));
  });
});

describe("a skill that cannot be saved yet", () => {
  const text = () => screen.getByLabelText<HTMLTextAreaElement>("Text of SKILL.md");
  it("is corrected on the page, next to its other files, and stays open to be written", async () => {
    await open();
    await choose({ "standup/SKILL.md": "# Standup\n", "standup/example.txt": "One\n" });
    expect(button("Save").disabled).toBe(true);
    expect(text().value).toBe("# Standup\n");
    fireEvent.change(text(), { target: { value: skill("standup") } });
    expect(screen.queryByText("This cannot be saved yet")).toBeNull();
    expect(text().value).toBe(skill("standup"));
    expect(screen.getByText(/^2 files/)).toBeTruthy();
    await press("Save");
    await waitFor(() => expect(address.assign).toHaveBeenCalledWith("/c/own/new1?saved=1"));
    expect(sent).toEqual([expect.objectContaining({ kind: "skill", collectionId: "own" })]);
  });
  it("shows how a block looks only when there is none, or no end of it", async () => {
    await open();
    await choose({ "standup/SKILL.md": "# Standup\n" });
    const example = () => screen.queryByText("It has to start like this:") !== null;
    expect(example()).toBe(true);
    fireEvent.change(text(), { target: { value: "---\nname: standup\ndescription: d\n" } });
    expect(example()).toBe(true);
    fireEvent.change(text(), { target: { value: "---\nname: standup\ndescription: Use when: it is late.\n---\n" } });
    expect(screen.getByText(/A text with a colon and a space in it needs quotes/)).toBeTruthy();
    expect(example()).toBe(false);
  });
  it("is still open to be corrected after a sign-in", async () => {
    const { afterSignIn, WAITING } = await open("/new", null);
    await choose({ "standup/SKILL.md": "# Standup\n", "standup/example.txt": "One\n", "good/SKILL.md": skill("good") });
    fireEvent.change(text(), { target: { value: skill("standup") } });
    await press(/^Sign in/);
    await waitFor(() => expect(address.assign).toHaveBeenCalled());
    await open(afterSignIn(WAITING, false));
    await screen.findByText("2 items to save");
    expect(text().value).toBe(skill("standup"));
  });
  it("can be made from a text file: the page has the field for its name and its text", async () => {
    await open();
    await choose({ "readme.md": "# Read me\n" });
    fireEvent.change(screen.getByLabelText("Kind"), { target: { value: "skill" } });
    fireEvent.change(screen.getByLabelText("File name"), { target: { value: "SKILL.md" } });
    expect(screen.getByLabelText<HTMLInputElement>("File name").value).toBe("SKILL.md");
    fireEvent.change(text(), { target: { value: skill("read-me") } });
    await waitFor(() => expect(button("Save").disabled).toBe(false));
  });
  it("has no field to write for a file that is not text", async () => {
    await open();
    await choose({ "x/SKILL.md": "a\0b", "x/a.md": "" });
    expect(screen.queryByLabelText("Text of SKILL.md")).toBeNull();
  });
});

describe("the question about a password or key", () => {
  const [id, key] = [`export AWS_ACCESS_KEY_ID=AKIA${"A".repeat(16)}`, `export AWS_SECRET_ACCESS_KEY=${"a1".repeat(20)}`];
  it.each([
    ["both lines of a pair", `#!/bin/sh\nset -e\n\n${id}\n${key}\n`, "scripts/deploy.sh:4, scripts/deploy.sh:5"],
    ["the second line alone", `#!/bin/sh\nset -e\n\n${key}\n`, "scripts/deploy.sh:4"],
  ])("names %s", async (_, script, lines) => {
    await open();
    await choose({ "deploy/SKILL.md": skill("deploy"), "deploy/scripts/deploy.sh": script });
    await press("Save");
    const found = within(screen.getByRole("group", { name: "This may contain a password or key" })).getByText("Text that looks like a password or key").closest("li")!;
    expect(found.textContent).toBe(`Text that looks like a password or key ${lines}`);
    expect(sent).toEqual([]);
  });
});

it("says after a sign-in that nothing is saved yet, and leads to the place for it", async () => {
  const TITLE = "You are signed in, but nothing is saved yet";
  const { afterSignIn, WAITING } = await open("/new", null);
  await choose(KIT);
  await press("Sign in to save");
  await waitFor(() => expect(address.assign).toHaveBeenCalled());
  await open(afterSignIn(WAITING, false));
  await screen.findByText(TITLE);
  Element.prototype.scrollIntoView = vi.fn();
  await waitFor(() => expect(button("Save 2 items").disabled).toBe(false));
  fireEvent.click(notice(TITLE).getByRole("button", { name: "Choose where to save" }));
  expect(document.activeElement).toBe(screen.getByLabelText("Save in"));
  expect(sent).toEqual([]);
  await press("Save 2 items");
  await screen.findByText(/^2 items saved/);
  expect(screen.queryByText(TITLE)).toBeNull();
});

describe("what a drop does not use", () => {
  const names = () => [...document.querySelectorAll("details[open] li")].map((li) => li.textContent);
  it("is named at once when there is no item in it, and how to choose a single file", async () => {
    await open();
    await choose({ "pr-helper/readme.md": "Read\n", "pr-helper/run.sh": "ls\n", "pr-helper/notes (copy).txt": "x\n" });
    expect(screen.getByText(/^No item was found/)).toBeTruthy();
    expect(names()).toEqual(["pr-helper/notes (copy).txt", "pr-helper/readme.md", "pr-helper/run.sh"]);
    expect(notice("3 files not used").getByText("To add a text file, choose the file itself.")).toBeTruthy();
    // An example that is started after it has nothing to do with these
    fireEvent.click(button("Start with an instructions file"));
    expect(screen.queryByText("3 files not used")).toBeNull();
  });
  it("comes with the way to add it after the save", async () => {
    await open();
    await choose(KIT);
    expect(notice("1 file not used").getByText("To add a text file, save first, then choose the file itself.")).toBeTruthy();
    expect(notice("1 file not used").queryByText(/zip/)).toBeNull();
  });
  it("says why a picture that was chosen is in it, and the others can be saved", async () => {
    await open();
    await choose({ "AGENTS.md": "Text\n", "logo.png": "\0" });
    expect(notice("1 file not used").getByText("A file that is not text can only be saved as a part of a skill.")).toBeTruthy();
    expect(notice("1 file not used").queryByText(/where no agent looks|choose the file itself/)).toBeNull();
    await waitFor(() => expect(button("Save").disabled).toBe(false));
  });
  it("stays on the screen after the save of the only item, when a file still has to be added", async () => {
    await open();
    await choose({ "kit/a/SKILL.md": skill("a"), "kit/notes.txt": "x" });
    await press("Save");
    await screen.findByText(/^1 item saved/);
    expect(notice("1 file not used").getByText("kit/notes.txt")).toBeTruthy();
    await act(() => new Promise((done) => { setTimeout(done, 100); }));
    expect(address.assign).not.toHaveBeenCalled();
    // What the system created is nothing to add
    await open();
    await choose({ "kit/a/SKILL.md": skill("a"), "kit/.DS_Store": "" });
    await press("Save");
    await waitFor(() => expect(address.assign).toHaveBeenCalledWith(expect.stringMatching(/^\/c\/own\/new2/)));
  });
  it("says that a zip in a folder was not opened", async () => {
    await open();
    await choose({ "old/a/SKILL.md": skill("a"), "old/backup.zip": "PK" });
    expect(notice("1 file not used").getByText("A zip in a folder is not opened. To add it, save first, then choose the zip itself.")).toBeTruthy();
    expect(notice("1 file not used").queryByText(/text file/)).toBeNull();
  });
  it("says to unzip a file that came in a zip, also after a sign-in", async () => {
    const inside = ["LICENSE", "a/SKILL.md", "docs/old.zip"].map((path) => ({ path, data: new TextEncoder().encode(path.startsWith("a/") ? skill("a") : "x"), executable: false }));
    const says = () => {
      const texts = [...screen.getByText("2 files not used").parentElement!.querySelectorAll("p")].map((p) => p.textContent);
      expect(texts).toEqual(["Not part of a skill, and in a place where no agent looks.", "To add a file that came in a zip, save first, then unzip it and choose the file itself."]);
    };
    const { afterSignIn, WAITING } = await open("/new", null);
    await choose({ "repo.zip": new Uint8Array(writeZip(inside)) });
    says();
    await press("Sign in to save");
    await waitFor(() => expect(address.assign).toHaveBeenCalled());
    await open(afterSignIn(WAITING, false));
    await screen.findByText("One item to save");
    says();
  });
  it("tells an export from other files, and how one item comes back", async () => {
    await open();
    await choose({ "x/account.json": "{}", "x/collections.json": "[]", "x/items/1/item.json": "{}", "x/items/1/versions/1/SKILL.md": skill("a"), "x/items/1/versions/2/SKILL.md": skill("a") });
    expect(notice("3 files not used").getByText(/^This is an export of LynxPrompt\. .* To bring one item back, unzip the export/)).toBeTruthy();
  });
});

it("takes the note and the name that an item had in its editor, and shows the note", async () => {
  const { NEW, Session } = await open();
  const entry = { key: 1, kind: "skill", files: [{ path: "SKILL.md", data: new TextEncoder().encode(skill("a")), executable: false }], typed: {}, given: { name: "Mine", description: "My words" }, note: "Why" };
  await new Session<object>("me", NEW).keep({ entries: [entry], to: null, newPlace: "", lostPlace: null });
  await open();
  const note = await screen.findByLabelText<HTMLInputElement>(/^What did you change/);
  expect(note.value).toBe("Why");
  expect(screen.getByRole("heading", { name: /^Mine/ })).toBeTruthy();
  fireEvent.change(note, { target: { value: "Why not" } });
  await press("Save");
  await waitFor(() => expect(sent).toMatchObject([{ kind: "skill", name: "Mine", description: "My words", note: "Why not" }]));
});

it("a file name stays open for a change until it is the one of a skill", async () => {
  await open();
  await choose({ "SKILL.md": skill("a") });
  expect(screen.queryByLabelText("File name")).toBeNull();
  fireEvent.change(screen.getByLabelText("Kind"), { target: { value: "instructions" } });
  fireEvent.change(screen.getByLabelText("File name"), { target: { value: "AGENTS.md" } });
  fireEvent.change(screen.getByLabelText("Kind"), { target: { value: "skill" } });
  fireEvent.change(screen.getByLabelText("File name"), { target: { value: "SKILL.md" } });
  await waitFor(() => expect(button("Save").disabled).toBe(false));
});

it("tells which folder a skill without a name comes from, also after it was left out", async () => {
  await open();
  await choose({ "old/standup-helper/SKILL.md": "# Standup\n", "old/b/SKILL.md": skill("b") });
  const card = within(screen.getByRole("group", { name: "old/standup-helper" }));
  expect(card.getByText(/from the folder/).textContent).toBe("1 file, 10 bytes, from the folder old/standup-helper");
  // The name of the other one says enough
  expect(screen.getAllByText(/from the folder/)).toHaveLength(1);
  fireEvent.click(card.getByRole("button", { name: /^Leave out/ }));
  expect(screen.getByText(/^Left out:/).textContent).toContain("old/standup-helper");
});
it.each([["", 1], [" \n", 1], ["x", 0]])("says so when the text of a file is %j", async (text, times) => {
  await open();
  await choose({ "AGENTS.md": text });
  expect(screen.queryAllByText("This file has no text")).toHaveLength(times);
  await waitFor(() => expect(button("Save").disabled).toBe(false));
});

describe("the words before a choice", () => {
  const says = () => screen.queryByText("Files are read in your browser first. Nothing is sent before you save.") !== null;
  it("say on the front page too that nothing is sent before a save", async () => {
    await open("/", null, { home: true });
    expect(says()).toBe(true);
    await choose(KIT);
    expect(says()).toBe(false);
    expect(screen.getByText(/^The files wait in this browser for 20 minutes\./)).toBeTruthy();
  });
  it("go away on the page for new items once there is something to save, and stay away after it", async () => {
    await open();
    expect(says()).toBe(true);
    await choose(KIT);
    expect(says()).toBe(false);
    await press("Save 2 items");
    await screen.findByText("2 items saved in Personal");
    expect(says()).toBe(false);
  });
  it("say that a text can be pasted", async () => {
    await open();
    expect(screen.getByRole("heading", { name: "Or write or paste a text" })).toBeTruthy();
  });
  it("name the collection that the page was opened from, and so does the save", async () => {
    await open("/new?collection=tobias", "me", { place: "tobias" });
    expect(screen.getByText(/^What you add is saved in/).textContent).toContain("for-tobias");
    await choose(KIT);
    await press("Save 2 items");
    await screen.findByText("2 items saved in for-tobias");
  });
});

it.each([[" AGENTS.md ", "AGENTS.md"], ["A\u030a x.md", "\u00c5 x.md"]])("tidies the file name %j when the person leaves the field", async (typed, path) => {
  await open();
  await choose({ "a.md": "Text\n" });
  const field = screen.getByLabelText<HTMLInputElement>("File name");
  fireEvent.change(field, { target: { value: typed } });
  // Not before: more can follow
  expect(field.value).toBe(typed);
  fireEvent.blur(field);
  expect(field.value).toBe(path);
  await waitFor(() => expect(button("Save").disabled).toBe(false));
});

it.each([["SKILL.md", "\ufeff", 0], ["AGENTS.md", "\ufeff", 0], ["SKILL.md", "", 1], ["AGENTS.md", "", 1]])("shows the text of a %s that became a skill, but not with a byte order mark: %j", async (path, mark, times) => {
  await open();
  await choose({ [path]: mark + skill("a") });
  for (const value of ["instructions", "skill"]) fireEvent.change(screen.getByLabelText("Kind"), { target: { value } });
  if (path !== "SKILL.md") fireEvent.change(screen.getByLabelText("File name"), { target: { value: "SKILL.md" } });
  expect(screen.queryAllByLabelText(/^Text of/)).toHaveLength(times);
  expect(screen.queryAllByText(/^SKILL\.md starts with a byte order mark/)).toHaveLength(1 - times);
});

describe("two collections with one name", () => {
  const [TWINS, SAID] = [[
    { id: "own", name: "Personal", public: false, items: 1, createdAt: at },
    { id: "one", name: "Twins", public: false, items: 0, createdAt: at }, { id: "two", name: "Twins", public: true, items: 3, createdAt: "2026-02-03T04:05:06.000Z" },
  ], /^You already have a collection with this name\./];
  const labels = () => [...screen.getByLabelText<HTMLSelectElement>("Save in").options].map((o) => o.text);
  it("are told apart in Save in, also after a save", async () => {
    await open("/new", "me", { places: TWINS });
    await choose(KIT);
    expect(labels()).toEqual(["Personal", "Twins, 0 items, created 2026-01-01 00:00 UTC", "Twins (public), 3 items, created 2026-02-03 04:05 UTC", "A new collection\u2026"]);
    fireEvent.change(screen.getByLabelText("Save in"), { target: { value: "one" } });
    await press("Save 2 items");
    await screen.findByText(/^2 items saved/);
    await press("Add more");
    await choose(KIT);
    expect(labels()[1]).toBe("Twins, 2 items, created 2026-01-01 00:00 UTC");
  });
  it("are told apart when they are empty and from the same minute", async () => {
    const twin = (id: string, second: string) => ({ id, name: "Twins", public: false, items: 0, createdAt: `2026-01-01T00:00:${second}.000Z` });
    await open("/new", "me", { places: [twin("young", "40"), twin("old", "05"), { ...twin("other", "05"), name: "Other" }] });
    await choose(KIT);
    const same = "Twins, 0 items, created 2026-01-01 00:00 UTC";
    expect(labels()).toEqual([`${same} (2 of 2, oldest first)`, `${same} (1 of 2, oldest first)`, "Other", "A new collection\u2026"]);
  });
  it("are not made without a word, and can be made", async () => {
    await open("/new", "me", { places: TWINS });
    await choose(KIT);
    fireEvent.change(screen.getByLabelText("Save in"), { target: { value: "+" } });
    fireEvent.change(screen.getByLabelText("Name of the collection"), { target: { value: "Twin" } });
    expect(screen.queryByText(SAID)).toBeNull();
    fireEvent.change(screen.getByLabelText("Name of the collection"), { target: { value: " Twins " } });
    expect(screen.getByText(SAID)).toBeTruthy();
    await waitFor(() => expect(button("Save 2 items").disabled).toBe(false));
  });
  it("are named in the form of the library too", async () => {
    const show = HTMLDialogElement.prototype.showModal;
    HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    try {
      const { NewCollection } = await import("@/components/collection-forms");
      render(<NewCollection names={["Twins"]} />);
      fireEvent.click(button("New collection"));
      fireEvent.change(await screen.findByLabelText("Name"), { target: { value: "Twins" } });
      expect(screen.getByText(SAID)).toBeTruthy();
      await waitFor(() => expect(button("Create collection").matches(":disabled")).toBe(false));
    } finally {
      HTMLDialogElement.prototype.showModal = show;
    }
  });
});

describe("a save that did not work", () => {
  const scroll = vi.fn();
  /** What answers a save instead of the server, by the name in what is sent. */
  let refuse: (text: string) => Response | undefined;
  beforeEach(() => {
    scroll.mockClear();
    HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) { scroll(this); };
    const real = fetch;
    vi.stubGlobal("fetch", async (url: string, more: RequestInit = {}) => (more.method === "POST" && refuse(typeof more.body === "string" ? more.body : String((more.body as FormData).get("meta")))) || real(url, more));
  });
  afterEach(() => { delete (HTMLElement.prototype as Partial<HTMLElement>).scrollIntoView; });
  const says = (error: string, status: number, details?: object) => Response.json({ error, details }, { status });
  /** The text stands after the last item and before the button, and the page has moved to it. */
  const atTheButton = async (text: string | RegExp) => {
    const said = screen.getByText(text);
    const cards = [...document.querySelectorAll("fieldset.panel")];
    expect(cards.at(-1)!.compareDocumentPosition(said) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(cards.at(-1)!.contains(said)).toBe(false);
    expect(said.compareDocumentPosition(button(/^Save/)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The page moves a moment after the text is there
    await waitFor(() => expect(scroll.mock.calls.some(([at]) => at.contains(said))).toBe(true));
  };
  const FAILED = "The server failed. Try again in a moment.";

  it("says so at the button, for one item and for a new collection", async () => {
    refuse = () => says("internal", 500);
    await open();
    await choose({ "SKILL.md": skill("a") });
    await press("Save");
    await screen.findByText(FAILED);
    await atTheButton(FAILED);
    fireEvent.change(screen.getByLabelText("Save in"), { target: { value: "+" } });
    fireEvent.change(screen.getByLabelText("Name of the collection"), { target: { value: "Work" } });
    scroll.mockClear();
    await press("Save");
    // The reason of the first try is gone
    await waitFor(() => { expect(screen.getAllByText(FAILED)).toHaveLength(1); expect(scroll).toHaveBeenCalled(); });
    await atTheButton(FAILED);
  });
  it("says at the button that it waits, and stops there", async () => {
    refuse = () => says("rate_limited", 429, { retryAfterSeconds: 30 });
    await open();
    await choose({ "SKILL.md": skill("a") });
    await press("Save");
    await screen.findByText("The server is busy");
    await atTheButton("The server is busy");
    await act(async () => { fireEvent.click(button("Stop waiting")); });
    await screen.findByText(/^You stopped the wait/);
    await atTheButton(/^You stopped the wait/);
  });
  it("leads from the button to the one of many that was not saved", async () => {
    refuse = (meta) => (sent.length === 1 && meta ? says("limit_exceeded", 409, { limit: "itemsPerUser", max: 1000, actual: 1001 }) : undefined);
    await open();
    await choose({ "kit/a/SKILL.md": skill("a"), "kit/b/SKILL.md": skill("b"), "kit/c/SKILL.md": skill("c") });
    // The first one is saved, and the others are refused
    await press("Save 3 items");
    await screen.findByText("2 items were not saved");
    await atTheButton("2 items were not saved");
    const why = screen.getAllByText(/^You have 1,000 items/);
    expect(why).toHaveLength(2);
    fireEvent.click(notice("2 items were not saved").getByRole("button", { name: "c" }));
    expect(document.activeElement!.contains(why[1])).toBe(true);
  });
  it("asks for another collection when the chosen one is gone", async () => {
    refuse = () => says("not_found", 404);
    await open();
    await choose({ "kit/a/SKILL.md": skill("a"), "kit/b/SKILL.md": skill("b") });
    fireEvent.change(screen.getByLabelText("Save in"), { target: { value: "tobias" } });
    await press("Save 2 items");
    await screen.findByText(/^This collection no longer exists/);
    await atTheButton(/^This collection no longer exists/);
    const list = screen.getByLabelText<HTMLSelectElement>("Save in");
    expect([list.value, [...list.options].map((o) => o.text)]).toEqual(["", ["Choose a collection", "Personal", "A new collection…"]]);
    refuse = () => undefined;
    fireEvent.change(list, { target: { value: "own" } });
    // It is not about the collection that was chosen now
    expect(screen.queryByText(/^This collection no longer exists/)).toBeNull();
    await press("Save 2 items");
    await screen.findByText(/^2 items saved/);
  });
  it("asks for it again after a reload, and a draft that nobody chose for does not", async () => {
    refuse = () => says("not_found", 404);
    const { NEW, Session } = await open();
    await choose({ "SKILL.md": skill("a") });
    fireEvent.change(screen.getByLabelText("Save in"), { target: { value: "tobias" } });
    await press("Save");
    await screen.findByText(/^This collection no longer exists/);
    await waitFor(async () => expect((await new Session<{ to: string }>("me", NEW).read())?.draft.to).toBe(""), { timeout: 3000 });
    await open();
    await screen.findByText("One item to save");
    expect([screen.getByLabelText<HTMLSelectElement>("Save in").value, button("Save").disabled]).toEqual(["", true]);
    // An editor leaves its text here without a place
    await new Session<object>("me", NEW).keep({ entries: [{ key: 1, kind: "skill", files: [{ path: "SKILL.md", data: new TextEncoder().encode(skill("a")), executable: false }], typed: {} }], to: null, newPlace: "", lostPlace: null });
    await open();
    await screen.findByText("One item to save");
    expect(screen.getByLabelText<HTMLSelectElement>("Save in").value).toBe("own");
  });
  it("counts what it saved when it looks for the same name", async () => {
    refuse = (meta) => (sent.length === 1 && meta ? says("limit_exceeded", 409, { limit: "itemsPerUser", max: 1000, actual: 1001 }) : undefined);
    await open();
    await choose({ "a.md": "Text\n", "b.md": "Text\n" });
    await press("Save 2 items");
    await screen.findByText(/^1 item saved/);
    fireEvent.change(screen.getByLabelText("Name in the library"), { target: { value: "a.md" } });
    expect(screen.getByText("Personal already has an item called a.md")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Save in"), { target: { value: "tobias" } });
    expect(screen.queryByText(/already has an item called/)).toBeNull();
  });
  it("does not go back to a collection that is gone when the person starts over", async () => {
    const { showModal, close } = HTMLDialogElement.prototype;
    HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    HTMLDialogElement.prototype.close = function () { this.open = false; };
    try {
      refuse = () => says("not_found", 404);
      await open("/new?collection=tobias", "me", { place: "tobias" });
      await choose({ "SKILL.md": skill("a") });
      await press("Save");
      await screen.findByText(/^This collection no longer exists/);
      await press("Start over");
      await press("Discard them");
      await waitFor(() => expect(screen.queryByText("One item to save")).toBeNull());
      expect(screen.queryByText(/^This collection no longer exists/)).toBeNull();
      refuse = () => undefined;
      await choose({ "SKILL.md": skill("b") });
      expect(screen.getByLabelText<HTMLSelectElement>("Save in").selectedOptions[0].text).toBe("Personal");
      await press("Save");
      await waitFor(() => expect(sent.map((meta) => meta.collectionId)).toEqual(["own"]));
    } finally {
      Object.assign(HTMLDialogElement.prototype, { showModal, close });
    }
  });
});
