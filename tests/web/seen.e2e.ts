import type { Page } from "@playwright/test";
import { writeZip } from "../../packages/core/src";
import { accessible, asPage, database, expect, file, hold, KEPT, ORIGIN, PORT, signInAs, skill, test, write } from "./journey";

// A page acts for the account it was made for, and publishes only what the person has seen.

const KEY = `AKIA${"A".repeat(16)}`;
const LOOKED = "I looked at the files, and everyone may read them";
const ask = (page: Page) => page.getByRole("group", { name: "This may contain a password or key" });
const patch = async (page: Page, path: string, data: object) => {
  const answer = await page.request.patch(`/api/v2${path}`, { headers: await asPage(page), data });
  expect(answer.ok(), await answer.text()).toBe(true);
};
const detail = async (page: Page, id: string) => (await page.request.get(`/api/v2/items/${id}`)).json();

test("a page of one account does nothing in another one", async ({ person }) => {
  const [alice, bob] = [await person("alice"), await person("bob")];
  const made = await alice.item((await alice.collection("Hers")).id, skill("hers"));
  const fresh = alice.page;
  await fresh.goto("/new");
  await fresh.getByRole("button", { name: "Start with an instructions file" }).click();
  await fresh.getByLabel("Text of AGENTS.md").fill("ALICE_ONLY\n");
  await fresh.getByLabel("Save in").selectOption({ label: "A new collection…" });
  await fresh.getByLabel("Name of the collection").fill("Alice’s plans");
  const [editor, settings] = [await alice.context.newPage(), await alice.context.newPage()];
  await editor.goto(`/c/${made.collectionId}/${made.id}/edit`);
  await write(editor, "ALICE_ONLY");
  await expect(editor.getByText(KEPT)).toBeVisible();
  await settings.goto("/settings");

  await signInAs(alice, bob);
  const said = new RegExp(`${bob.email} is signed in here now, and this page belongs to another account`);
  await fresh.getByRole("button", { name: "Save", exact: true }).click();
  await expect(fresh.getByText(said)).toBeVisible();
  await expect(fresh.getByLabel("Text of AGENTS.md")).toHaveValue("ALICE_ONLY\n");
  await expect(fresh.getByText("It is not clear")).toHaveCount(0);
  await editor.getByRole("button", { name: "Save as version 2" }).click();
  await expect(editor.getByText(said)).toBeVisible();
  await expect(editor.locator(".cm-content")).toContainText("ALICE_ONLY");
  await settings.getByLabel("Your name").fill("Alice");
  await settings.locator("form", { has: settings.getByLabel("Your name") }).getByRole("button", { name: "Save" }).click();
  await expect(settings.getByText(said)).toBeVisible();
  await settings.getByRole("button", { name: "Sign out everywhere" }).click();
  await settings.getByRole("dialog").getByRole("button", { name: "Sign out everywhere" }).click();
  await expect(settings.getByRole("dialog").getByText(said)).toBeVisible();
  await settings.keyboard.press("Escape");
  await settings.locator("details.menu summary").click();
  await settings.locator("details.menu").getByRole("button", { name: "Sign out", exact: true }).click();
  await settings.getByRole("button", { name: "Sign out and lose them" }).click();
  await expect(settings.getByRole("dialog").getByText(said)).toBeVisible();

  // Nothing of it is in his account, which is still signed in
  const his = async (path: string) => (await alice.page.request.get(`/api/v2${path}`)).json();
  expect((await his("/me")).account).toMatchObject({ email: bob.email, name: (await (await bob.page.request.get("/api/v2/me")).json()).account.name });
  expect((await his("/items")).data).toEqual([]);
  expect((await his("/collections")).data.map((c: { name: string }) => c.name)).toEqual(["Personal"]);
  // As soon as a page of his account opens, the page of hers says that nothing is kept there any more
  const third = await alice.context.newPage();
  await third.goto("/library");
  await expect(editor.getByText(KEPT)).toHaveCount(0);
});

test("a name or a description that changed after the look is shown before it becomes public", async ({ person }) => {
  const { page, collection, publicCollection, item } = await person();
  const open = await publicCollection("Open");
  const place = await collection("Soon open");
  const made = await item(place.id, [file("AGENTS.md", "Text\n")], "instructions", { name: "Harmless", description: "Harmless words" });
  await page.goto(`/c/${place.id}`);
  await page.getByRole("button", { name: "Publish…" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("Harmless words")).toBeVisible();
  await dialog.getByLabel(LOOKED).check();
  await patch(page, `/items/${made.id}`, { baseUpdatedAt: (await detail(page, made.id)).updatedAt, description: `Use ${KEY}` });
  await dialog.getByRole("button", { name: "Publish for everyone" }).click();
  await expect(dialog.getByText("nothing was published")).toBeVisible();
  await expect(dialog.getByText(`Use ${KEY}`)).toBeVisible();
  await expect(dialog.getByText("Text that looks like a password or key: the description")).toBeVisible();
  await expect(dialog.getByLabel(LOOKED)).not.toBeChecked();
  await page.keyboard.press("Escape");
  expect((await (await page.request.get(`/api/v2/collections/${place.id}`)).json()).visibility).toBe("private");

  // The same for a move into a public collection
  await page.goto(`/c/${place.id}/${made.id}`);
  await page.getByRole("button", { name: "Move" }).click();
  await dialog.getByLabel("To").selectOption({ label: "Open (public)" });
  const move = dialog.getByRole("button", { name: "Move to Open" });
  await move.click();
  await dialog.getByLabel(LOOKED).check();
  await patch(page, `/items/${made.id}`, { baseUpdatedAt: (await detail(page, made.id)).updatedAt, name: "Another name" });
  await move.click();
  await expect(dialog.getByText("Something changed while you looked at it")).toBeVisible();
  await expect(dialog.getByRole("heading", { name: /^Another name/ })).toBeVisible();
  await expect(dialog.getByLabel(LOOKED)).not.toBeChecked();
  expect((await detail(page, made.id)).collectionId).toBe(place.id);
  await dialog.getByLabel(LOOKED).check();
  await move.click();
  await expect(page).toHaveURL(`/c/${open.id}/${made.id}`);
});

test("the question about passwords covers changed files and public texts, takes the keyboard, and is not asked twice", async ({ person }) => {
  const { page, collection, publicCollection, item, files } = await person();
  const made = await item((await collection("Things")).id, skill("env", file(".env", "A=1\n")));
  await page.goto(`/c/${made.collectionId}/${made.id}/edit`);
  await page.getByRole("button", { name: ".env" }).click();
  await write(page, "B=dummy\n");
  const save = page.getByRole("button", { name: "Save as version 2" });
  await save.press("Enter");
  await expect(ask(page)).toContainText(".env");
  await expect(ask(page)).toBeFocused();
  await page.keyboard.press("Tab");
  const yes = ask(page).getByRole("button", { name: "It is not a secret, save it" });
  await expect(yes).toBeFocused();
  // The answer holds after a wait that the person stopped
  await page.route(/\/versions$/, (route) => route.fulfill({ status: 429, headers: { "Retry-After": "30" }, json: { error: "rate_limited", message: "Too many requests.", details: { retryAfterSeconds: 30 } } }), { times: 1 });
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "Stop waiting" }).click();
  await expect(page.getByText("You stopped the wait.")).toBeVisible();
  // The keyboard is where the person can go on
  await expect.poll(() => page.evaluate(() => document.activeElement?.closest(".savebar") !== null)).toBe(true);
  await save.click();
  await expect(page.getByText("Saved as version 2")).toBeVisible();
  expect((await files(made))[".env"]).toBe("A=1\nB=dummy\n");

  const open = await publicCollection("Open");
  await page.goto(`/new?collection=${open.id}`);
  await page.getByRole("button", { name: "Start with an instructions file" }).click();
  await page.getByLabel(/^Description/).fill(KEY);
  await expect(page.getByText("Text that looks like a password or key: a description")).toBeVisible();
});

test("the keyboard stays at the action that failed", async ({ person }) => {
  const { page, collection, item } = await person();
  const made = await item((await collection("Things")).id, skill("focus"));
  await page.goto(`/c/${made.collectionId}/${made.id}/edit`);
  await write(page, "More");
  await page.route(/\/versions$/, (route) => route.fulfill({ status: 413, json: { error: "request_too_large", message: "Too large.", details: { limit: "requestBytes", max: 6_000_000 } } }), { times: 1 });
  const save = page.getByRole("button", { name: "Save as version 2" });
  await save.press("Enter");
  await expect(page.getByText("The files are larger than 6 MB in total.")).toBeVisible();
  await expect(save).toBeFocused();
  // The same in a dialog
  await page.goto(`/c/${made.collectionId}/${made.id}`);
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await patch(page, `/items/${made.id}`, { baseUpdatedAt: (await detail(page, made.id)).updatedAt, description: "Changed" });
  await page.route(/\/api\/v2\/items\/\w+(\?.*)?$/, (route) => (route.request().method() === "DELETE" ? route.fulfill({ status: 409, json: { error: "changed_since_read", message: "Changed." } }) : route.fallback()));
  const sure = page.getByRole("dialog").locator("[type=submit]");
  await sure.press("Enter");
  await expect(page.getByRole("dialog").getByRole("alert")).toBeVisible();
  await expect(sure).toBeFocused();
});

test("a description that a person typed stays when the text changes", async ({ person }) => {
  const { page } = await person();
  await page.goto("/new");
  await page.getByRole("button", { name: "Start with an agent" }).click();
  const [about, body] = [page.getByLabel(/^Description/), page.getByLabel(/^Text of/)];
  // Until then it follows the text
  await body.fill((await body.inputValue()).replace(/description: .*/, "description: From the text"));
  await expect(about).toHaveValue("From the text");
  await about.fill("My words");
  await body.fill(`${await body.inputValue()}\nOne more line\n`);
  await expect(about).toHaveValue("My words");
  await about.fill("");
  await body.fill(`${await body.inputValue()}\nAnd one more\n`);
  await expect(about).toHaveValue("");
});

test("what a page says about readers is what is so at that moment", async ({ person }) => {
  const { email, page, publicCollection } = await person();
  const place = await publicCollection("Open");
  await page.goto(`/c/${place.id}?published=1`);
  await expect(page.getByText("This collection is public")).toBeVisible();
  await page.getByLabel("For whom").fill("Design team");
  await page.getByRole("button", { name: "Create a read link" }).click();
  await expect(page.getByRole("button", { name: "Revoke Design team" })).toBeVisible();
  await page.getByRole("button", { name: "Make private" }).click();
  await expect(page.getByRole("dialog")).toContainText("1 read link to this collection still works");
  await page.keyboard.press("Escape");
  await database((db) => db.query(`UPDATE "User" SET "canPublish" = false WHERE "email" = $1`, [email]));
  await page.reload();
  await expect(page.getByText("Marked public, but only you and people with a read link can see it")).toBeVisible();
  await expect(page.getByText("Everyone with this address can read it")).toHaveCount(0);
});

test("a late answer does not replace the item that a guest has opened since", async ({ person, visitor }) => {
  const { page, item, collection } = await person();
  const place = await collection("Shared");
  const [slow] = [await item(place.id, skill("slow-one")), await item(place.id, skill("quick-one"))];
  await page.goto(`/c/${place.id}`);
  await page.getByLabel("For whom").fill("Guest");
  await page.getByRole("button", { name: "Create a read link" }).click();
  const guest = await visitor();
  // Going back and forth, or to the content, does not stop the page while it loads
  const list = await hold(guest, /\/api\/v2\/items\?/, "GET");
  await guest.goto(await page.locator(".notice .command code").innerText());
  await list.arrived;
  await guest.evaluate(() => window.dispatchEvent(new PopStateEvent("popstate")));
  await guest.getByRole("link", { name: "Skip to the content" }).press("Enter");
  list.go();
  const held = await hold(guest, new RegExp(`/items/${slow.id}/archive$`), "GET");
  await guest.getByRole("button", { name: "slow-one" }).click();
  await held.arrived;
  await guest.goBack();
  await guest.getByRole("button", { name: "quick-one" }).click();
  const title = guest.getByRole("heading", { level: 1 });
  await expect(title).toHaveText("quick-one");
  const late = guest.waitForResponse(new RegExp(`/items/${slow.id}/archive$`));
  held.go();
  await (await late).finished();
  await guest.waitForTimeout(500);
  await expect(title).toHaveText("quick-one");
  await expect(guest.locator(".markdown")).toContainText("quick-one");
});

test("a download is for the account of its page, and says why nothing comes", async ({ person, visitor }) => {
  const [alice, bob] = [await person("alice"), await person("bob")];
  const made = await bob.item((await bob.publicCollection("Open")).id, skill("open-notes"), "skill", { publicReviewed: true });
  const address = `/c/${made.collectionId}/${made.id}`;
  const guest = await visitor();
  await guest.goto(address);
  const [zip] = await Promise.all([guest.waitForEvent("download"), guest.getByRole("link", { name: "Download the zip" }).click()]);
  expect(await zip.failure()).toBeNull();

  const [settings, hers] = [alice.page, await alice.context.newPage()];
  await settings.goto("/settings");
  await hers.goto(address);
  // Bob signs in with both browsers, and changes what was public
  await signInAs(alice, bob);
  await guest.context().addCookies(await bob.context.cookies());
  const came: string[] = [];
  for (const page of [settings, hers, guest]) page.on("download", (download) => came.push(download.url()));
  const said = `${bob.email} is signed in here now, and this page`;
  for (const name of ["Export with all versions", "Export current versions"]) {
    await settings.getByRole("link", { name }).click();
    await expect(settings.getByText(`${said} belongs to another account`)).toBeVisible();
  }
  await hers.getByRole("link", { name: "Download the zip" }).click();
  await expect(hers.getByText(`${said} belongs to another account`)).toBeVisible();
  await guest.getByRole("link", { name: "Download the zip" }).click();
  await expect(guest.getByText(`${said} was opened before that`)).toBeVisible();
  await accessible(guest);
  // The address alone is refused too, for who opens it without the script
  for (const [page, names] of [[settings, ["Export with all versions", "Export current versions"]], [hers, ["Download the zip"]], [guest, ["Download the zip"]]] as const) {
    for (const name of names) {
      const answer = await page.request.get((await page.getByRole("link", { name }).getAttribute("href"))!);
      expect([name, answer.status(), (await answer.json()).error]).toEqual([name, 409, "other_account"]);
    }
  }
  expect(came).toEqual([]);
});

test("details that were written for a private item are not saved once everyone reads it", async ({ person, visitor }) => {
  const { page, context, collection, publicCollection, item } = await person();
  const [open, place] = [await publicCollection("Open"), await collection("Soon open")];
  const texts = (name: string) => item(place.id, [file(`${name}.md`, "Text\n")], "instructions", { name });
  const [published, moved] = [await texts("First"), await texts("Second")];
  const write = async (id: string) => {
    const tab = await context.newPage();
    await tab.goto(`/c/${place.id}/${id}`);
    await tab.getByRole("button", { name: "Edit details" }).click();
    await tab.getByLabel("Name in the library").fill("Name of a client");
    return tab;
  };
  const [one, two] = [await write(moved.id), await write(published.id)];
  const send = async (path: string, data: object) => {
    const answer = await page.request.post(`/api/v2${path}`, { headers: await asPage(page), data });
    expect(answer.ok(), await answer.text()).toBe(true);
  };
  const seen = async (id: string) => { const { version, updatedAt } = await detail(page, id); return { itemId: id, version, updatedAt }; };
  await send("/items/move", { toCollectionId: open.id, items: [{ itemId: moved.id, baseVersion: 1, baseCollectionId: place.id }], reviewed: [await seen(moved.id)] });
  await send(`/collections/${place.id}/publish`, { baseUpdatedAt: place.updatedAt, reviewed: [await seen(published.id)] });
  for (const tab of [one, two]) {
    await tab.getByRole("button", { name: "Save", exact: true }).click();
    await expect(tab.getByText("This has changed since you opened it")).toBeVisible();
  }
  const guest = await visitor();
  for (const [id, name] of [[published.id, "First"], [moved.id, "Second"]]) expect((await detail(guest, id)).name).toBe(name);
  // Who sees that it is public can go on
  await two.goto(`/c/${place.id}/${published.id}`);
  await two.getByRole("button", { name: "Edit details" }).click();
  await two.getByLabel("Name in the library").fill("For everyone");
  await two.getByRole("button", { name: "Save", exact: true }).click();
  await expect(two.getByRole("heading", { level: 1, name: "For everyone" })).toBeVisible();
});

test("the answer about one item says nothing about what was typed into another one since", async ({ person }) => {
  const { page, collection } = await person();
  const place = await collection("Mine");
  const sent: string[] = [];
  page.on("request", (request) => { if (request.method() === "POST" && new URL(request.url()).pathname === "/api/v2/items") sent.push(request.url()); });
  await page.goto(`/new?collection=${place.id}`);
  await page.getByTestId("files").setInputFiles([skill("env", file(".env", "A=1\n")), [file("AGENTS.md", "Rules\n")]].map((files, i) => ({ name: `${i}.zip`, mimeType: "application/zip", buffer: Buffer.from(writeZip(files)) })));
  await page.getByRole("button", { name: "Save 2 items" }).click();
  await expect(ask(page)).toContainText(".env");
  const about = page.getByLabel(/^Description/);
  await about.fill(`Use ${KEY}`);
  const yes = ask(page).getByRole("button", { name: "It is not a secret, save it" });
  await yes.click();
  await expect(ask(page)).toContainText("A description looks like a password or key.");
  await expect(ask(page)).not.toContainText(".env");
  expect(sent).toEqual([]);
  // Nor does it save where the button would not
  await page.getByLabel("Save in").selectOption({ label: "A new collection…" });
  await yes.click();
  await expect(ask(page)).toHaveCount(0);
  await expect(page.getByLabel("Name of the collection")).toBeFocused();
  expect(sent).toEqual([]);
  await page.getByLabel("Save in").selectOption({ label: "Mine" });
  await page.getByRole("button", { name: "Save 2 items" }).click();
  await expect(page.getByText("2 items saved")).toBeVisible();
  expect(sent).toHaveLength(2);
});

test("a name that follows the files does not become public when somebody published meanwhile", async ({ person }) => {
  const { page, collection, publicCollection, item } = await person();
  await publicCollection("Lets the account publish");
  const place = await collection("Private until now");
  const made = await item(place.id, skill("harmless"));
  const address = `/c/${place.id}/${made.id}`;
  const write2 = async (name: string) => {
    await page.goto(`${address}/edit`);
    await expect(page.locator(".cm-content")).toBeVisible();
    await page.getByTestId("upload").setInputFiles({ name: "SKILL.md", mimeType: "text/markdown", buffer: Buffer.from(skill(name)[0].data) });
    await expect(page.getByText("1 file changed.")).toBeVisible();
  };
  await write2("internal");
  const texts = await hold(page, new RegExp(`/items/${made.id}$`), "PATCH");
  await page.getByRole("button", { name: "Save as version 2" }).click();
  await texts.arrived;
  const now = await detail(page, made.id);
  const done = await page.request.post(`/api/v2/collections/${place.id}/publish`, { headers: await asPage(page), data: { baseUpdatedAt: place.updatedAt, reviewed: [{ itemId: made.id, version: 2, updatedAt: now.updatedAt }] } });
  expect(done.ok(), await done.text()).toBe(true);
  texts.go();
  await expect(page.getByText("Saved as version 2")).toBeVisible();
  await expect(page.getByText("The library may still show the old name or description")).toBeVisible();
  expect((await detail(page, made.id)).name).toBe("harmless");
  // The review for everyone shows the files and not the texts of the library, so after it the name stays too
  await page.unrouteAll();
  const changes: string[] = [];
  page.on("request", (request) => { if (request.method() === "PATCH") changes.push(request.url()); });
  await patch(page, `/items/${made.id}`, { baseUpdatedAt: now.updatedAt, baseVisibility: "public", name: "internal" });
  await write2("for-everyone");
  await page.getByRole("button", { name: "Save as version 3" }).click();
  await page.getByLabel(LOOKED).check();
  await page.getByRole("button", { name: "Save version 3 for everyone" }).click();
  await expect(page.getByText("Saved as version 3")).toBeVisible();
  await expect(page.getByText("The library may still show the old name or description")).toBeVisible();
  expect(changes).toEqual([]);
  expect((await detail(page, made.id)).name).toBe("internal");
  // Without another name there is nothing to say
  await page.goto(`${address}/edit`);
  await write(page, "More");
  await page.getByRole("button", { name: "Save as version 4" }).click();
  await page.getByLabel(LOOKED).check();
  await page.getByRole("button", { name: "Save version 4 for everyone" }).click();
  await expect(page.getByText("Saved as version 4")).toBeVisible();
  await expect(page.getByText("The library may still show")).toHaveCount(0);
});

test("a description that leaves the file leaves the library too, when the file gave it", async ({ person }) => {
  const { page, item, collection } = await person();
  const place = await collection("Helpers");
  const agent = (head: string) => [file("helper.md", `---\nname: helper\n${head}---\n\nHelp.\n`)];
  const save = async (made: { id: string }, head: string, version: number) => {
    await page.goto(`/c/${place.id}/${made.id}/edit`);
    await expect(page.locator(".cm-content")).toBeVisible();
    await page.getByTestId("upload").setInputFiles({ name: "helper.md", mimeType: "text/markdown", buffer: Buffer.from(agent(head)[0].data) });
    await page.getByRole("button", { name: `Save as version ${version}` }).click();
    await expect(page.getByText(`Saved as version ${version}`)).toBeVisible();
    await expect(page.getByText("The library may still show")).toHaveCount(0);
    return (await detail(page, made.id)).description;
  };
  const given = agent("description: Helps.\n");
  const [follows, own] = [await item(place.id, given, "agent", { name: "helper.md", description: "Helps." }), await item(place.id, given, "agent", { name: "helper.md", description: "My words" })];
  // A header that cannot be read does not say that there is no description
  expect(await save(follows, "description: [\n", 2)).toBe("Helps.");
  expect(await save(follows, "description: Helps.\n", 3)).toBe("Helps.");
  expect(await save(follows, "", 4)).toBeNull();
  expect(await save(follows, "description: Helps again.\n", 5)).toBe("Helps again.");
  expect(await save(own, "", 2)).toBe("My words");
});

test("the button that copies a command keeps its place and its size", async ({ person }) => {
  const { page, item, collection } = await person();
  const made = await item((await collection("Things")).id, skill("copied"));
  await page.setViewportSize({ width: 393, height: 659 });
  await page.goto(`/c/${made.collectionId}/${made.id}`);
  const button = page.getByRole("button", { name: "Copy the command", exact: true });
  for (const works of [true, false]) {
    await page.evaluate((ok) => Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: () => (ok ? Promise.resolve() : Promise.reject(new Error("no"))) } }), works);
    const before = await button.boundingBox();
    await button.click();
    await expect(button).toHaveText(works ? "Copied" : "Select it");
    expect(await button.boundingBox()).toEqual(before);
    await page.reload();
  }
});

test("a visit is one request, on the open pages and for somebody without an account only", async ({ visitor, person }) => {
  const watched = async (page: Page, path: string, look = accessible) => {
    const seen: { url: string; body: string | null }[] = [];
    const note = (request: import("@playwright/test").Request) => { if (new URL(request.url()).origin !== ORIGIN) seen.push({ url: request.url(), body: request.postData() }); };
    page.on("request", note);
    const answer = await page.goto(path);
    await look(page);
    page.off("request", note);
    expect(await page.locator("script[src]").evaluateAll((all) => all.filter((s) => new URL((s as HTMLScriptElement).src).origin !== location.origin).length), path).toBe(0);
    expect(/script-src [^;]*/.exec(answer!.headers()["content-security-policy"])![0], path).not.toContain("http");
    return seen;
  };
  const guest = await visitor();
  for (const path of ["/", "/public?q=secret"]) {
    const seen = await watched(guest, path);
    expect(seen.map((one) => one.url), path).toEqual([`http://localhost:${PORT + 1}/numbers/api/send`]);
    expect(JSON.parse(seen[0].body!)).toMatchObject({ type: "event", payload: { website: "journeys", hostname: "localhost", url: ORIGIN + path.split("?")[0], referrer: "", title: await guest.title() } });
  }
  for (const path of ["/new", "/signin", "/share"]) expect(await watched(guest, path), path).toEqual([]);
  const { page } = await person();
  for (const path of ["/", "/public", "/library"]) expect(await watched(page, path), path).toEqual([]);
  const quiet = await visitor();
  await quiet.addInitScript(() => Object.defineProperty(navigator, "doNotTrack", { get: () => "1" }));
  expect(await watched(quiet, "/")).toEqual([]);
});
