import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NewCollection } from "@/components/collection-forms";
import { Download } from "@/components/controls";
import { Move } from "@/components/move";
import { MailLink, SignInForm } from "@/components/sign-in";
import type { ItemSummary } from "@/lib/types";

// What a dialog does between its action and the next page, with a browser and a server that are made up.

const at = "2026-01-01T00:00:00.000Z";
const item: ItemSummary = { id: "i", collectionId: "p", kind: "skill", name: "notes", description: null, version: 1, size: 1, fileCount: 1, createdAt: at, updatedAt: at };
let way: EventTarget;
let sent: string[];
/** The browser tells the page that it goes to another one, and that takes time. */
const leaves = (more = {}) => way.dispatchEvent(Object.assign(new Event("navigate"), { hashChange: false, downloadRequest: null, destination: { sameDocument: false }, ...more }));
const assign = vi.fn();
const answer = vi.fn();

beforeEach(() => {
  [way, sent] = [new EventTarget(), []];
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  assign.mockReset().mockImplementation(() => { leaves(); });
  answer.mockReset().mockImplementation(async () => Response.json({ id: "made", name: "made" }));
  vi.stubGlobal("navigation", way);
  vi.stubGlobal("location", { assign, origin: "https://lynx.example" });
  vi.stubGlobal("fetch", async (address: string, { method = "GET" }: RequestInit = {}) => {
    if (method !== "GET") sent.push(address);
    return answer(address, method);
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const off = (name: string) => button(name).matches(":disabled");
async function create() {
  render(<NewCollection names={[]} />);
  fireEvent.click(button("New collection"));
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Tools" } });
  fireEvent.click(button("Create collection"));
  await waitFor(() => expect(assign).toHaveBeenCalled());
  await act(async () => {});
}

describe("while the next page loads", () => {
  it("the button of a dialog stays off, so nothing is done twice", async () => {
    await create();
    expect(off("Create collection")).toBe(true);
    fireEvent.click(button("Create collection"));
    expect(sent).toEqual(["/api/v2/collections"]);
  });
  it("it stays off also when the browser starts a moment later", async () => {
    assign.mockImplementation(() => { setTimeout(leaves); });
    await create();
    await waitFor(() => expect(off("Create collection")).toBe(true));
  });
  it("so does the button of a move", async () => {
    render(<Move items={[item]} places={[{ id: "c", name: "Tools", public: false }]} close={() => {}} />);
    fireEvent.click(button("Move to Tools"));
    await waitFor(() => expect(assign).toHaveBeenCalled());
    await act(async () => {});
    expect(off("Move to Tools")).toBe(true);
  });
  it.each([["came back to this page", () => window.dispatchEvent(new Event("pageshow"))], ["stopped the loading", () => way.dispatchEvent(new Event("navigateerror"))]])("it works again when the person %s", async (_, back) => {
    await create();
    expect(off("Create collection")).toBe(true);
    act(() => { back(); });
    expect(off("Create collection")).toBe(false);
  });
  it("a download is no other page", async () => {
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => { leaves({ downloadRequest: "" }); });
    render(<Download first="/me" links={[{ path: "/me/export", label: "Export" }]} />);
    fireEvent.click(screen.getByRole("link", { name: "Export" }));
    await screen.findByText(/^The download starts/);
    expect(screen.getByRole("link", { name: "Export" }).hasAttribute("aria-disabled")).toBe(false);
    vi.restoreAllMocks();
  });
});

describe("the button behind the link in a mail", () => {
  const press = (name: string) => fireEvent.submit(button(name).form!);
  it("sends once, says that it runs, and works again after the way back", () => {
    const html = renderToStaticMarkup(<MailLink><input type="hidden" name="token" defaultValue="t" /></MailLink>);
    // Without a script it is a plain form
    expect(html).toMatch(/^<form action="\/api\/auth\/callback\/email" method="post">.*<button type="submit" class="primary">Sign in<\/button><\/form>$/);
    render(<MailLink><input type="hidden" name="token" defaultValue="t" /></MailLink>);
    expect(press("Sign in")).toBe(true);
    expect(off("Signing in…")).toBe(true);
    expect(press("Signing in…")).toBe(false);
    act(() => { window.dispatchEvent(new Event("pageshow")); });
    expect(off("Sign in")).toBe(false);
    expect(press("Sign in")).toBe(true);
  });
});

it("the request for a sign-in link gives up when no answer comes", async () => {
  vi.useFakeTimers();
  try {
    vi.stubGlobal("fetch", (_: string, { signal }: RequestInit) => new Promise((_done, fail) => signal?.addEventListener("abort", () => fail(signal.reason))));
    render(<SignInForm ways={{ mail: true, github: false, google: false }} to="/library" again={false} />);
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "ann@example.com" } });
    fireEvent.click(button("Send me a sign-in link"));
    await act(() => vi.advanceTimersByTimeAsync(80_000));
    expect(off("Send me a sign-in link")).toBe(true);
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    expect(off("Send me a sign-in link")).toBe(false);
    expect(screen.getByRole("alert").textContent).toContain("The server did not answer.");
  } finally { vi.useRealTimers(); }
});

it("a download says that it waits for the server", async () => {
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  let go!: (answer: Response) => void;
  answer.mockImplementation(() => new Promise((done) => { go = done; }));
  render(<Download first="/me" links={[{ path: "/me/export", label: "Export" }]} />);
  fireEvent.click(screen.getByRole("link", { name: "Export" }));
  await screen.findByText("Asking the server for the download…");
  await act(async () => { go(Response.json({})); });
  await screen.findByText(/^The download starts/);
  vi.restoreAllMocks();
});
