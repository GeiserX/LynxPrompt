import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { newBrowser, openTab, rows, server, settled } from "./tabs";

type Text = { text: string };
beforeEach(newBrowser);
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

/** The editor of one item. `type` is one change by the person. */
async function editor({ account = "ann" as string | null, from = {} as Record<string, string>, busy = false } = {}) {
  server.signedIn = account;
  const tab = await openTab("/library", from);
  if (account) await tab.on(() => tab.drafts.tidyDrafts(account));
  const session = account ? tab.on(() => new tab.drafts.Session<Text>(account, "item")) : null;
  await tab.on(async () => session?.read());
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const view = tab.on(() => renderHook(({ now, active, busy }: { now: Text | null; active: boolean; busy: boolean }) => tab.hook.useDraft(session, now, { active, busy }), { initialProps: { now: null as Text | null, active: true, busy } }));
  const show = (now: Text | null, more = {}) => tab.on(() => view.rerender({ now, active: true, busy, ...more }));
  const wait = (ms: number) => tab.on(() => act(async () => { vi.advanceTimersByTime(ms); await settled(); }));
  const does = (work: () => Promise<unknown> | void) => tab.on(() => act(async () => { await work(); }));
  return { ...tab, session, draft: view.result, unmount: view.unmount, type: (text: string) => show({ text }), show, wait, does, state: () => view.result.current.state };
}
const texts = async () => Object.entries(await rows()).filter(([key]) => key.startsWith("edit")).map(([, row]) => (row as Text).text);
const leaves = () => { const event = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(event); return !event.defaultPrevented; };
const hidden = (is: boolean) => { vi.spyOn(document, "visibilityState", "get").mockReturnValue(is ? "hidden" : "visible"); document.dispatchEvent(new Event("visibilitychange")); };

describe("what a person types", () => {
  it("is kept after a moment, and goes when it is taken back", async () => {
    const page = await editor();
    expect([page.state(), leaves()]).toEqual(["nothing", true]);
    page.type("a");
    page.type("ab");
    expect([page.state(), leaves()]).toEqual(["waiting", false]);
    await page.wait(600);
    expect(await texts()).toEqual([]);
    await page.wait(200);
    expect([page.state(), leaves(), await texts()]).toEqual(["kept", true, ["ab"]]);
    page.show(null);
    await page.wait(0);
    expect([page.state(), await texts()]).toEqual(["nothing", []]);
  });

  it("is said to stay when it was taken back and the browser did not let go of it, until it does", async () => {
    const page = await editor();
    page.type("a");
    await page.wait(800);
    const broken = vi.spyOn(IDBObjectStore.prototype, "delete").mockImplementation(() => { throw new DOMException("disk", "UnknownError"); });
    page.show(null);
    await page.wait(0);
    await page.wait(0);
    expect([page.state(), leaves(), await texts()]).toEqual(["stays", true, ["a"]]);
    broken.mockRestore();
    await page.does(async () => hidden(true));
    await page.wait(0);
    expect([page.state(), await texts()]).toEqual(["nothing", []]);
  });

  it("is kept at once when the page is hidden", async () => {
    const page = await editor();
    page.type("on a phone");
    await page.does(async () => hidden(true));
    await page.wait(0);
    expect(await texts()).toEqual(["on a phone"]);
  });

  it("is not kept while a save holds everything still, and the page asks before it goes", async () => {
    const page = await editor();
    page.show({ text: "a" }, { active: false, busy: true });
    await page.wait(1_000);
    expect([await texts(), leaves()]).toEqual([[], false]);
  });

  it("is kept for nobody without an account", async () => {
    const page = await editor({ account: null });
    page.type("a");
    await page.wait(1_000);
    expect([page.state(), leaves()]).toEqual(["guest", false]);
    await page.does(async () => expect(await page.draft.current.keep({ text: "a" })).toBe(false));
    const go = vi.fn();
    await page.does(() => page.draft.current.goes(go));
    expect(go).toHaveBeenCalledTimes(1);
  });

  it("waits for its account to come back", async () => {
    const page = await editor();
    await rows((store) => store.put("bob", "account"));
    page.type("a");
    await page.wait(700);
    expect([page.state(), leaves()]).toEqual(["elsewhere", false]);
    await rows((store) => store.put("ann", "account"));
    await page.does(async () => hidden(false));
    await page.wait(700);
    expect([page.state(), await texts()]).toEqual(["kept", ["a"]]);
  });

  it("is said to wait for its account when somebody else signed in, and is kept again when the account is back", async () => {
    const page = await editor();
    page.type("a");
    await page.wait(700);
    server.signedIn = "bob";
    const other = await openTab();
    await other.on(() => other.drafts.tidyDrafts("bob"));
    await page.wait(0);
    expect([page.state(), leaves(), await texts()]).toEqual(["elsewhere", false, []]);
    expect(page.hook.DRAFT_TEXT[page.state()]).toContain("Your account is no longer signed in here");
    server.signedIn = "ann";
    const back = await openTab();
    await back.on(() => back.drafts.tidyDrafts("ann"));
    await page.does(async () => hidden(false));
    await page.wait(700);
    expect([page.state(), await texts()]).toEqual(["kept", ["a"]]);
  });

  it("is said to be gone when another tab threw it away, and kept again beside a doubled one", async () => {
    const page = await editor();
    page.type("a");
    await page.wait(700);
    const other = await openTab("/library", page.storage);
    const session = other.on(() => new other.drafts.Session<Text>("ann", "item"));
    await other.on(() => session.read());
    await other.on(() => session.keep({ text: "over it" }));
    await page.wait(0);
    await page.wait(700);
    expect([page.state(), (await texts()).sort()]).toEqual(["kept", ["a", "over it"]]);
    const mine = await other.on(() => session.others());
    await other.on(() => session.dropOther(mine[0]));
    await page.wait(0);
    expect([page.state(), leaves()]).toEqual(["removed", false]);
  });
});

describe("a page that goes to another one", () => {
  it("takes the last words along, also those that still waited to be written", async () => {
    const page = await editor();
    page.type("first");
    await page.wait(700);
    page.type("first and last");
    const seen: string[][] = [];
    await page.does(() => page.draft.current.goes(async () => { seen.push(await texts()); }));
    await page.wait(1_000);
    expect(seen).toEqual([["first and last"]]);
    expect([leaves(), page.draft.current.isLeaving()]).toEqual([true, true]);
  });

  it("takes along what is typed while it writes", async () => {
    const page = await editor();
    page.type("one");
    const keep = page.session!.keep;
    let more = () => page.type("one two");
    page.session!.keep = async (what) => { const how = await keep(what); more(); more = () => {}; return how; };
    const go = vi.fn();
    // Not inside `act`, which would hold the new words back until the end
    await page.on(() => page.draft.current.goes(go));
    expect([go.mock.calls.length, await texts()]).toEqual([1, ["one two"]]);
  });

  it("stays, and says why, when the browser cannot keep them", async () => {
    const page = await editor();
    page.type("a");
    const put = vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(() => { throw new DOMException("full", "QuotaExceededError"); });
    const go = vi.fn();
    await page.does(() => expect(page.draft.current.goes(go)).rejects.toMatchObject({ code: "draft_not_kept" }));
    expect([go.mock.calls.length, page.state(), leaves(), page.draft.current.isLeaving()]).toEqual([0, "failed", false, false]);
    put.mockRestore();
    await page.does(() => page.draft.current.goes(go));
    expect([go.mock.calls.length, await texts()]).toEqual([1, ["a"]]);
  });

  it("goes at once when there is nothing to keep", async () => {
    const page = await editor();
    const go = vi.fn();
    await page.does(() => page.draft.current.goes(go));
    expect([go.mock.calls.length, await texts()]).toEqual([1, []]);
  });

  it("is loaded again when the browser brings it back", async () => {
    const page = await editor();
    const back = () => page.on(() => window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true })));
    back();
    expect(page.location.reload).not.toHaveBeenCalled();
    await page.does(() => page.draft.current.goes(() => {}));
    back();
    expect(page.location.reload).toHaveBeenCalledTimes(1);
  });
});

describe("a draft that is not needed any more", () => {
  const stuck = () => vi.spyOn(IDBObjectStore.prototype, "delete").mockImplementation(() => { throw new DOMException("disk", "UnknownError"); });
  async function kept() {
    const page = await editor();
    page.type("a");
    await page.wait(700);
    return page;
  }

  it("goes with the page", async () => {
    const page = await kept();
    const go = vi.fn();
    await page.does(() => page.draft.current.leave(go, false));
    expect([go.mock.calls.length, await texts(), page.draft.current.isLeaving()]).toEqual([1, [], true]);
  });

  it("holds the page when it stays, but not after a save", async () => {
    const page = await kept();
    stuck();
    const go = vi.fn();
    await page.does(() => expect(page.draft.current.leave(go, false)).rejects.toMatchObject({ code: "draft_stays" }));
    expect([go.mock.calls.length, page.draft.current.isLeaving()]).toEqual([0, false]);
    await page.does(() => page.draft.current.leave(go, true));
    expect(go).toHaveBeenCalledTimes(1);
  });

  it("is thrown away by the person, or stays with a reason", async () => {
    const page = await kept();
    const disk = stuck();
    await page.does(() => expect(page.draft.current.discard()).rejects.toMatchObject({ code: "draft_stays" }));
    expect(await texts()).toEqual(["a"]);
    disk.mockRestore();
    page.show({ text: "a" }, { active: false });
    await page.does(() => page.draft.current.discard());
    expect(await texts()).toEqual([]);
  });
});
