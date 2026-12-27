import type { Page } from "@playwright/test";
import { writeZip } from "../../packages/core/src";
import { draftKeys, expect, file, hold, KEPT, loseAnswer, mailLink, openMail, ORIGIN, signInAs, skill, test, write } from "./journey";

// What a person typed stays until it is saved or thrown away, and a page says that it is kept only when it is.

const busy = (seconds: number) => ({ status: 429, headers: { "Retry-After": `${seconds}` }, json: { error: "rate_limited", message: "Too many requests.", details: { retryAfterSeconds: seconds } } });
const text = (page: Page) => page.getByLabel("Text of AGENTS.md");
const save = (page: Page) => page.getByRole("button", { name: "Save", exact: true });
/** From here on the browser writes nothing. */
const breakStorage = (page: Page) => page.evaluate(() => {
  const real = IDBDatabase.prototype.transaction;
  Object.assign(window, { mend: () => { IDBDatabase.prototype.transaction = real; } });
  IDBDatabase.prototype.transaction = function (names, mode, options) {
    if (mode === "readwrite") throw new DOMException("No room", "QuotaExceededError");
    return real.call(this, names, mode, options);
  };
});

test("text that meets a newer version at once is there after a reload, also before the choice", async ({ person }) => {
  const { page, item, collection, save: elsewhere, files } = await person();
  const made = await item((await collection("Things")).id, skill("met", file("a.txt", "a\n")));
  await page.goto(`/c/${made.collectionId}/${made.id}/edit`);
  await page.getByRole("button", { name: "a.txt" }).click();
  await elsewhere(made, [], { deleted: ["a.txt"] });
  await write(page, "MINE");
  await page.keyboard.press("ControlOrMeta+s");
  await expect(page.getByRole("group", { name: "a.txt" })).toBeVisible();
  await page.reload();
  await page.getByLabel(/Keep mine/).check();
  await page.getByRole("button", { name: "Use these files" }).click();
  await page.getByRole("button", { name: "Save as version 3" }).click();
  await expect(page.getByText("Saved as version 3")).toBeVisible();
  expect((await files(made))["a.txt"]).toBe("a\nMINE");
});

test("a note stays when somebody else saved another version", async ({ person }) => {
  const { page, item, collection, save: elsewhere } = await person();
  const made = await item((await collection("Things")).id, skill("noted"));
  await page.goto(`/c/${made.collectionId}/${made.id}/edit`);
  const note = page.getByLabel("What did you change?");
  await note.fill("Only a note");
  await expect(page.getByText(KEPT)).toBeVisible();
  await elsewhere(made, [file("other.md", "x\n")]);
  await page.reload();
  await expect(page.getByText("Version 2 was saved while you were editing")).toBeVisible();
  await expect(note).toHaveValue("Only a note");
  await expect(page.getByText(KEPT)).toBeVisible();
  await page.reload();
  await expect(note).toHaveValue("Only a note");
});

test("a draft that its tab changed since is not thrown away unseen", async ({ person }) => {
  const { page: a, context, item, collection } = await person();
  const made = await item((await collection("Things")).id, skill("goes-on"));
  const address = `/c/${made.collectionId}/${made.id}/edit`;
  await a.goto(address);
  await write(a, "AAA");
  await expect(a.getByText(KEPT)).toBeVisible();
  const b = await context.newPage();
  await b.goto(address);
  await b.getByRole("button", { name: /^Discard the draft/ }).click();
  const kept = () => a.evaluate(() => new Promise<string>((done) => {
    const request = indexedDB.open("lynxprompt-drafts");
    request.onsuccess = () => {
      const rows = request.result.transaction("drafts").objectStore("drafts").getAll();
      rows.onsuccess = () => { request.result.close(); done(rows.result.flatMap((row) => row?.files ?? []).map((f: { data: Uint8Array }) => new TextDecoder().decode(f.data)).join()); };
    };
  }));
  await write(a, "BBB");
  await expect.poll(kept).toContain("AAABBB");
  const sure = b.getByRole("dialog").getByRole("button", { name: "Discard", exact: true });
  await sure.click();
  await expect(b.getByRole("dialog").getByRole("alert")).toContainText("The other tab changed this draft after you opened the page");
  expect(await kept()).toContain("AAABBB");
  await sure.click();
  await expect(b.getByRole("button", { name: /^Discard the draft/ })).toHaveCount(0);
  expect(await draftKeys(b)).toEqual([]);
});

test("a draft that another tab threw away is not called kept any more", async ({ person }) => {
  const { page: a, context, item, collection } = await person();
  const made = await item((await collection("Things")).id, skill("thrown"));
  const address = `/c/${made.collectionId}/${made.id}/edit`;
  await a.goto(address);
  await write(a, "AAA");
  await expect(a.getByText(KEPT)).toBeVisible();
  const b = await context.newPage();
  await b.goto(address);
  await b.getByRole("button", { name: /^Discard the draft/ }).click();
  await b.getByRole("dialog").getByRole("button", { name: "Discard", exact: true }).click();
  await expect(a.getByText("discarded in another tab, so your changes are not kept")).toBeVisible();
  await expect(a.getByText(KEPT)).toHaveCount(0);
  // Leaving asks now
  let asked = "";
  a.once("dialog", (dialog) => { asked = dialog.type(); void dialog.dismiss(); });
  await a.evaluate(() => { location.href = "/library"; }).catch(() => {});
  await expect.poll(() => asked).toBe("beforeunload");
  // And with the next change it is kept again
  await write(a, "BBB");
  await expect(a.getByText(KEPT)).toBeVisible();
  await a.reload();
  await expect(a.locator(".cm-content")).toContainText("AAABBB");
});

test("a browser that does not let go of a draft or cannot keep one says so", async ({ person }) => {
  const { page, item, collection } = await person();
  const made = await item((await collection("Things")).id, skill("stuck"));
  const address = `/c/${made.collectionId}/${made.id}/edit`;
  await page.goto(address);
  await write(page, "Stays");
  await expect(page.getByText(KEPT)).toBeVisible();
  await breakStorage(page);
  await page.getByRole("button", { name: "Discard" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Discard changes" }).click();
  await expect(page.getByRole("dialog").getByRole("alert")).toContainText("could not delete the draft");
  await expect(page).toHaveURL(address);
  await page.keyboard.press("Escape");
  await write(page, "More");
  await expect(page.getByText("This browser cannot keep a draft, so save before you leave.")).toBeVisible();
  await page.evaluate(() => (window as unknown as { mend: () => void }).mend());
  await page.getByRole("button", { name: "Discard" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Discard changes" }).click();
  await expect(page).toHaveURL(`/c/${made.collectionId}/${made.id}`);
  expect(await draftKeys(page)).toEqual([]);
});

/** From here on the browser deletes nothing, until `mend`. */
const holdOn = (page: Page) => page.evaluate(() => {
  const real = IDBObjectStore.prototype.delete;
  Object.assign(window, { mend: () => { IDBObjectStore.prototype.delete = real; } });
  IDBObjectStore.prototype.delete = function (key) { queueMicrotask(() => { try { this.transaction.abort(); } catch { /* The delete before this one did it */ } }); return real.call(this, key); };
});
/** The browser deletes again, and the person comes back to the tab. */
const letGo = (page: Page) => page.evaluate(() => { (window as unknown as { mend: () => void }).mend(); document.dispatchEvent(new Event("visibilitychange")); });
const STAYS = "This browser could not delete your last draft, so it can come back when you load this page again.";

test("a draft that stays although everything was taken back is told, and goes with the next try", async ({ person }) => {
  const { page, item, collection } = await person();
  const made = await item((await collection("Things")).id, skill("taken-back"));
  await page.goto(`/c/${made.collectionId}/${made.id}/edit`);
  await write(page, "Not wanted");
  await expect(page.getByText(KEPT)).toBeVisible();
  await holdOn(page);
  await page.getByRole("button", { name: "Undo changes" }).click();
  await expect(page.getByText(`No changes yet. ${STAYS}`)).toBeVisible();
  expect(await draftKeys(page)).toHaveLength(1);
  await letGo(page);
  await expect(page.getByText(STAYS)).toHaveCount(0);
  await expect(page.getByText("No changes yet.")).toBeVisible();
  expect(await draftKeys(page)).toEqual([]);

  // The same after a save of several new items, where no item is left on the page
  await page.goto("/new");
  await page.getByTestId("files").setInputFiles(["one", "two"].map((name) => ({ name: `${name}.zip`, mimeType: "application/zip", buffer: Buffer.from(writeZip(skill(name))) })));
  await expect(page.getByText(KEPT)).toBeVisible();
  await holdOn(page);
  await page.getByRole("button", { name: "Save 2 items" }).click();
  await expect(page.getByText("2 items saved")).toBeVisible();
  await expect(page.getByText(STAYS)).toBeVisible();
  await letGo(page);
  await expect(page.getByText(STAYS)).toHaveCount(0);
  expect((await draftKeys(page)).filter((key) => key.startsWith("edit "))).toEqual([]);
});

test("new items come back after the page was left, before a save and in the middle of one", async ({ person }) => {
  const { page, collection } = await person();
  const place = await collection("Things");
  page.on("dialog", (dialog) => void dialog.accept());
  await page.goto("/library");
  await page.goto("/new");
  await page.getByRole("button", { name: "Start with an instructions file" }).click();
  await text(page).fill("Typed by hand\n");
  await page.getByLabel("Save in").selectOption({ label: "Things" });
  await expect(page.getByText(KEPT)).toBeVisible();
  await page.reload();
  await expect(page.getByText("Your draft is back")).toBeVisible();
  await expect(text(page)).toHaveValue("Typed by hand\n");
  await expect(page.getByLabel("Save in")).toHaveValue(place.id);

  // Typed and saved at once, while the server is busy
  await page.route(/\/api\/v2\/items$/, (route) => (route.request().method() === "POST" ? route.fulfill(busy(30)) : route.fallback()));
  await text(page).fill("The last words\n");
  await save(page).click();
  await expect(page.getByText("The server is busy")).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL("/library");
  await page.goForward();
  await expect(text(page)).toHaveValue("The last words\n");
  // It was on its way, so nobody sends it again without a look
  await expect(page.getByText("It is not clear whether this was saved.")).toBeVisible();
  await expect(save(page)).toBeDisabled();
  // So no text calls it unsaved
  await expect(page.getByText("Your draft is back")).toBeVisible();
  await expect(page.getByText(/not saved yet/)).toHaveCount(0);
  await page.getByRole("button", { name: "Start over", exact: true }).click();
  await expect(page.getByText("1 item below may already be saved.")).toBeVisible();
  await page.getByRole("button", { name: "Cancel" }).click();
  await page.unrouteAll();
  await page.getByRole("button", { name: /It is not there/ }).click();
  await save(page).click();
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  expect(await draftKeys(page)).toEqual([]);
});

test("what was saved before the page was left does not come back", async ({ person }) => {
  const { page, collection } = await person();
  const place = await collection("Things");
  page.on("dialog", (dialog) => void dialog.accept());
  await page.goto(`/new?collection=${place.id}`);
  await page.getByRole("button", { name: "Start with an instructions file" }).click();
  await text(page).fill("Mine\n");
  const post = await hold(page, /\/api\/v2\/items$/);
  await save(page).click();
  await post.arrived;
  post.go();
  await expect(page).toHaveURL(/saved=1/);
  await page.goBack();
  await expect(page.getByRole("heading", { name: "Or write or paste a text" })).toBeVisible();
  await expect(page.getByText("Your draft is back")).toHaveCount(0);
});

test("a collection whose answer got lost is chosen by the person, never by its name", async ({ person }) => {
  const { page, collection } = await person();
  await page.goto("/new");
  await page.getByRole("button", { name: "Start with an instructions file" }).click();
  await page.getByLabel("Save in").selectOption({ label: "A new collection…" });
  await page.getByLabel("Name of the collection").fill("Work");
  // Another one with this name, made since the page was opened. The own one was never made
  const other = await collection("Work");
  const sent: string[] = [];
  page.on("request", (r) => { if (r.method() === "POST" && r.url().endsWith("/api/v2/items")) sent.push(r.url()); });
  await page.route(/\/api\/v2\/collections$/, (route) => (route.request().method() === "POST" ? route.abort() : route.fallback()), { times: 1 });
  await save(page).click();
  await expect(page.getByText("It is not clear whether the collection was created")).toBeVisible();
  await expect(page.getByLabel("Save in")).toHaveValue("");
  await expect(save(page)).toBeDisabled();
  await expect(page.getByRole("link", { name: /^Work/ })).toHaveAttribute("href", `/c/${other.id}`);
  expect(sent).toEqual([]);
  // The same after a reload
  await expect(page.getByText("Choose where to save first.")).toBeVisible();
  await expect.poll(() => draftKeys(page)).toHaveLength(1);
  await page.waitForTimeout(1_000);
  await page.reload();
  await expect(page.getByText("It is not clear whether the collection was created")).toBeVisible();
  await expect(page.getByLabel("Save in")).toHaveValue("");
  await page.getByLabel("Save in").selectOption({ label: "Personal" });
  await save(page).click();
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  const { data } = await (await page.request.get(`/api/v2/items?collection=${other.id}`)).json();
  expect(data).toEqual([]);

  // Its answer got lost, but it was made: it is offered, not taken
  await page.goto("/new");
  await page.getByRole("button", { name: "Start with an instructions file" }).click();
  await page.getByLabel("Save in").selectOption({ label: "A new collection…" });
  await page.getByLabel("Name of the collection").fill("Really made");
  await loseAnswer(page, /\/api\/v2\/collections$/);
  await save(page).click();
  await expect(page.getByRole("link", { name: /^Really made/ })).toBeVisible();
  await expect(save(page)).toBeDisabled();
  // To start over is a way out of it
  await page.getByRole("button", { name: "Start over" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Discard them" }).click();
  await page.getByRole("button", { name: "Start with an instructions file" }).click();
  await expect(page.getByLabel("Save in")).not.toHaveValue("");
  await expect(save(page)).toBeEnabled();
});

test("files from before a sign-in go only to the sign-in that was started for them", async ({ person, visitor }) => {
  const page = await visitor();
  const drop = async () => {
    await page.goto("/new");
    await page.getByTestId("files").setInputFiles({ name: "AGENTS.md", mimeType: "text/markdown", buffer: Buffer.from("DROPPED\n") });
    await page.getByRole("button", { name: "Sign in to save" }).click();
    await expect(page.getByLabel("Email")).toBeVisible();
  };
  await drop();
  // The name of the files is in no address yet, so nobody finds it in the history
  expect(new URL(page.url()).searchParams.get("to")).toBe("/new?draft");
  const [waiting] = await draftKeys(page);
  const name = waiting.split(" ")[1];

  // Somebody else signs in with this browser, from another page
  const bob = await person("bob");
  await page.context().addCookies(await bob.context.cookies());
  const other = await page.context().newPage();
  await other.goto("/library");
  await expect.poll(() => draftKeys(other)).toEqual([]);
  for (const to of [`/new?draft=${name}`, `/signin?to=${encodeURIComponent(`/new?draft=${name}`)}`, "/signin?to=%2Fnew%3Fdraft"]) {
    await other.goto(to);
    await expect(other.getByText("DROPPED")).toHaveCount(0);
    await expect(other.getByRole("heading", { name: "One item to save" })).toHaveCount(0);
  }
  await page.context().clearCookies();

  // The person signs in, and opens the mail in another tab
  await drop();
  await page.getByLabel("Email").fill("newtab@example.com");
  await page.getByRole("button", { name: "Send me a sign-in link" }).click();
  await expect(page).toHaveURL("/signin?sent=1");
  expect(await mailLink("newtab@example.com")).toContain("newtab");
  // Whoever asks for a mail in another tab does not learn the name of the files, although Auth.js still knows where the last mail leads
  const asks = await page.context().newPage();
  await asks.goto("/signin?again=1");
  expect(await asks.content()).not.toContain((await draftKeys(page))[0].split(" ")[1]);
  await asks.close();
  const fresh = await page.context().newPage();
  await openMail(fresh, "newtab@example.com");
  await expect(fresh.getByRole("heading", { name: "One item to save" })).toBeVisible();
  await expect(fresh).toHaveURL("/new");
  // It is a draft of this account now, and comes back after a reload
  await fresh.reload();
  await expect(fresh.getByRole("heading", { name: "One item to save" })).toBeVisible();

  // After the sign-out nothing about it stays
  await fresh.getByText("Account", { exact: true }).click();
  await fresh.getByRole("button", { name: "Sign out", exact: true }).click();
  await fresh.getByRole("button", { name: "Sign out and lose them" }).click();
  await expect(fresh).toHaveURL(`${ORIGIN}/`);
  expect(await draftKeys(fresh)).toEqual([]);
  for (const tab of [fresh, page]) expect(Object.keys(await tab.evaluate(() => ({ ...sessionStorage }))).filter((key) => key.startsWith("draft") || key.startsWith("waits"))).toEqual([]);
});

test("files that wait for a sign-in come back to who dropped them, and to nobody after that", async ({ visitor }) => {
  const page = await visitor();
  page.on("dialog", (dialog) => void dialog.accept());
  const dropped = page.getByRole("heading", { name: "One item to save" });
  const waiting = async () => (await draftKeys(page)).filter((key) => key.startsWith("new "));
  const drop = async () => {
    await page.goto("/new");
    await page.getByTestId("files").setInputFiles({ name: "AGENTS.md", mimeType: "text/markdown", buffer: Buffer.from("DROPPED\n") });
    await page.getByRole("button", { name: "Sign in to save" }).click();
    await expect(page.getByLabel("Email")).toBeVisible();
  };
  const theFile = async () => {
    await page.getByText("Look at the files").click();
    await page.locator("summary", { hasText: "AGENTS.md" }).click();
    await expect(page.getByText("DROPPED")).toBeVisible();
  };
  const signIn = async (email: string) => {
    await page.getByLabel("Email").fill(email);
    await page.getByRole("button", { name: "Send me a sign-in link" }).click();
    await expect(page).toHaveURL("/signin?sent=1");
    await openMail(page, email);
  };

  // Back to the page of the drop: the files are in it again, and can go to the sign-in once more
  await drop();
  await page.goBack();
  await expect(dropped).toBeVisible();
  await theFile();
  await expect.poll(waiting).toEqual([]);
  await page.getByRole("button", { name: "Sign in to save" }).click();
  await expect(page.getByLabel("Email")).toBeVisible();
  // A reload, and a look at what one agrees to, change nothing
  await page.reload();
  await page.goto("/privacy");
  await page.goBack();
  await signIn("back@example.com");
  await expect(dropped).toBeVisible();
  await theFile();
  await expect.poll(waiting).toEqual([]);

  // Whoever leaves the sign-in gives them up, and the next person in this tab finds nothing
  await page.context().clearCookies();
  for (const [leave, next] of [["/", "/signin?error=Verification"], ["/public", "/signin?again=1"], ["/new", "/signin?to=%2Fnew%3Fdraft"]]) {
    await drop();
    await expect.poll(waiting).toHaveLength(1);
    await page.goto(leave);
    await expect.poll(waiting).toEqual([]);
    await page.goto(next);
    await signIn("next@example.com");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(dropped).toHaveCount(0);
    await expect(page.getByText("The files are no longer here")).toHaveCount(next.includes("draft") ? 1 : 0);
    await page.context().clearCookies();
  }
});

test("a batch that was saved does not come back as unclear", async ({ person }) => {
  const { page } = await person();
  page.on("dialog", (dialog) => void dialog.accept());
  await page.goto("/new");
  await page.getByTestId("files").setInputFiles(["one", "two"].map((name) => ({ name: `${name}.zip`, mimeType: "application/zip", buffer: Buffer.from(writeZip(skill(name))) })));
  await expect(page.getByRole("heading", { name: "2 items to save" })).toBeVisible();
  // The page goes before the browser has let go of the draft
  await page.evaluate(() => { IDBObjectStore.prototype.delete = function () { return this.count() as unknown as IDBRequest<undefined>; }; });
  await page.getByRole("button", { name: "Save 2 items" }).click();
  await expect(page.getByText("2 items saved")).toBeVisible();
  await page.reload();
  await expect(page.getByTestId("files")).toHaveCount(1);
  await page.waitForTimeout(500);
  await expect(page.getByText("It is not clear whether this was saved")).toHaveCount(0);
});

test("the question about a lost collection is over with the batch that it was about", async ({ person }) => {
  const { page } = await person();
  const start = page.getByRole("button", { name: "Start with an instructions file" });
  const lost = page.getByText("It is not clear whether the collection was created");
  await page.goto("/new");
  await page.getByTestId("files").setInputFiles(["one", "two"].map((name) => ({ name: `${name}.zip`, mimeType: "application/zip", buffer: Buffer.from(writeZip(skill(name))) })));
  await page.getByLabel("Save in").selectOption({ label: "A new collection…" });
  await page.getByLabel("Name of the collection").fill("Work");
  await page.route(/\/api\/v2\/collections$/, (route) => (route.request().method() === "POST" ? route.abort() : route.fallback()), { times: 1 });
  const submit = () => page.getByRole("button", { name: "Save 2 items" }).click();
  await submit();
  await expect(lost).toBeVisible();
  await page.getByLabel("Save in").selectOption({ label: "Personal" });
  await submit();
  await expect(page.getByText("2 items saved")).toBeVisible();
  await page.getByRole("button", { name: "Add more" }).click();
  await start.click();
  await expect(page.getByRole("heading", { name: "One item to save" })).toBeVisible();
  await expect(lost).toHaveCount(0);
});

test("a deleted item takes its draft along in every tab", async ({ person }) => {
  const alice = await person("alice");
  const made = await alice.item((await alice.collection("Things")).id, skill("goes"));
  const editor = alice.page;
  await editor.goto(`/c/${made.collectionId}/${made.id}/edit`);
  await write(editor, "typed");
  await expect(editor.getByText(KEPT)).toBeVisible();
  const other = await alice.context.newPage();
  await other.goto(`/c/${made.collectionId}/${made.id}`);
  await other.getByRole("button", { name: "Delete", exact: true }).click();
  await other.getByRole("button", { name: "Delete the item" }).click();
  await expect(other.getByText("Nothing in here yet")).toBeVisible();
  await expect(editor.getByText(KEPT)).toHaveCount(0);
});

test("a draft of a deleted item does not take away the text of the tab, which becomes a new item", async ({ person }) => {
  const { page, context, item, collection, files } = await person();
  const made = await item((await collection("Things")).id, skill("gone", file("a.md", "a\n")));
  const address = `/c/${made.collectionId}/${made.id}`;
  const other = await context.newPage();
  await other.goto(`${address}/edit`);
  await write(other, "OTHER");
  await expect(other.getByText(KEPT)).toBeVisible();
  await page.goto(`${address}/edit`);
  await write(page, "MINE");
  await expect(page.getByText(KEPT)).toBeVisible();
  await other.goto(address);
  await other.getByRole("button", { name: "Delete", exact: true }).click();
  await other.getByRole("button", { name: "Delete the item" }).click();
  await expect(other.getByText("The item was deleted")).toBeVisible();
  await page.getByRole("button", { name: /^Open this draft/ }).click();
  await expect(page.getByText("This item no longer exists")).toBeVisible();
  await expect(page.locator(".cm-content")).toContainText("MINE");
  await page.getByRole("button", { name: "Make a new item of them" }).click();
  await expect(page).toHaveURL("/new");
  await expect(page.getByText("Your draft is back")).toBeVisible();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page).toHaveURL(/saved=1/);
  const saved = await files({ id: new URL(page.url()).pathname.split("/").pop()! });
  expect([saved["SKILL.md"].includes("MINE"), saved["a.md"]]).toEqual([true, "a\n"]);
});

test("a sign-out counts the drafts of its own account", async ({ person }) => {
  const [alice, bob] = [await person("alice"), await person("bob")];
  const other = alice.page;
  await other.goto("/library");
  await signInAs(alice, bob);
  const his = await alice.context.newPage();
  await his.goto("/new");
  await his.getByRole("button", { name: "Start with an instructions file" }).click();
  await expect(his.getByText(KEPT)).toBeVisible();
  await other.getByText("Account", { exact: true }).click();
  await other.locator("details.menu").getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(other.getByText(`${bob.email} is signed in here now`)).toBeVisible();
  await expect(other.getByRole("heading", { name: "Sign out and lose your drafts?" })).toHaveCount(0);
});
