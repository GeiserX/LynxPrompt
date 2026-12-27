import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EditDraft } from "@/lib/drafts";
import { newBrowser, openTab, rows, server, settled, told } from "./tabs";

const text = (what: string): EditDraft => ({ baseVersion: 1, note: "", files: [{ path: "a.md", data: new TextEncoder().encode(what), executable: false }] });
const keys = async () => Object.keys(await rows()).map((key) => key.split(" ").slice(0, 2).join(" "));

beforeEach(newBrowser);
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); vi.unstubAllGlobals(); });

/** A page of this account, as the layout and the editor make it. */
async function page(account: string, address?: string, from?: Record<string, string>) {
  const tab = await openTab(address, from);
  const session = tab.on(() => new tab.drafts.Session<EditDraft>(account, "item"));
  const keep = (what: string) => tab.on(() => session.keep(text(what)));
  return { ...tab, session, keep, tidy: () => tab.on(() => tab.drafts.tidyDrafts(account)), forget: () => tab.on(() => tab.drafts.forgetDrafts(account)) };
}
async function signedIn(account: string, address?: string, from?: Record<string, string>) {
  server.signedIn = account;
  const tab = await page(account, address, from);
  await tab.tidy();
  return tab;
}

describe("after a sign-out", () => {
  it("the drafts of the account go, and its other tabs know it and write no more", async () => {
    const [one, two] = [await signedIn("ann"), await signedIn("ann")];
    expect([await one.keep("1"), await two.keep("2")]).toEqual(["kept", "kept"]);
    const heard = vi.fn();
    two.on(() => two.session.watch(heard));
    await one.forget();
    await settled();
    expect(await rows()).toEqual({ account: "" });
    expect(heard.mock.calls).toEqual([["elsewhere"]]);
    expect([one.storage, two.storage].map((s) => Object.keys(s))).toEqual([[], []]);
    expect([await one.keep("late"), await two.keep("late")]).toEqual(["elsewhere", "elsewhere"]);
    expect(await rows()).toEqual({ account: "" });
  });

  it("nothing of somebody else goes who has signed in here since", async () => {
    const ann = await signedIn("ann");
    await ann.keep("ann's");
    const bob = await signedIn("bob");
    await bob.keep("bob's");
    const heard = vi.fn();
    bob.on(() => bob.session.watch(heard));
    told.length = 0;
    await ann.forget();
    await settled();
    expect(await keys()).toEqual(["account", "edit bob"]);
    expect((await rows()).account).toBe("bob");
    expect([told, heard.mock.calls]).toEqual([[], []]);
    expect(await bob.keep("more of bob's")).toBe("kept");
  });

  it("only its own drafts go when nobody has claimed the store", async () => {
    const ann = await page("ann");
    await rows((store) => { for (const key of ["edit ann item 1", "sent ann item 1", "edit anna item 1", "edit bob item 1", "new 1"]) store.put({ savedAt: Date.now() }, key); });
    await ann.forget();
    expect(await keys()).toEqual(["account", "edit anna", "edit bob", "new 1"]);
  });

  it("a browser that does not let go of them says so, and the next try does it", async () => {
    const [one, two] = [await signedIn("ann"), await signedIn("ann")];
    await one.keep("1");
    const before = await rows();
    told.length = 0;
    vi.spyOn(IDBObjectStore.prototype, "clear").mockImplementationOnce(() => { throw new DOMException("disk", "UnknownError"); });
    await expect(one.forget()).rejects.toBeDefined();
    await settled();
    expect(await rows()).toEqual(before);
    expect(told).toEqual([]);
    expect(Object.keys(one.storage)).toHaveLength(1);
    await one.forget();
    expect(await rows()).toEqual({ account: "" });
    expect(told).toEqual(["*"]);
    expect(await two.on(() => two.drafts.countDrafts("ann"))).toBe(0);
  });
});

describe("a page of an account", () => {
  it("takes away what the account before it left, and that one's open page knows it", async () => {
    const bob = await signedIn("bob");
    await bob.keep("bob's");
    const heard = vi.fn();
    bob.on(() => bob.session.watch(heard));
    const ann = await signedIn("ann");
    expect(await rows()).toEqual({ account: "ann" });
    await settled();
    expect(heard.mock.calls).toEqual([["elsewhere"]]);
    expect([await bob.keep("again"), await ann.keep("ann's")]).toEqual(["elsewhere", "kept"]);
  });

  it("that is an old one takes nothing from who is signed in now", async () => {
    const ann = await page("ann");
    const bob = await signedIn("bob");
    await bob.keep("bob's");
    const before = await rows();
    await ann.tidy();
    expect(await rows()).toEqual(before);
    expect(server.asked).toEqual(["GET /api/v2/me"]);
  });

  it.each(["down", "lost"] as const)("leaves the drafts of another one alone when the server is %s", async (how) => {
    const bob = await signedIn("bob");
    await bob.keep("bob's");
    const before = await rows();
    server.signedIn = "ann";
    server[how].add("/api/v2/me");
    const ann = await page("ann");
    await ann.tidy();
    expect(await rows()).toEqual(before);
    server[how].clear();
    await ann.tidy();
    expect(await rows()).toEqual({ account: "ann" });
  });

  it.each(["writes a draft", "opens a page"])("takes nothing from the one before it who comes back and %s until the answer is here", async (what) => {
    const cat = await signedIn("cat");
    await cat.keep("cat's");
    server.signedIn = "ann";
    const ann = await page("ann");
    server.before = async () => {
      server.before = async () => {};
      server.signedIn = "cat";
      if (what === "writes a draft") await cat.keep("cat's new one");
      else await signedIn("cat");
    };
    const before = Object.keys(await rows());
    await ann.tidy();
    expect(Object.keys(await rows())).toEqual(before);
    expect((await rows()).account).toBe("cat");
    expect(await cat.keep("and on")).toBe("kept");
  });

  it("asks again when an old page of the one before it wrote meanwhile", async () => {
    const cat = await signedIn("cat");
    await cat.keep("cat's");
    server.signedIn = "ann";
    const ann = await page("ann");
    server.before = async () => { server.before = async () => {}; await cat.keep("typed too late"); };
    server.asked.length = 0;
    await ann.tidy();
    expect([await rows(), server.asked.length]).toEqual([{ account: "ann" }, 2]);
  });

  it("looks again after the answer: somebody can sign in until then", async () => {
    const cat = await signedIn("cat");
    await cat.keep("cat's");
    server.signedIn = "ann";
    const [ann, bob] = [await page("ann"), await page("bob")];
    server.before = async () => {
      server.before = async () => {};
      server.signedIn = "bob";
      await bob.tidy();
      await bob.keep("bob's");
    };
    await ann.tidy();
    expect(await keys()).toEqual(["account", "edit bob"]);
    expect((await rows()).account).toBe("bob");
  });

  it("keeps a draft that is written before the drafts of the last account are gone", async () => {
    await (await signedIn("ann")).forget();
    server.signedIn = "ann";
    const ann = await page("ann");
    const tidied = ann.tidy();
    expect(await ann.keep("quick")).toBe("kept");
    await tidied;
    expect(await keys()).toEqual(["account", "edit ann"]);
  });

  it("asks nobody when the store is its own, or nobody's", async () => {
    await signedIn("ann");
    await signedIn("ann");
    expect(server.asked).toEqual([]);
  });

  it("goes on without a store", async () => {
    vi.spyOn(indexedDB, "open").mockImplementation(() => { throw new DOMException("private window", "SecurityError"); });
    const ann = await signedIn("ann");
    expect(await ann.keep("1")).toBe("failed");
    expect(await ann.on(() => Promise.all([ann.session.read(), ann.session.others(), ann.session.drop(), ann.drafts.countDrafts("ann"), ann.drafts.keepForSignIn([])]))).toEqual([null, [], true, 0, false]);
  });
});

describe("one draft", () => {
  it("comes back after a reload, with what was on its way", async () => {
    const tab = await signedIn("ann");
    await tab.keep("typed");
    await tab.on(() => tab.session.mark({ a: { is: "sent", place: "c" } }));
    const again = await signedIn("ann", "/library", tab.storage);
    expect(await again.on(() => again.session.read())).toMatchObject({ draft: text("typed"), sent: { a: { is: "sent" } } });
    // Only for the state that this tab knows
    await again.on(() => new again.drafts.Session<EditDraft>("ann", "item").mark({}));
    expect(Object.values(await rows()).filter((row) => JSON.stringify(row) === "{}")).toEqual([]);
    // The next state says for itself what is unclear
    await again.keep("typed more");
    expect(await again.on(() => again.session.read())).toMatchObject({ draft: text("typed more"), sent: {} });
    expect(await again.on(() => again.drafts.countDrafts("ann"))).toBe(1);
  });

  it("is written once when nothing changed", async () => {
    const tab = await signedIn("ann");
    await tab.keep("same");
    const before = await rows();
    told.length = 0;
    expect(await tab.keep("same")).toBe("kept");
    expect([await rows(), told]).toEqual([before, []]);
    await tab.keep("okay");
    expect(await rows()).not.toEqual(before);
  });

  it("goes on under its own name when a doubled tab wrote over it, and nothing gets lost", async () => {
    const one = await signedIn("ann");
    await one.keep("both");
    const two = await signedIn("ann", "/library", one.storage);
    await two.on(() => two.session.read());
    const heard = vi.fn();
    one.on(() => one.session.watch(heard));
    await two.keep("second");
    await settled();
    expect(heard.mock.calls).toEqual([["replaced"]]);
    expect(await one.keep("first")).toBe("kept");
    const others = await one.on(() => one.session.others());
    expect(others).toHaveLength(1);
    const read = async (tab: typeof one) => (await tab.on(() => tab.session.read()))!.draft.files;
    expect([await read(one), await read(two)]).toEqual([text("first").files, text("second").files]);
    // It opens the other one here, and only the one that it has seen can be thrown away
    await two.keep("second, longer");
    await one.on(() => one.session.dropOther(others[0]));
    expect(await one.on(() => one.session.others())).toHaveLength(1);
    one.on(() => one.session.use(others[0].id));
    expect(await read(one)).toEqual(text("second, longer").files);
  });

  it("is dropped only as this tab knows it", async () => {
    const one = await signedIn("ann");
    await one.keep("both");
    const two = await signedIn("ann", "/library", one.storage);
    await two.on(() => two.session.read());
    await two.keep("newer");
    expect(await one.on(() => one.session.drop())).toBe(true);
    expect(await keys()).toEqual(["account", "edit ann"]);
    expect(await two.on(() => two.session.drop())).toBe(true);
    expect(await keys()).toEqual(["account"]);
  });

  it("of another tab is thrown away only in the state that the person saw", async () => {
    const one = await signedIn("ann");
    await one.keep("seen");
    const two = await signedIn("ann");
    const [seen] = await two.on(() => two.session.others());
    await one.keep("newer");
    expect(await two.on(() => two.session.dropOther(seen))).toBe("changed");
    const [now] = await two.on(() => two.session.others());
    expect(now.id).toBe(seen.id);
    vi.spyOn(IDBObjectStore.prototype, "delete").mockImplementationOnce(() => { throw new DOMException("disk", "UnknownError"); });
    expect(await two.on(() => two.session.dropOther(now))).toBe("stays");
    expect(await two.on(() => two.session.dropOther(now))).toBe("gone");
    expect(await keys()).toEqual(["account"]);
    // Somebody else did it already
    expect(await two.on(() => two.session.dropOther(now))).toBe("gone");
  });

  it("says when it could not be written, read back or dropped", async () => {
    const tab = await signedIn("ann");
    const put = vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(() => { throw new DOMException("full", "QuotaExceededError"); });
    expect(await tab.keep("1")).toBe("failed");
    put.mockImplementation(function (this: IDBObjectStore) { return this.count() as never; });
    expect(await tab.keep("1")).toBe("failed");
    put.mockRestore();
    expect(await tab.keep("1")).toBe("kept");
    vi.spyOn(IDBObjectStore.prototype, "delete").mockImplementation(() => { throw new DOMException("disk", "UnknownError"); });
    expect(await tab.on(() => tab.session.drop())).toBe(false);
  });

  it("is looked at again when the person comes back to the tab", async () => {
    const tab = await signedIn("ann");
    await tab.keep("1");
    const heard = vi.fn();
    const stop = tab.on(() => tab.session.watch(heard));
    await rows((store) => store.clear());
    document.dispatchEvent(new Event("visibilitychange"));
    await settled();
    expect(heard.mock.calls).toEqual([["removed"]]);
    stop();
    await tab.keep("2");
    await rows((store) => store.clear());
    document.dispatchEvent(new Event("visibilitychange"));
    await settled();
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it("goes with its item", async () => {
    const tab = await signedIn("ann");
    await tab.keep("1");
    await rows((store) => store.put({ savedAt: 1 }, "edit ann other 1"));
    const heard = vi.fn();
    const two = await signedIn("ann", "/library", tab.storage);
    await two.on(() => two.session.read());
    two.on(() => two.session.watch(heard));
    await tab.on(() => tab.drafts.dropDraftsOf("ann", "item"));
    await settled();
    expect(Object.keys(await rows())).toEqual(["account", "edit ann other 1"]);
    expect(heard.mock.calls).toEqual([["removed"]]);
  });
});

describe("files that wait for a sign-in", () => {
  const items = [{ kind: "skill", name: "a", description: "", files: text("dropped").files }] as never;
  const adopt = (tab: Awaited<ReturnType<typeof page>>) => tab.on(() => tab.session.adopt((found) => ({ baseVersion: 0, note: "", files: found[0].files })));
  async function dropped() {
    const tab = await openTab("/new");
    expect(await tab.on(() => tab.drafts.keepForSignIn(items))).toBe(true);
    return { ...tab, to: tab.on(() => tab.drafts.afterSignIn(tab.drafts.WAITING, false)) };
  }
  const later = (minutes: number) => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(Date.now() + minutes * 60_000); };

  it("become a draft of the account that the sign-in was for, once", async () => {
    const { to, drafts, on } = await dropped();
    expect(to).toMatch(/^\/new\?draft=\w{24}$/);
    // The same one goes on after a try that failed
    expect(on(() => drafts.afterSignIn("/library", true))).toBe(to);
    const tab = await signedIn("ann", to);
    expect(await adopt(tab)).toBe(true);
    expect((await tab.on(() => tab.session.read()))!.draft.files).toEqual(text("dropped").files);
    expect(await keys()).toEqual(["account", "edit ann"]);
    expect(await adopt(await signedIn("ann", to))).toBe(false);
    expect(await adopt(await signedIn("ann"))).toBe(false);
  });

  it("go when somebody signs in from another page", async () => {
    const { to } = await dropped();
    await signedIn("bob", "/library");
    expect(await rows()).toEqual({ account: "bob" });
    expect(await adopt(await signedIn("ann", to))).toBe(false);
  });

  it("go when the tab goes on to another page or another sign-in", async () => {
    const { storage } = await dropped();
    const way = await openTab("/signin", storage);
    await way.on(() => way.drafts.tidyDrafts(null));
    expect(await keys()).toHaveLength(1);
    const left = await openTab("/public", storage);
    await left.on(() => left.drafts.tidyDrafts(null));
    expect([await rows(), Object.keys(left.storage)]).toEqual([{}, []]);
    const next = await dropped();
    expect(next.on(() => next.drafts.afterSignIn("/library", false))).toBe("/library");
    expect(next.on(() => next.drafts.afterSignIn(next.drafts.WAITING, false))).toBe(next.drafts.WAITING);
  });

  it("come back to who goes back instead of signing in, once", async () => {
    const { storage } = await dropped();
    const fresh = await openTab("/new", storage);
    expect(await fresh.on(() => fresh.drafts.takeBack())).toBeNull();
    vi.stubGlobal("performance", { getEntriesByType: () => [{ type: "back_forward" }], now: () => 0 });
    const back = await openTab("/new", storage);
    expect(await back.on(() => back.drafts.takeBack())).toEqual({ items, left: { junk: [], rest: [] } });
    expect(await back.on(() => back.drafts.takeBack())).toBeNull();
    expect(await rows()).toEqual({});
  });

  it("are gone when the link of the mail is", async () => {
    const { to, storage, drafts } = await dropped();
    later(drafts.NEW_MINUTES + 1);
    const tab = await openTab(to, storage);
    expect(await adopt({ ...tab, session: tab.on(() => new tab.drafts.Session<EditDraft>("ann", "item")) } as never)).toBe(false);
    expect(await rows()).toEqual({});
    const late = await dropped();
    later(drafts.NEW_MINUTES + 1);
    vi.stubGlobal("performance", { getEntriesByType: () => [{ type: "reload" }], now: () => 0 });
    const back = await openTab("/new", { ...late.storage });
    expect(await back.on(() => back.drafts.takeBack())).toBeNull();
    await dropped();
    later(drafts.NEW_MINUTES + 1);
    const guest = await openTab("/public");
    await guest.on(() => guest.drafts.tidyDrafts(null));
    expect(await rows()).toEqual({});
  });
});

describe("a page without an account", () => {
  it("forgets the names of the drafts after a sign-out that it did not hear of", async () => {
    const ann = await signedIn("ann");
    await ann.keep("1");
    const guest = await openTab("/", ann.storage);
    await guest.on(() => guest.drafts.tidyDrafts(null));
    expect(Object.keys(guest.storage)).toHaveLength(1);
    await rows((store) => { store.clear(); store.put("", "account"); });
    await guest.on(() => guest.drafts.tidyDrafts(null));
    expect(Object.keys(guest.storage)).toEqual([]);
  });

  it("works where session storage is missing", async () => {
    const ann = await signedIn("ann");
    vi.stubGlobal("sessionStorage", undefined);
    expect(await ann.keep("1")).toBe("kept");
    expect(await ann.on(() => ann.drafts.keepForSignIn([]))).toBe(false);
    await ann.forget();
    expect(await rows()).toEqual({ account: "" });
  });
});
