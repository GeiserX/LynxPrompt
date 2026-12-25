import type { Page } from "@playwright/test";
import { draftKeys, expect, file, hold, KEPT, loseAnswer, mailLink, openMail, ORIGIN, skill, test, write } from "./journey";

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
  await expect(page.getByText("Version 2 was saved in the meantime")).toBeVisible();
  await expect(note).toHaveValue("Only a note");
  await expect(page.getByText(KEPT)).toBeVisible();
  await page.reload();
  await expect(note).toHaveValue("Only a note");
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
  await b.getByRole("button", { name: /^Throw it away/ }).click();
  await b.getByRole("dialog").getByRole("button", { name: "Throw it away" }).click();
  await expect(a.getByText("thrown away in another tab, so this is not kept")).toBeVisible();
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
  await page.getByRole("button", { name: "Throw them away" }).click();
  await expect(page.getByRole("dialog").getByRole("alert")).toContainText("did not let go of the draft");
  await expect(page).toHaveURL(address);
  await page.keyboard.press("Escape");
  await write(page, "More");
  await expect(page.getByText("This browser cannot keep a draft, so save before you leave.")).toBeVisible();
  await page.evaluate(() => (window as unknown as { mend: () => void }).mend());
  await page.getByRole("button", { name: "Discard" }).click();
  await page.getByRole("button", { name: "Throw them away" }).click();
  await expect(page).toHaveURL(`/c/${made.collectionId}/${made.id}`);
  expect(await draftKeys(page)).toEqual([]);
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
  await expect(page.getByText("The server has too much to do at the moment")).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL("/library");
  await page.goForward();
  await expect(text(page)).toHaveValue("The last words\n");
  // It was on its way, so nobody sends it again without a look
  await expect(page.getByText("It is not clear whether this was saved.")).toBeVisible();
  await expect(save(page)).toBeDisabled();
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
  await page.getByTestId("files").count();
  await text(page).fill("Mine\n");
  const post = await hold(page, /\/api\/v2\/items$/);
  await save(page).click();
  await post.arrived;
  post.go();
  await expect(page).toHaveURL(/saved=1/);
  await page.goBack();
  await expect(page.getByRole("heading", { name: "Or start from an example" })).toBeVisible();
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
  await expect(page.getByText("It is not clear whether the collection was made")).toBeVisible();
  await expect(page.getByLabel("Save in")).toHaveValue("");
  await expect(save(page)).toBeDisabled();
  await expect(page.getByRole("link", { name: /^Work/ })).toHaveAttribute("href", `/c/${other.id}`);
  expect(sent).toEqual([]);
  // The same after a reload
  await expect(page.getByText("Choose first where to save.")).toBeVisible();
  await expect.poll(() => draftKeys(page)).toHaveLength(1);
  await page.waitForTimeout(1_000);
  await page.reload();
  await expect(page.getByText("It is not clear whether the collection was made")).toBeVisible();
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
  await page.getByRole("button", { name: "Throw them away" }).click();
  await page.getByRole("button", { name: "Start with an instructions file" }).click();
  await expect(page.getByLabel("Save in")).not.toHaveValue("");
  await expect(save(page)).toBeEnabled();
});

test("files from before a sign-in go only to the sign-in that was started for them", async ({ person, visitor }) => {
  const page = await visitor();
  const drop = async () => {
    await page.goto("/new");
    await page.getByTestId("files").setInputFiles({ name: "AGENTS.md", mimeType: "text/markdown", buffer: Buffer.from("DROPPED\n") });
    await page.getByRole("button", { name: "Sign in and save" }).click();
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
