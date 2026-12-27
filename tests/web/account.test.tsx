import "fake-indexeddb/auto";
import { readFileSync } from "node:fs";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import NotFound from "@/app/not-found";
import Home from "@/app/page";
import { DeleteAccount } from "@/components/settings";
import PublicPage from "@/app/public/page";
import Settings from "@/app/settings/page";
import SignIn from "@/app/signin/page";
import { ApproveLogin } from "@/components/sign-in";
import type { Token } from "@/lib/types";

// What the pages around an account say: before the sign-in, in the settings, and after the end.

type Way = Record<string, unknown> | undefined;
const seen = vi.hoisted(() => ({ me: null as object | null, signIn: {} as Record<string, unknown>, site: {} as Record<string, unknown>, tokens: [] as unknown[], items: [] as unknown[], started: [] as unknown[][], open: true }));
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => new Map() }));
vi.mock("@/server/web", async (real) => {
  const visitor = async () => ({ rt: { origin: "https://lynx.example", site: { name: "Lynx", ...seen.site }, signIn: seen.signIn }, who: {}, me: seen.me, storage: { usedBytes: 1, maxBytes: 10 } });
  return { ...(await real<object>()), visitor, signedIn: visitor };
});
// The real frame is a part that waits, which no test renderer takes inside of a page
vi.mock("@/components/shell", async (real) => ({ ...(await real<object>()), Shell: ({ children }: { children: React.ReactNode }) => createElement("main", { "data-account": seen.me ? "ann" : "nobody" }, children) }));
vi.mock("@/server/admin", () => ({ signupIsOpen: async () => seen.open }));
vi.mock("@/server/tokens", () => ({ listTokens: async () => seen.tokens }));
vi.mock("@/server/lists", async (real) => ({ ...(await real<object>()), all: async (page: (paging: object) => unknown) => page({}), allCollections: async () => [{ id: "c1", name: "Operations", itemCount: 2, isPersonal: false }] }));
vi.mock("@/server/items", async (real) => ({ ...(await real<object>()), searchPublic: async () => ({ data: seen.items, nextCursor: null }) }));
vi.mock("@/lib/auth-client", async (real) => ({ ...(await real<object>()), startSignIn: async (...asked: unknown[]) => { seen.started.push(asked); } }));

const ANN = { id: "ann", name: "Ann", email: "ann@example.com", role: "user", canPublish: false, personalCollectionId: "p", createdAt: new Date("2026-01-01") };
const mail: Way = { from: "a@example.com" };
const asks = (query: Record<string, string> = {}) => ({ searchParams: Promise.resolve(query) });
const main = () => within(screen.getByRole("main"));
const words = () => screen.getByRole("main").textContent!.replace(/\s+/g, " ");
/** Longer than a page waits before it says what the one before left for it. */
const shown = () => act(() => new Promise<void>((done) => setTimeout(done, 150)));
const tokenOf = (id: string, name: string): Token => ({ id, name, role: "read", scope: "all", collectionId: null, lastFour: "abcd", lastUsedAt: null, createdAt: "2026-01-01T00:00:00.000Z", expiresAt: "2099-01-01T00:00:00.000Z" }) as Token;

beforeEach(() => {
  Object.assign(seen, { me: null, signIn: { mail }, site: {}, tokens: [], items: [], started: [], open: true });
  sessionStorage.clear();
  document.head.innerHTML = "";
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; this.dispatchEvent(new Event("close")); };
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); window.history.replaceState(null, "", "/"); });

it("the first page says when the command asks before it writes", async () => {
  render(await Home());
  expect(words()).toContain("The command lists them, and asks before it replaces files that you have.");
});

describe("after the end of a session", () => {
  const PAGES = { "/": () => Home(), "/signin": () => SignIn(asks()) };
  it.each([
    ["delete", "/", "Your account and everything in it are deleted from this server."],
    ["out", "/", "You are signed out."],
    ["everywhere", "/signin", "You are signed out in every browser."],
  ] as const)("%s: the next page says so once", async (how, page, text) => {
    sessionStorage.setItem("ended", how);
    const first = render(await PAGES[page]());
    // It is read out when a text comes into it, so it was there before
    const said = main().getAllByRole("status")[0];
    await waitFor(() => expect(said.textContent).toContain(text));
    first.unmount();
    render(await PAGES[page]());
    await shown();
    expect(words()).not.toContain(text);
  });
  it.each(Object.entries(PAGES))("%s says nothing of it to somebody who only opens it, or who is signed in", async (path, page) => {
    window.history.replaceState(null, "", `${path}?ended=delete`);
    const first = render(await page());
    await shown();
    expect(words()).not.toMatch(/deleted|signed out/);
    first.unmount();
    if (path !== "/") return;
    seen.me = ANN;
    sessionStorage.setItem("ended", "delete");
    render(await page());
    await shown();
    expect(words()).not.toMatch(/deleted|signed out/);
    expect(sessionStorage.getItem("ended")).toBeNull();
  });
});

describe("the page for what is not there", () => {
  it("leads through the sign-in back to the address that was asked for", async () => {
    window.history.replaceState(null, "", "/c/abc/def?view=history&a=%26b");
    render(await NotFound());
    const link = main().getByRole("link", { name: "Sign in" });
    const { pathname, searchParams } = new URL(link.getAttribute("href")!, "https://lynx.example");
    expect([pathname, searchParams.get("to")]).toEqual(["/signin", "/c/abc/def?view=history&a=%26b"]);
  });
  it.each([["/c/abc/def?view=history", "/c/abc/def?view=history"], ["https://other.example/a", "/"], ["//other.example/a", "/"], ["/\\other.example", "/"]])("the sign-in for %j goes on to %j", async (to, place) => {
    render(await SignIn(asks({ to })));
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "ann@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Send me a sign-in link" }));
    await waitFor(() => expect(seen.started).toHaveLength(1));
    expect(seen.started[0].slice(0, 2)).toEqual(["email", place]);
  });
});

describe("the page after the request for a mail", () => {
  it("promises no link while new accounts are closed", async () => {
    seen.open = false;
    sessionStorage.setItem("mailed", "ann@example.com");
    render(await SignIn(asks({ sent: "1" })));
    await main().findByText("ann@example.com");
    expect(words()).toContain("We sent an email to ann@example.com. If the address has an account here, there is a link in it.");
  });
  it("names the address that was typed, and never one from the address bar", async () => {
    sessionStorage.setItem("mailed", "ann@example.con");
    const first = render(await SignIn(asks({ sent: "1" })));
    expect(await main().findByText("ann@example.con")).toBeTruthy();
    first.unmount();
    window.history.replaceState(null, "", "/signin?sent=1&email=eve@example.com&mailed=eve@example.com");
    render(await SignIn(asks({ sent: "1", email: "eve@example.com", mailed: "eve@example.com" })));
    await shown();
    expect(words()).toContain("We sent you a link.");
    expect(words()).not.toContain("@");
  });
});

describe("a sign-in that did not work", () => {
  const says = async (error: string) => { render(await SignIn(asks({ error }))); return main().getByRole("alert").textContent; };
  it("says that the mail could not be sent", async () => {
    const text = await says("EmailSignin");
    expect(text).toContain("could not send the email");
    expect(text).toContain("Check the address");
    expect(text).not.toContain("another way");
  });
  it("keeps the address that was typed, and only once", async () => {
    sessionStorage.setItem("typed", "sam@gmail");
    const field = () => screen.getByLabelText<HTMLInputElement>("Email");
    await says("EmailSignin");
    await waitFor(() => expect(field().value).toBe("sam@gmail"));
    fireEvent.change(field(), { target: { value: "" } });
    expect(field().value).toBe("");
    cleanup();
    await says("EmailSignin");
    await shown();
    expect(field().value).toBe("");
  });
  it.each([[undefined, false], [{ clientId: "x" }, true]])("speaks of another way only when there is one: %j", async (github: Way, other) => {
    seen.signIn = { mail, github };
    expect((await says("Other"))!.includes("another way")).toBe(other);
  });
  it.each([[undefined, false], [{ clientId: "x" }, true]])("so does a human check that does not load: %j", async (google: Way, other) => {
    Object.assign(seen, { signIn: { mail, google }, site: { turnstileSiteKey: "key" } });
    render(await SignIn(asks()));
    fireEvent.error(document.head.querySelector('script[src*="turnstile"]')!);
    expect((await screen.findByRole("alert")).textContent!.includes("another way")).toBe(other);
  });
});

describe("the code from the terminal", () => {
  const sent: unknown[] = [];
  const type = async (text: string) => {
    fireEvent.change(screen.getByLabelText("Code from the terminal"), { target: { value: text } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Sign this terminal in" })); });
  };
  beforeEach(() => {
    sent.length = 0;
    vi.stubGlobal("fetch", async (_: string, { body }: { body: string }) => { sent.push(JSON.parse(body).code); return new Response(null, { status: 204 }); });
    render(<ApproveLogin login={{ id: "l", machine: "laptop", role: "read", scope: "all", collectionId: null, expiresInDays: 30 }} places={[]} />);
  });
  it.each(["WMQ4-TVUM", " wmq4 tvum ", "Code: WMQ4-TVUM", "  code WMQ4TVUM", "Open this page and type the code within 10 minutes:   https://lynx.example/signin?cli=abc   Code: WMQ4-TVUM"])("is read out of %j", async (text) => {
    // A browser cuts what is pasted at this length
    expect(screen.getByLabelText<HTMLInputElement>("Code from the terminal").maxLength).toBe(-1);
    await type(text);
    expect(sent).toEqual(["WMQ4TVUM"]);
    expect(screen.getByText("The terminal is signed in")).toBeTruthy();
  });
  it.each(["          ", "--------", "WMQ4-TVU", "WMQ4-TVUM9", "Code:", "12345678 9"])("is not sent when it cannot be one: %j", async (text) => {
    await type(text);
    expect(sent).toEqual([]);
    expect(screen.getByRole("alert").textContent).toMatch(/^This is not a whole code, so nothing was sent\./);
    await type("WMQ4-TVUM");
    expect(sent).toEqual(["WMQ4TVUM"]);
  });
});

describe("the list of what is public", () => {
  it("says what the name beside an item is", async () => {
    seen.items = [{ id: "i", collectionId: "c", collectionName: "git-chores", kind: "skill", name: "notes", description: null, size: 1, fileCount: 4, updatedAt: "2026-01-01T00:00:00.000Z" }];
    render(await PublicPage(asks()));
    expect(words()).toContain("in git-chores · 4 files");
  });
});

describe("the settings", () => {
  const open = async () => { seen.me = ANN; return render(await Settings()); };

  it("say what stays after the account is deleted", async () => {
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Delete the account…" }));
    const part = within(screen.getByRole("dialog"));
    expect(part.getByText(/Earlier backups keep a copy until the operator of this server deletes them/)).toBeTruthy();
  });
  it("take the address with a space or a capital, and no other one, before the account is deleted", async () => {
    const sent: unknown[] = [];
    vi.stubGlobal("fetch", async (_: string, { body }: { body: string }) => { sent.push(JSON.parse(body)); return Response.json({ error: "internal" }, { status: 500 }); });
    render(<DeleteAccount confirm="ann@example.com" items={1} />);
    fireEvent.click(screen.getByRole("button", { name: "Delete the account…" }));
    const sure = screen.getByRole<HTMLButtonElement>("button", { name: "Delete everything" });
    const type = (value: string) => { fireEvent.change(screen.getByLabelText("Type ann@example.com to continue"), { target: { value } }); return !sure.disabled; };
    expect(["", " ", "ann@example.co", "ann @example.com", "bob@example.com"].map(type)).toEqual([false, false, false, false, false]);
    expect(["ann@example.com", "ann@example.com ", " ann@example.com", "Ann@Example.com"].map(type)).toEqual([true, true, true, true]);
    fireEvent.click(sure);
    // The server compares it exactly
    await waitFor(() => expect(sent).toEqual([{ confirm: "ann@example.com" }]));
  });

  it("say who lets an account publish", async () => {
    seen.site = { contact: "help@example.com" };
    await open();
    expect(words()).toContain("You cannot publish until an admin of this server allows it.");
    expect(main().getByRole("link", { name: "help@example.com" }).getAttribute("href")).toBe("mailto:help@example.com");
  });
  it("say what a token and a read link are, and that there is none of both", async () => {
    await open();
    expect(words()).toContain("Everyone who has a read link can read its collection.");
    expect(words()).toContain("No active tokens or read links.");
  });
  it("say that a token is revoked", async () => {
    vi.stubGlobal("fetch", async () => new Response(null, { status: 204 }));
    seen.tokens = [tokenOf("t1", "Build server"), tokenOf("t2", "Laptop")];
    await open();
    fireEvent.click(screen.getByRole("button", { name: /^Revoke ?Build server$/ }));
    fireEvent.click(screen.getByRole("button", { name: "Revoke" }));
    await waitFor(() => expect(main().getAllByRole("status").map((s) => s.textContent)).toContain("Build server is revoked."));
    expect(screen.getByRole("button", { name: /^Revoke ?Laptop$/ })).toBeTruthy();
  });
  it("say that an export starts", async () => {
    vi.stubGlobal("fetch", async () => Response.json({}));
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    await open();
    expect(words()).not.toContain("The download starts.");
    fireEvent.click(screen.getByRole("link", { name: "Export with all versions" }));
    await waitFor(() => expect(main().getAllByRole("status").map((s) => s.textContent)).toContain("The download starts."));
    expect(click).toHaveBeenCalledTimes(1);
  });
  it("leave the button of a download where it is, before and after it says that it starts", async () => {
    vi.stubGlobal("fetch", async () => Response.json({}));
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    document.head.append(Object.assign(document.createElement("style"), { textContent: readFileSync("src/app/globals.css", "utf8") }));
    await open();
    const said = within(main().getByRole("region", { name: "Export" })).getByRole("status");
    expect(getComputedStyle(said.parentElement!).display).toBe("flex");
    // Also an empty part of a row takes the gap beside it
    expect(getComputedStyle(said).position).toBe("absolute");
    fireEvent.click(screen.getByRole("link", { name: "Export with all versions" }));
    await waitFor(() => expect(said.textContent).toContain("The download starts."));
    expect(getComputedStyle(said).position).not.toBe("absolute");
    expect(getComputedStyle(said).flexBasis).toBe("100%");
  });
  it.each([["", null], ["c1", "npx lynxprompt pull https://lynx.example/c/c1"]])("give whole commands for a new token of %j, and show it once", async (place, pull) => {
    vi.stubGlobal("fetch", async () => Response.json({ token: { ...tokenOf("t1", "Build"), scope: place ? "collection" : "all", collectionId: place || null }, secret: "lp_secret" }, { status: 201 }));
    await open();
    fireEvent.click(screen.getByRole("button", { name: "New token" }));
    fireEvent.change(await screen.findByLabelText("Name"), { target: { value: "Build" } });
    fireEvent.change(screen.getByLabelText("In"), { target: { value: place } });
    fireEvent.click(screen.getByRole("button", { name: "Create token" }));
    await screen.findByText("lp_secret");
    const commands = [...document.querySelectorAll(".notice .command:not(.secret) code")].map((c) => c.textContent);
    expect(commands).toEqual(['curl -fsS -H "Authorization: Bearer $LYNXPROMPT_TOKEN" "https://lynx.example/api/v2/items"', ...(pull ? [pull] : [])]);
    expect(words().split("lp_secret")).toHaveLength(2);
    expect(words()).toContain("set LYNXPROMPT_API_URL to https://lynx.example");
  });
});
