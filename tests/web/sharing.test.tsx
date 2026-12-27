import "fake-indexeddb/auto";
import { readFileSync } from "node:fs";
import { cloneElement, isValidElement } from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { consentFor } from "../../packages/client/src/tracking";
import { MayPublish } from "@/components/admin";
import { Publish, ReadLinks } from "@/components/collection-actions";
import { Move } from "@/components/move";
import { NewItems } from "@/components/new-items";
import { Findings } from "@/components/review";
import { Shared } from "@/components/shared";
import { ApproveLogin } from "@/components/sign-in";
import { Shell } from "@/components/shell";
import Admin from "@/app/admin/page";
import CollectionPage from "@/app/c/[collection]/page";
import ItemPage from "@/app/c/[collection]/[item]/page";
import SignIn from "@/app/signin/page";
import type { CollectionDetail, ItemDetail, Review, Token } from "@/lib/types";
import { idle } from "./idle";

// What the website says to the people who share, publish, read and let others in.

const at = "2026-01-01T00:00:00.000Z";
const now = Date.parse("2026-01-01T12:00:00Z");
const ORIGIN = "https://prompts.example.com";
const collection: CollectionDetail = { id: "c", name: "Tools", description: null, visibility: "private", personal: false, itemCount: 1, createdAt: at, updatedAt: at, mine: true };
const itemOf = (id: string, kind: ItemDetail["kind"], path: string): ItemDetail => ({ id, collectionId: "c", kind, name: `The ${id}`, description: null, version: 1, size: 1, fileCount: 1, createdAt: at, updatedAt: at, manifest: { files: [{ path, size: 1, sha256: "", executable: false }] } });
const linkOf = (more: Partial<Token> = {}): Token => ({ id: "t", name: "Tobias", role: "read_link", scope: "collection", collectionId: "c", lastFour: "8378", createdAt: at, expiresAt: "2026-01-08T00:00:00Z", lastUsedAt: null, revokedAt: null, ...more });

/** What the server of a page answers. Each test changes what it needs. */
const server = vi.hoisted(() => ({ me: {} as Record<string, unknown> | null, site: {} as Record<string, unknown>, signupOpen: true, login: () => null as unknown, collection: {}, item: {}, users: [] as object[], places: [] as object[] }));
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => new Map() }));
vi.mock("@/server/web", () => {
  const visitor = async () => ({ rt: { site: server.site, origin: "https://prompts.example.com", signIn: { mail: {} } }, who: {}, me: server.me });
  return { visitor, signedIn: visitor, shown: (work: unknown) => work, one: (query: Record<string, string>, key: string) => query[key], listQuery: () => ({}), versionIn: () => undefined, address: (path: string) => path };
});
vi.mock("@/server/admin", () => ({
  signupIsOpen: async () => server.signupOpen, getSettings: async () => ({ storedBytes: 1, maxBytes: 100, signupOpen: server.signupOpen, signupClosedByOperator: false }), listUsers: async () => ({ data: server.users, nextCursor: null }),
}));
vi.mock("@/server/collections", () => ({ getCollection: async () => server.collection }));
vi.mock("@/server/items", () => ({ listItems: async () => ({ data: [], nextCursor: null }), readItem: async () => server.item }));
vi.mock("@/server/lists", () => ({ all: async () => [], allCollections: async () => [], placesOf: () => server.places }));
vi.mock("@/server/placement", () => ({ withoutPlace: async () => [] }));
vi.mock("@/server/tokens", () => ({ listTokens: async () => [] }));
vi.mock("@/server/cli-logins", () => ({ getCliLogin: async () => server.login() }));

/** What the API answers to the browser, by the path and the method. */
let answers: Record<string, unknown>;
let asked: string[];
beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; this.dispatchEvent(new Event("close")); };
  Object.assign(server, { me: { id: "me", role: "user", canPublish: false }, site: { name: "Lynx" }, signupOpen: true, collection, users: [], places: [] });
  answers = {};
  asked = [];
  vi.stubGlobal("fetch", async (address: string, { method = "GET" } = {}) => {
    const key = `${method} ${address.replace("/api/v2", "").split("?")[0]}`;
    asked.push(key);
    if (!(key in answers)) return Response.json({ error: "not_found" }, { status: 404 });
    return answers[key] === null ? new Response(null, { status: 204 }) : Response.json(answers[key]);
  });
});
afterEach(async () => { await idle(); cleanup(); vi.unstubAllGlobals(); window.history.replaceState(null, "", "/"); });

const textIn = () => document.body.textContent!;
/** A page is one Shell, which waits for the server too. */
const show = async (page: Promise<React.ReactElement>) => render(await Shell((await page).props as Parameters<typeof Shell>[0]));
const collectionPage = (query: Record<string, string> = {}) => show(CollectionPage({ params: Promise.resolve({ collection: "c" }), searchParams: Promise.resolve(query) }));
/** The parts of the page of an item wait for the server too, each by itself. */
async function settled(node: React.ReactNode): Promise<React.ReactNode> {
  if (Array.isArray(node)) return Promise.all(node.map(settled));
  if (!isValidElement<{ children?: React.ReactNode }>(node)) return node;
  if (typeof node.type === "function" && node.type.constructor.name === "AsyncFunction") return settled(await (node.type as (props: object) => Promise<React.ReactNode>)(node.props));
  const { children } = node.props;
  return Array.isArray(children) ? cloneElement(node, {}, ...(await Promise.all(children.map(settled)))) : children ? cloneElement(node, {}, await settled(children)) : node;
}
/** Opens a read link that ends in seven days, less the moment that opening it took. */
function openLink(items: ItemDetail[]) {
  answers = {
    "GET /me": { readLink: { collectionId: "c", expiresAt: new Date(Date.now() + 7 * 86_400_000 - 6_000).toISOString() } },
    "GET /collections/c": collection, "GET /items": { data: items, nextCursor: null },
    ...Object.fromEntries(items.map((item) => [`GET /items/${item.id}`, item])),
  };
  window.history.replaceState(null, "", `/share#lpr_${"a".repeat(64)}`);
  render(<Shared origin={ORIGIN} />);
  return screen.findByRole("heading", { name: "Tools" });
}

it("a visitor of a read link sees how long it works, and until which day", async () => {
  await openLink([]);
  expect(textIn()).toContain(`Shared with you, ends in 7 days, on ${new Date(Date.now() + 7 * 86_400_000 - 6_000).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })}`);
});

it("a read link names the item at which its command stops, and says nothing when there is none", async () => {
  await openLink([itemOf("skill", "skill", "SKILL.md"), itemOf("rules", "instructions", "AGENTS.md"), itemOf("notes", "instructions", "notes.md")]);
  await waitFor(() => expect(textIn()).toContain("It stops at The notes, because no agent looks for a file named notes.md."));
  cleanup();
  asked = [];
  await openLink([itemOf("skill", "skill", "SKILL.md"), itemOf("rules", "instructions", "AGENTS.md")]);
  await waitFor(() => expect(asked).toContain("GET /items/rules"));
  await new Promise((done) => setTimeout(done, 50));
  expect(textIn()).not.toContain("It stops at");
});

it("a read link asks for few items by themselves, and says what to do when it does not know all names", async () => {
  const says = "If it stops at a file that no agent looks for, open that item to download it.";
  const many = (length: number) => Array.from({ length }, (_, i) => itemOf(`rules${i}`, "instructions", "AGENTS.md"));
  const looks = () => asked.filter((key) => key.startsWith("GET /items/"));
  await openLink(many(11));
  await waitFor(() => expect(textIn()).toContain(says));
  expect(looks()).toEqual([]);
  // Skills and MCP servers have a place whatever the name is, so nobody asks for them
  cleanup();
  await openLink([...many(10), itemOf("skill", "skill", "SKILL.md"), itemOf("servers", "mcp", "servers.json")]);
  await waitFor(() => expect(looks()).toHaveLength(10));
  await new Promise((done) => setTimeout(done, 50));
  expect(looks()).toHaveLength(10);
  expect(textIn()).not.toContain("stops at");
  // An answer that does not come
  cleanup();
  const opened = openLink(many(1));
  delete answers["GET /items/rules0"];
  await opened;
  await waitFor(() => expect(textIn()).toContain(says));
});

it("a revoked read link and a saved switch say that it is done", async () => {
  answers = { "DELETE /tokens/t": null, "PATCH /admin/users/u": { canPublish: true } };
  render(<ReadLinks collection={collection} first={[linkOf()]} now={now} />);
  fireEvent.click(screen.getByRole("button", { name: /^Revoke/ }));
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Revoke" }));
  const says = (text: string) => waitFor(() => expect(screen.getAllByRole("status").map((status) => status.textContent)).toContain(text));
  await says("The link for Tobias no longer works.");
  cleanup();
  render(<MayPublish id="u" on={false} whom="Robin" />);
  expect(screen.getByRole("status").textContent).toBe("");
  fireEvent.click(screen.getByRole("checkbox"));
  await says("Saved.");
  // A change that did not work takes the word back
  answers = {};
  fireEvent.click(screen.getByRole("checkbox"));
  await screen.findByRole("alert");
  expect(screen.getByRole("status").textContent).toBe("");
});

it("a read link shows the end of its address and when somebody used it", () => {
  render(<ReadLinks collection={collection} first={[linkOf({ lastUsedAt: "2026-01-01T10:00:00Z" }), linkOf({ id: "s", name: "Second", lastFour: "1111" })]} now={now} />);
  expect(screen.getAllByRole("listitem").map((row) => row.firstChild!.textContent)).toEqual(["Tobias …8378 until 8 Jan 2026, last used 2 hours ago", "Second …1111 until 8 Jan 2026, not used yet"]);
});

it("a move that changes nothing for other people says nothing about them", () => {
  render(<Move items={[itemOf("notes", "skill", "SKILL.md")]} places={[{ id: "other", name: "Other", public: false }]} close={() => {}} />);
  expect(textIn()).not.toMatch(/tokens|read link|can read/i);
});

it("a move names the collection that a read link opens, and who can read what goes there", () => {
  render(<Move items={[itemOf("notes", "skill", "SKILL.md")]} places={[{ id: "other", name: "Other", public: false }, { id: "team", name: "Team", public: false, shared: true }]} close={() => {}} />);
  expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual(["Other", "Team (has a read link)", "A new collection…"]);
  fireEvent.change(screen.getByLabelText("To"), { target: { value: "team" } });
  expect(textIn()).toContain("After the move, everyone with a read link to the new collection can read it.");
});

it.each([
  [{ public: true }, {}, "Everyone can read it now. After the move, only you can."],
  [{ shared: true }, {}, "Everyone with a read link can read it now. After the move, only you can."],
  [{ public: true, shared: true }, { shared: true }, "Everyone can read it now. After the move, only you and people with a read link to the new collection can."],
  [{ public: true }, { public: true }, null],
  // Marked public by an account that cannot publish now: others do not see it
  [{ public: true, hidden: true }, {}, null],
  [{ public: true, hidden: true, shared: true }, {}, "Everyone with a read link can read it now. After the move, only you can."],
  [{}, {}, null],
])("a move from %j to %j says who can no longer read the item", (from, to, says) => {
  render(<Move items={[itemOf("notes", "skill", "SKILL.md")]} places={[{ id: "c", name: "Tools", public: false, ...from }, { id: "other", name: "Other", public: false, ...to }]} close={() => {}} />);
  if (says) expect(textIn()).toContain(says);
  else expect(textIn()).not.toContain("After the move");
});

it("the question before a deletion says that others can read the item now", async () => {
  const asks = (says: string) => { fireEvent.click(screen.getByRole("button", { name: "Delete" })); expect(screen.getByRole("dialog").textContent).toContain(says); };
  server.places = [{ id: "c", name: "Tools", public: false, shared: true }];
  await itemPage("skill", "SKILL.md", SKILL, true);
  asks("its one version, also for everyone with a read link. This cannot be undone.");
  await itemPage("skill", "SKILL.md", SKILL, true, true, true);
  expect(screen.getByText("Public", { selector: ".facts li" })).toBeTruthy();
  asks("its one version, also for everyone. This cannot be undone.");
  // Marked public by an account that cannot publish now: only the read link still works
  const marked = "Marked public, but only you and people with a read link can see it while your account cannot publish";
  await itemPage("skill", "SKILL.md", SKILL, true, true);
  expect(screen.getByText(marked)).toBeTruthy();
  asks("its one version, also for everyone with a read link. This cannot be undone.");
  server.places = [];
  await itemPage("skill", "SKILL.md", SKILL, true, true);
  expect(screen.getByText(marked)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Delete" }));
  expect(screen.getByRole("dialog").textContent).not.toContain("also for");
  server.places = [];
  await itemPage("skill", "SKILL.md", SKILL, true);
  fireEvent.click(screen.getByRole("button", { name: "Delete" }));
  expect(screen.getByRole("dialog").textContent).not.toContain("also for");
});

it.each([["help@example.com", "Write to help@example.com, name the email address of your account"], [undefined, "Ask an admin of this server, and name the email address of your account."]])("the way to publishing says what the admin needs, with the contact %s", async (contact, says) => {
  server.site.contact = contact;
  await collectionPage();
  expect(textIn()).toContain(says);
});

it("the manual opens at the page about the website", async () => {
  render(await Shell({ title: "Page", children: null }));
  expect(screen.getByRole("link", { name: "Manual" }).getAttribute("href")).toBe("https://geiserx.github.io/LynxPrompt/usage/");
  expect(readFileSync("docs/usage.md", "utf8")).toContain("## The website");
});

it("the admin page says how to let in one person, and what the box for publishing does", async () => {
  await show(Admin({ searchParams: Promise.resolve({}) }));
  expect(textIn()).toContain("To let in one person, clear it after their first sign-in.");
  expect(textIn()).toContain("An admin needs the tick for publishing too.");
  expect(textIn()).toContain("Admins cannot see the names or contents of private items.");
  expect(textIn()).toContain("what the account has published is no longer public");
});

it("an account without a name stands on the first line of its row", async () => {
  const user = { itemCount: 0, storedBytes: 0, createdAt: at, lastLoginAt: null, canPublish: false };
  server.users = [{ ...user, id: "1", name: null, role: "user", email: "a@example.com" }, { ...user, id: "2", name: "Robin", role: "user", email: "b@example.com" }, { ...user, id: "3", name: null, role: "admin", email: "c@example.com" }];
  await show(Admin({ searchParams: Promise.resolve({}) }));
  expect(screen.getAllByRole("row").slice(1).map((row) => row.querySelectorAll("br").length)).toEqual([0, 1, 1]);
});

/** Opens the question before a collection becomes public, with these findings in its first item, and more items with theirs. */
async function askToPublish(...each: Review["findings"][]) {
  const ids = each.map((_, n) => (n ? `i${n}` : "i"));
  const reviews = each.map((findings, n): [string, Review] => [`GET /items/${ids[n]}/review`, { itemId: ids[n], version: 1, updatedAt: at, name: "notes", description: null, files: [], findings }]);
  answers = { "GET /collections/c": { ...collection, itemCount: ids.length }, "GET /items": { data: ids.map((id) => itemOf(id, "skill", "SKILL.md")), nextCursor: null }, ...Object.fromEntries(reviews) };
  render(<Publish collection={collection} />);
  fireEvent.click(screen.getByRole("button", { name: "Publish…" }));
  await screen.findByText(/^\d items?\. Look at each one/);
}

it("the question before publishing says that nobody sees the name and the address of the account", async () => {
  await askToPublish([]);
  expect(textIn()).toContain("Your name and email address, old versions, notes and repository folders stay private.");
});

it("the question before publishing says that no password was found, unless one was", async () => {
  const says = /^No text that looks like a password or key was found/;
  const script = { path: "run.sh", line: null, fact: "script" };
  await askToPublish([script]);
  expect(screen.queryAllByText(says)).toHaveLength(1);
  for (const findings of [[], [script, { path: "a.md", line: 1, fact: "secret_like_text" }], [script, { path: ".env", line: null, fact: "secret_file_name" }]]) {
    cleanup();
    await askToPublish(findings);
    expect(screen.queryAllByText(says)).toHaveLength(0);
  }
  // Once for all items, and not when only another one has something
  cleanup();
  await askToPublish([script], [script], []);
  expect(screen.queryAllByText(says)).toHaveLength(1);
  cleanup();
  await askToPublish([script], [{ path: "a.md", line: 1, fact: "secret_like_text" }]);
  expect(screen.queryAllByText(says)).toHaveLength(0);
});

it("saving new items for everyone says that no password was found, unless one was", async () => {
  const says = "No text that looks like a password or key was found in the files.";
  const file = (path: string, text: string) => ({ path, data: new TextEncoder().encode(text), executable: false });
  const skill = [file("SKILL.md", "---\nname: notes\ndescription: d\n---\n"), file("run.sh", "ls\n")];
  const add = async (open: boolean, ready: React.ComponentProps<typeof NewItems>["ready"], found: string) => {
    cleanup();
    render(<NewItems accountId="me" places={[{ id: "c", name: "Tools", public: open }]} title="Drop it here" ready={ready} />);
    if (!open) fireEvent.click(await screen.findByText("Look at the files"));
    await screen.findAllByText(found);
    return screen.queryAllByText(says).length;
  };
  const ready = { kind: "skill" as const, name: "notes", description: "d", files: skill };
  expect(await add(true, ready, "Scripts")).toBe(1);
  expect(await add(true, { ...ready, files: [...skill, file(".env", "A=1\n")] }, "Files with names often used for passwords or keys")).toBe(0);
  // In a private collection nobody else reads them
  expect(await add(false, ready, "Scripts")).toBe(0);
  // One file stands there with its text
  expect(await add(true, { ...ready, files: [file("SKILL.md", "---\nname: notes\ndescription: d\n---\na\u200bb\n")] }, "Characters that are not visible")).toBe(1);
});

it("a finding says what it means, and leads to its file", async () => {
  const findings = [{ path: "SKILL.md", line: 11, fact: "hidden_character" }, { path: "scripts/a b.sh", line: null, fact: "script" }];
  render(<Findings findings={findings} />);
  expect(textIn()).toContain("They often come along with copied text");
  expect(textIn()).toContain("This site cannot tell what a script does.");
  expect(screen.queryByRole("link")).toBeNull();
  cleanup();
  await askToPublish(findings);
  // The person does not run it here
  expect(textIn()).not.toContain("This site cannot tell what a script does.");
  const link = screen.getByRole<HTMLAnchorElement>("link", { name: /a b\.sh/ });
  expect([link.getAttribute("href"), link.target]).toEqual(["/c/c/i?file=scripts%2Fa+b.sh#open-file", "_blank"]);
});

it("only the owner of an item reads that the editor shows a hidden character", async () => {
  const editor = "The editor shows them, and you can delete them there.";
  const files = [{ path: "SKILL.md", data: new TextEncoder().encode("---\nname: notes\ndescription: d\n---\na\u200bb\n"), executable: false }];
  for (const mine of [true, false]) {
    cleanup();
    Object.assign(server, { me: mine ? { id: "me" } : null, collection: { ...collection, visibility: "public", mine }, item: { item: { ...itemOf("i", "skill", "SKILL.md"), mine }, files } });
    render(await settled(await ItemPage({ params: Promise.resolve({ collection: "c", item: "i" }), searchParams: Promise.resolve({}) })));
    expect(textIn()).toContain("Characters that are not visible");
    expect(textIn().includes(editor)).toBe(mine);
  }
  cleanup();
  await askToPublish([{ path: "SKILL.md", line: 5, fact: "hidden_character" }]);
  // The name of the file leads to the page of the item, which says it
  expect(textIn()).toContain("They often come along with copied text");
  expect(textIn()).not.toContain(editor);
});

it("the page after a sign-in request promises a link only when every address gets one", async () => {
  server.me = null;
  const page = async () => { cleanup(); await show(SignIn({ searchParams: Promise.resolve({ sent: "1" }) })); return textIn(); };
  expect(await page()).toContain("We sent you a link.");
  server.signupOpen = false;
  const closed = await page();
  expect(closed).toContain("We sent you an email. If the address has an account here, there is a link in it.");
  expect(closed).not.toContain("We sent you a link");
});

it("a collection that was just published shows its address, to copy it", async () => {
  Object.assign(server, { me: { id: "me", canPublish: true }, collection: { ...collection, visibility: "public" } });
  await collectionPage({ published: "1" });
  screen.getByText(`${ORIGIN}/c/c`);
  screen.getByRole("button", { name: "Copy the address" });
});

/** The page of one item, as its owner or as a visitor without an account. */
async function itemPage(kind: ItemDetail["kind"], path: string, text: string, mine: boolean, isPublic = !mine, canPublish = false) {
  cleanup();
  Object.assign(server, { me: mine ? { id: "me", canPublish } : null, collection: { ...collection, visibility: isPublic ? "public" : "private", mine }, item: { item: { ...itemOf("i", kind, path), mine }, files: [{ path, data: new TextEncoder().encode(text), executable: false }] } });
  render(await settled(await ItemPage({ params: Promise.resolve({ collection: "c", item: "i" }), searchParams: Promise.resolve({}) })));
}
const SKILL = "---\nname: tidy-notes\ndescription: d\n---\n";
const ASKS = "It lists the files and their scripts, asks before the first install, and runs none of them.";
const ASKS_MOSTLY = "It lists the files and their scripts, and runs none of them. It asks before the first install, except for instructions such as AGENTS.md.";

it("the install box says what the command needs, who needs an account, and that it runs nothing", async () => {
  // As the package says it
  const { engines } = JSON.parse(readFileSync("cli/package.json", "utf8"));
  expect(engines.node).toBe(">=22.21.0 <23 || >=24.5.0");
  const node = "Node 22.21+ or 24.5+";
  const boxes: [() => Promise<unknown>, string | null][] = [
    [() => itemPage("skill", "SKILL.md", SKILL, false), ASKS],
    [() => itemPage("agent", "reviewer.md", SKILL, false), ASKS],
    [() => itemPage("instructions", "AGENTS.md", "a", false), "It lists the files and runs none of them."],
    [() => { cleanup(); return collectionPage(); }, ASKS_MOSTLY],
    [() => itemPage("skill", "SKILL.md", SKILL, true), null],
    [() => { cleanup(); return collectionPage(); }, null],
  ];
  for (const [open, visitor] of boxes) {
    await open();
    expect([textIn().includes(node), textIn().includes("and no account."), textIn().includes("npx lynxprompt login")]).toEqual([true, visitor !== null, visitor === null]);
    expect(["It lists the files and runs none of them.", ASKS, ASKS_MOSTLY].filter((text) => textIn().includes(text))).toEqual(visitor === null ? [] : [visitor]);
  }
  // What the client does at the first install. The texts follow it
  const first = (kind: ItemDetail["kind"]) => consentFor({ mine: false, kind, group: kind, change: "first", exact: false });
  expect((["skill", "agent", "mcp", "instructions"] as const).map(first)).toEqual(["ask", "ask", "ask", "go"]);
  // Marked public, but nobody else can read it while the account cannot publish
  server.collection = { ...collection, visibility: "public" };
  cleanup();
  await collectionPage();
  expect(textIn()).toContain("npx lynxprompt login");
});

it("the page of an item says where the files of the zip belong", async () => {
  await itemPage("skill", "SKILL.md", SKILL, false);
  expect(textIn()).toContain("Without the command, unpack the zip into .agents/skills/tidy-notes in your project. For Claude Code, use .claude/skills/tidy-notes.");
  await itemPage("agent", "reviewer.md", SKILL, false);
  expect(textIn()).toContain("Without the command, save the file from the zip as .claude/agents/reviewer.md in your project.");
  // Without a place, with only the folder of the project as the place, and for the owner, who has the command
  for (const [kind, path, text, mine] of [["instructions", "notes.md", "a", false], ["instructions", "AGENTS.md", "a", false], ["skill", "SKILL.md", SKILL, true]] as const) {
    await itemPage(kind, path, text, mine);
    expect(textIn()).not.toContain("the zip ");
  }
});

it("the page of an item that no agent looks for names some that work", async () => {
  await itemPage("instructions", "notes.md", "a", true);
  expect(textIn()).toContain("give it another name in the editor, such as AGENTS.md, CLAUDE.md or GEMINI.md, or a folder");
});

it("a read link says what the files are for", async () => {
  await openLink([itemOf("rules", "instructions", "AGENTS.md")]);
  expect(textIn()).toContain("These files tell a coding agent, such as Claude Code or Cursor, how to work in a project.");
});

it("a read link says what its command needs and does", async () => {
  await openLink([itemOf("rules", "instructions", "AGENTS.md")]);
  expect(textIn()).toContain("and no account.");
  expect(textIn()).toContain(ASKS_MOSTLY);
});

it("the page of an item in a collection with a read link does not say only that it is private", async () => {
  const facts = () => document.querySelector(".facts")!.textContent;
  await itemPage("skill", "SKILL.md", SKILL, true);
  expect(facts()).toMatch(/Private$/);
  server.places = [{ id: "c", name: "Tools", public: false, shared: true }];
  await itemPage("skill", "SKILL.md", SKILL, true);
  expect(facts()).toContain("Private, but people with a read link can read it");
});

/** The page for new items with one file in it, on its way into a private or a public collection. */
async function newFile(path: string, open: boolean, shared = false) {
  cleanup();
  render(<NewItems accountId="me" places={[{ id: "c", name: "Tools", public: open, shared }]} title="Drop it here" ready={{ kind: "instructions", name: path, description: "", files: [{ path, data: new TextEncoder().encode("a\n"), executable: false }] }} />);
  await screen.findByLabelText("File name");
}

it("the form for a new file says before the save that no agent looks for its name", async () => {
  await newFile("readme.md", false);
  expect(textIn()).toContain("No agent looks for this file name. Try another one, such as AGENTS.md, CLAUDE.md or GEMINI.md.");
  fireEvent.change(screen.getByLabelText("File name"), { target: { value: "AGENTS.md" } });
  expect(textIn()).not.toContain("No agent looks");
});

it("the form for a new file says who can read it, and tells its two names apart", async () => {
  await newFile("AGENTS.md", false);
  expect(textIn()).toContain("a private collection, which only you can read");
  expect(textIn()).not.toContain("does not change the file name");
  fireEvent.change(screen.getByLabelText("Name in the library"), { target: { value: "House rules" } });
  expect(textIn()).toContain("The name in the library does not change the file name.");
  await newFile("AGENTS.md", false, true);
  expect(textIn()).not.toContain("only you");
  expect(textIn()).toContain("Everyone who has the read link of this collection can read what you save here.");
  expect(screen.getByRole("option", { name: "Tools (has a read link)" })).toBeTruthy();
  await newFile("AGENTS.md", true);
  expect(textIn()).not.toContain("only you");
});

it("the manual and the page about security say what an install does", () => {
  const [security, usage, cli] = ["src/app/security/page.tsx", "docs/usage.md", "cli/README.md"].map((path) => readFileSync(path, "utf8"));
  expect(security).toContain("The install command runs none of the files. It asks before it writes those of someone else, and each new version of them, ");
  expect(usage).toContain("It runs none of them.");
  // What the client does with a new version. The texts follow it
  const newer = (kind: "skill" | "instructions") => consentFor({ mine: false, kind, group: kind, change: "newer", exact: false });
  expect([newer("skill"), newer("instructions")]).toEqual(["ask", "go"]);
  expect(security).toContain("except for instructions such as <code>AGENTS.md</code>: it writes those without a question.");
  for (const page of [usage, cli]) expect(page).toContain("Instructions such as `AGENTS.md` are the exception: when `lynxp` knows their place, it writes them, and every new version of them, without this question.");
});

it("the page about security names everything that the contract calls readable", () => {
  const [page, contract] = [readFileSync("src/app/security/page.tsx", "utf8"), readFileSync("spec/sealing.md", "utf8")];
  // The part of the contract on the left, and what the page says about it
  for (const [part, says] of [
    ["email addresses, account names, linked sign-ins and all dates", ["your email address, the name of your account, and which GitHub or Google account you sign in with", "and all dates"]],
    ["names and descriptions of collections and items, their kind, and which account they belong to", ["the names, descriptions and kinds of your items and collections"]],
    ["names, roles, last four characters and dates of tokens, and machine and network address of CLI logins", ["the names, rights and last four characters of tokens and read links", "the name and network address of each computer"]],
    ["number and size of files per version, whether a sealed value is null, and the exact length of each one", ["the number and size of the files in each version, and how long its note and repository path are"]],
  ] as const) {
    expect(contract).toContain(part);
    for (const text of says) expect(page).toContain(text);
  }
});

it("every page that speaks of what an admin can see says the same", () => {
  for (const page of ["docs/index.md", "SECURITY.md", "src/app/security/page.tsx"]) {
    expect(readFileSync(page, "utf8"), page).toContain("An admin inside the site cannot see the names or contents of private items.");
  }
});

it("the manual and the page about security say the same about operators", () => {
  for (const page of ["docs/index.md", "src/app/security/page.tsx"].map((path) => readFileSync(path, "utf8"))) {
    expect(page).toContain("holds the key, so its operator could read your files.");
  }
});

it("the search for accounts cuts nothing, and says how much fits", async () => {
  await show(Admin({ searchParams: Promise.resolve({}) } as never));
  const field = screen.getByRole<HTMLInputElement>("searchbox");
  expect(field.maxLength).toBe(-1);
  fireEvent.change(field, { target: { value: "x".repeat(201) } });
  expect([field.checkValidity(), field.title]).toEqual([false, "At most 200 characters"]);
});

it("an item of a read link says that it opens", async () => {
  await openLink([itemOf("skill", "skill", "SKILL.md"), itemOf("other", "skill", "SKILL.md")]);
  let fail!: () => void;
  vi.stubGlobal("fetch", () => new Promise((_, no) => { fail = () => no(new TypeError("lost")); }));
  fireEvent.click(screen.getByRole("button", { name: "The skill" }));
  const row = screen.getByRole("button", { name: "The skill" }).closest("li")!;
  expect(row.textContent).toContain("Opening…");
  expect(textIn().match(/Opening…/g)).toHaveLength(1);
  expect(screen.getAllByRole("status").map((s) => s.textContent)).toContain("Opening The skill…");
  fail();
  await screen.findByRole("alert");
  expect(textIn()).not.toContain("Opening");
});

it("a terminal that was approved already is told so, and nobody is sent to start again", async () => {
  const { ApiError } = await import("@/server/api/errors");
  const page = async (login: () => unknown) => {
    cleanup();
    server.login = login;
    await show(SignIn({ searchParams: Promise.resolve({ cli: "l" }) }));
    return document.querySelector(".notice")!;
  };
  const closed = (reason: string) => () => { throw new ApiError("login_closed", { reason }); };
  for (const login of [closed("collected"), () => ({ status: "approved", scope: "all" })]) {
    const said = await page(login);
    expect(said.textContent).toContain("already approved");
    expect(said.textContent).not.toContain("Start again");
    expect(said.classList).toContain("good");
  }
  const said = await page(closed("expired"));
  expect(said.textContent).toContain("Start again in the terminal.");
  expect(said.classList).toContain("error");
});

it("an approval whose answer got lost is no error at the next press", async () => {
  vi.stubGlobal("fetch", async () => Response.json({ error: "login_closed", details: { reason: "collected" } }, { status: 409 }));
  const approve = () => render(<ApproveLogin login={{ id: "l", machine: "laptop", role: "read", scope: "all", collectionId: null, expiresInDays: 30 }} places={[]} />);
  approve();
  fireEvent.change(screen.getByLabelText("Code from the terminal"), { target: { value: "ABCDEFGH" } });
  fireEvent.click(screen.getByRole("button", { name: "Sign this terminal in" }));
  await screen.findByText("The terminal is signed in");
  cleanup();
  // To deny it comes too late
  approve();
  fireEvent.click(screen.getByRole("button", { name: "Deny" }));
  expect((await screen.findByRole("alert")).textContent).toContain("You can revoke its token in the settings.");
});
