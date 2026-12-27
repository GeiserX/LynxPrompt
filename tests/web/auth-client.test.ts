import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { newBrowser, openTab, rows, server, told } from "./tabs";

beforeEach(newBrowser);
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); document.body.innerHTML = ""; });

/** A page of this account with one draft. The account is read from the page, as the layout writes it. */
async function page(account: string) {
  server.signedIn = account;
  document.body.innerHTML = `<main data-account="${account}"></main>`;
  const tab = await openTab();
  await tab.on(() => tab.drafts.tidyDrafts(account));
  await tab.on(() => new tab.drafts.Session(account, "item").keep({ of: account }));
  server.asked.length = 0;
  told.length = 0;
  const went = () => (tab.location.assign as ReturnType<typeof vi.fn>).mock.calls.flat();
  return { ...tab, went, out: () => tab.on(tab.auth.signOut), everywhere: () => tab.on(tab.auth.signOutEverywhere), remove: () => tab.on(() => tab.auth.deleteAccount("ann")) };
}
const kept = async () => Object.keys(await rows()).filter((key) => key.startsWith("edit")).map((key) => key.split(" ")[1]);
const OUT = "/api/auth/signout";
const SESSION = "/api/auth/session";
const failsOnce = () => vi.spyOn(IDBObjectStore.prototype, "clear").mockImplementationOnce(() => { throw new DOMException("disk", "UnknownError"); });

describe("the end of a session", () => {
  it.each([["out", "/"], ["everywhere", "/signin"], ["remove", "/"]] as const)("%s takes the drafts away and leaves the page", async (how, to) => {
    const ann = await page("ann");
    await ann[how]();
    expect([server.signedIn, await rows(), ann.went()]).toEqual([null, { account: "" }, [to]]);
  });

  it("does nothing to the drafts when the server was not reached", async () => {
    const ann = await page("ann");
    server.down.add(OUT);
    await expect(ann.out()).rejects.toMatchObject({ code: "offline" });
    expect([server.signedIn, await kept(), ann.went(), told]).toEqual(["ann", ["ann"], [], []]);
    server.down.clear();
    await ann.out();
    expect(await rows()).toEqual({ account: "" });
  });

  it("takes the drafts away although the answer to the sign-out got lost", async () => {
    const ann = await page("ann");
    server.lost.add(OUT);
    await ann.out();
    expect([await rows(), ann.went()]).toEqual([{ account: "" }, ["/"]]);
  });

  it.each([["everywhere", "/api/v2/me/sessions", "other browsers"], ["remove", "/api/v2/me/delete", "account was deleted"]] as const)("%s is never called done when its answer got lost, also when this session is over", async (how, address, about) => {
    const ann = await page("ann");
    // It did not reach the server, and the session ended by itself
    server.down.add(address);
    server.signedIn = null;
    const unclear = { code: "unclear", message: expect.stringMatching(new RegExp(`not clear whether .*${about}`)) };
    await expect(ann[how]()).rejects.toMatchObject(unclear);
    expect([await rows(), ann.went()]).toEqual([{ account: "" }, []]);
    await expect(ann[how]()).rejects.toMatchObject(unclear);
    expect(ann.went()).toEqual([]);
    // Once the person has signed in again it can be done
    server.down.clear();
    server.signedIn = "ann";
    await ann[how]();
    expect([server.signedIn, ann.went().length]).toEqual([null, 1]);
  });

  it("does not forget the doubt while the browser does not let go of the drafts", async () => {
    const ann = await page("ann");
    server.lost.add("/api/v2/me/delete");
    failsOnce();
    await expect(ann.remove()).rejects.toMatchObject({ code: "drafts_left" });
    await expect(ann.remove()).rejects.toMatchObject({ code: "unclear" });
    expect([await rows(), ann.went()]).toEqual([{ account: "" }, []]);
  });

  it.each([["out", "offline"], ["everywhere", "unclear"], ["remove", "unclear"]] as const)("%s takes the drafts away with the second try when nothing was heard of the first", async (how, code) => {
    const ann = await page("ann");
    for (const address of [OUT, "/api/v2/me/sessions", "/api/v2/me/delete"]) server.lost.add(address);
    server.down.add(SESSION);
    await expect(ann[how]()).rejects.toMatchObject({ code });
    expect([server.signedIn, await kept(), ann.went()]).toEqual([null, ["ann"], []]);
    server.lost.clear();
    server.down.clear();
    if (how === "out") await ann.out();
    else await expect(ann[how]()).rejects.toMatchObject({ code });
    expect([await rows(), ann.went()]).toEqual([{ account: "" }, how === "out" ? ["/"] : []]);
  });

  it.each([
    ["out", "/api/auth/csrf", "offline", "ann"], ["out", OUT, "offline", "ann"], ["out", SESSION, "offline", null],
    ["everywhere", SESSION, "offline", null], ["remove", SESSION, "offline", null],
  ] as const)("%s does not wait without end for %s", async (how, address, code, signedIn) => {
    const ann = await page("ann");
    server.silent.add(address);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      let end: unknown = "waits";
      void ann[how]().catch((problem) => { end = problem.code; });
      await vi.waitFor(() => expect(server.asked.some((asked) => asked.endsWith(address))).toBe(true));
      await vi.advanceTimersByTimeAsync(80_000);
      expect(end).toBe("waits");
      await vi.advanceTimersByTimeAsync(20_000);
      expect([end, server.signedIn, await kept(), ann.went()]).toEqual([code, signedIn, ["ann"], []]);
    } finally { vi.useRealTimers(); }
  });
  it("says that another account is signed in also when the server does not say which one", async () => {
    const ann = await page("ann");
    server.signedIn = "bob";
    server.silent.add("/api/v2/me");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      let end: unknown = "waits";
      void ann.out().catch((problem) => { end = problem.code; });
      await vi.waitFor(() => expect(server.asked).toContain("GET /api/v2/me"));
      await vi.advanceTimersByTimeAsync(100_000);
      expect(end).toBe("other_account");
    } finally { vi.useRealTimers(); }
  });

  it("does so too when only the question about the session got lost", async () => {
    const ann = await page("ann");
    server.down.add(SESSION);
    await expect(ann.everywhere()).rejects.toMatchObject({ code: "offline" });
    server.down.clear();
    await ann.everywhere();
    expect([await rows(), ann.went()]).toEqual([{ account: "" }, ["/signin"]]);
  });

  it("deletes nothing of another account that is signed in by then", async () => {
    const ann = await page("ann");
    server.lost.add(OUT);
    server.down.add(SESSION);
    await expect(ann.out()).rejects.toMatchObject({ code: "offline" });
    server.lost.clear();
    server.down.clear();
    await page("bob");
    document.body.innerHTML = '<main data-account="ann"></main>';
    await expect(ann.out()).rejects.toMatchObject({ code: "other_account", message: expect.stringContaining("bob@example.com") });
    expect([server.signedIn, await kept(), ann.went(), told]).toEqual(["bob", ["bob"], [], []]);
  });

  it("keeps the drafts of somebody who signs in while the clean-up is on its way", async () => {
    const ann = await page("ann");
    failsOnce();
    await expect(ann.out()).rejects.toMatchObject({ code: "drafts_left" });
    await page("bob");
    document.body.innerHTML = '<main data-account="ann"></main>';
    await expect(ann.out()).rejects.toMatchObject({ code: "other_account" });
    expect([server.signedIn, await kept(), ann.went(), told]).toEqual(["bob", ["bob"], [], []]);
  });

  it("ends the session of a person who signed in again after a clean-up that failed", async () => {
    const ann = await page("ann");
    failsOnce();
    await expect(ann.out()).rejects.toMatchObject({ code: "drafts_left" });
    server.signedIn = "ann";
    await ann.out();
    expect([server.signedIn, await rows(), ann.went()]).toEqual([null, { account: "" }, ["/"]]);
  });

  it("does not take a question without an answer for a session that is over", async () => {
    const ann = await page("ann");
    failsOnce();
    await expect(ann.out()).rejects.toMatchObject({ code: "drafts_left" });
    server.signedIn = "ann";
    server.down.add(SESSION);
    await expect(ann.out()).rejects.toMatchObject({ code: "offline" });
    expect([server.signedIn, await kept(), ann.went()]).toEqual(["ann", ["ann"], []]);
  });

  it("ends a new session too when the browser brings the old page back", async () => {
    const ann = await page("ann");
    await ann.out();
    server.signedIn = "ann";
    await ann.out();
    expect([server.signedIn, ann.went()]).toEqual([null, ["/", "/"]]);
  });

  it("says that the drafts may still be here, and tries only that again", async () => {
    const ann = await page("ann");
    failsOnce();
    await expect(ann.out()).rejects.toMatchObject({ code: "drafts_left", message: expect.stringMatching(/^You are signed out, but .* drafts/) });
    expect([server.signedIn, await kept(), ann.went(), told]).toEqual([null, ["ann"], [], []]);
    server.asked.length = 0;
    await ann.out();
    expect([server.asked, await rows(), ann.went(), told]).toEqual([[`GET ${SESSION}`], { account: "" }, ["/"], ["*"]]);
  });

  it("is not taken for another step: an account is deleted only when the server did it", async () => {
    const ann = await page("ann");
    failsOnce();
    await expect(ann.out()).rejects.toMatchObject({ code: "drafts_left" });
    await expect(ann.remove()).rejects.toMatchObject({ code: "invalid_credential" });
    expect(ann.went()).toEqual([]);
  });

  it("is a session that is over also when the server says nothing about it", async () => {
    const ann = await page("ann");
    const { fetch } = globalThis;
    vi.stubGlobal("fetch", (address: string, more: object) => (address === SESSION ? Promise.resolve(Response.json(null)) : fetch(address, more)));
    await ann.out();
    expect(await rows()).toEqual({ account: "" });
  });

  it("is no success when the session was over before", async () => {
    const ann = await page("ann");
    server.signedIn = null;
    await expect(ann.remove()).rejects.toMatchObject({ code: "invalid_credential" });
    expect([await kept(), ann.went()]).toEqual([["ann"], []]);
  });

  it("believes the session and not the answer", async () => {
    const ann = await page("ann");
    server.before = async (address) => { if (address === OUT) server.signedIn = "ann"; };
    await expect(ann.out()).rejects.toMatchObject({ code: "still_signed_in" });
    expect([await kept(), ann.went()]).toEqual([["ann"], []]);
  });

  it("does nothing on a page that names no account, because the server refuses it", async () => {
    const ann = await page("ann");
    document.body.innerHTML = "";
    await expect(ann.everywhere()).rejects.toMatchObject({ code: "invalid_request" });
    expect([server.signedIn, await kept(), ann.went()]).toEqual(["ann", ["ann"], []]);
  });

  it("passes on what is no answer of the server", async () => {
    const ann = await page("ann");
    vi.spyOn(JSON, "stringify").mockImplementationOnce(() => { throw new TypeError("broken"); });
    await expect(ann.remove()).rejects.toThrow("broken");
    expect(await kept()).toEqual(["ann"]);
  });
});

describe("what the next page is told", () => {
  it.each([["out", "out"], ["everywhere", "everywhere"], ["remove", "delete"]] as const)("%s", async (how, said) => {
    const ann = await page("ann");
    await ann[how]();
    expect(ann.on(() => [ann.auth.take("ended"), ann.auth.take("ended")])).toEqual([said, null]);
  });
  it.each([["out", "offline"], ["everywhere", "unclear"], ["remove", "unclear"]] as const)("nothing when it is not clear: %s", async (how, code) => {
    const ann = await page("ann");
    for (const address of [OUT, "/api/v2/me/sessions", "/api/v2/me/delete"]) server.down.add(address);
    if (how !== "out") server.signedIn = null;
    await expect(ann[how]()).rejects.toMatchObject({ code });
    expect(ann.on(() => ann.auth.take("ended"))).toBeNull();
  });
  it("the address that the mail went to, and none when no mail went out", async () => {
    const tab = await openTab("/signin");
    const answers = ["error?error=EmailSignin", "verify-request?provider=email&type=email"];
    vi.stubGlobal("fetch", async (address: string) => Response.json(address.endsWith("csrf") ? { csrfToken: "t" } : { url: `https://example.com/api/auth/${answers.shift()}` }));
    // The form that comes back gets what was typed
    for (const [said, typed] of [[null, "ann@example.com"], ["ann@example.com", null]]) {
      await tab.on(() => tab.auth.startSignIn("email", "/library", false, { email: "ann@example.com" }));
      expect(tab.on(() => [tab.auth.take("mailed"), tab.auth.take("typed")])).toEqual([said, typed]);
    }
  });
});

describe("the start of a sign-in", () => {
  it("leads on to where the server says", async () => {
    const tab = await openTab("/signin");
    await tab.on(() => tab.auth.startSignIn("github", "/library", false));
    expect(tab.location.assign).toHaveBeenCalledWith("/provider/github");
  });
  it("says so when the server gives no address", async () => {
    const tab = await openTab("/signin");
    vi.stubGlobal("fetch", async () => Response.json({}));
    await expect(tab.on(() => tab.auth.startSignIn("email", "/library", false, { email: "ann@example.com" }))).rejects.toMatchObject({ code: "offline" });
    expect(tab.location.assign).not.toHaveBeenCalled();
  });
});
