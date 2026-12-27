import { writeZip } from "../../packages/core/src";
import { accessible, asPage, database, draftKeys, expect, file, hold, KEPT, loseAnswer, mailLink, openMail, ORIGIN, skill, test, write } from "./journey";

// The site never loses, changes or publishes something that the person did not see.

test("everyone reads only the files that the person has looked at", async ({ person }) => {
  const { page, item, publicCollection, files } = await person();
  const place = await publicCollection("Open");
  const made = await item(place.id, skill("open-one"), "skill", { publicReviewed: true });
  await page.goto(`/c/${place.id}/${made.id}/edit`);
  await write(page, "Seen.");
  await page.getByRole("button", { name: "Save as version 2" }).click();
  await page.getByLabel("I looked at the files, and everyone may read them").check();
  // Nothing can change any more between the look and the save
  if (await page.getByTestId("upload").count()) await page.getByTestId("upload").setInputFiles({ name: "late.sh", mimeType: "text/plain", buffer: Buffer.from("#!/bin/sh\n") });
  await expect(page.locator(".cm-content")).toHaveCount(0);
  await expect(page.locator(".diff .add")).toContainText("Seen.");
  await page.getByRole("button", { name: "Save version 2 for everyone" }).click();
  await expect(page.getByText("Saved as version 2")).toBeVisible();
  expect(Object.keys(await files(made))).toEqual(["SKILL.md"]);
});

test("a change after the look asks again, and an example shows its findings", async ({ person }) => {
  const { page, publicCollection } = await person();
  const place = await publicCollection("Open");
  await page.goto(`/new?collection=${place.id}`);
  await page.getByRole("button", { name: "Start with an instructions file" }).click();
  const consent = page.getByLabel("I looked at the files, and everyone may read them");
  const save = page.getByRole("button", { name: "Save", exact: true });
  await consent.check();
  await expect(save).toBeEnabled();
  await page.getByLabel("Text of AGENTS.md").fill(`key: ${"AKIA" + "A".repeat(16)}\n`);
  await expect(consent).not.toBeChecked();
  await expect(save).toBeDisabled();
  await expect(page.getByText("Text that looks like a password or key")).toBeVisible();
});

test("whoever makes something public can read the terms first, and loses nothing", async ({ person }) => {
  const { page, item, collection, publicCollection } = await person();
  await page.setViewportSize({ width: 390, height: 844 });
  const [open, own] = [await publicCollection("Open"), await collection("Own")];
  const made = await item(open.id, skill("open-one"), "skill", { publicReviewed: true });
  const mine = await item(own.id, skill("own-one"));
  const asks = async () => {
    await expect(page.getByLabel("I looked at the files, and everyone may read them")).toBeVisible();
    const beside = page.waitForEvent("popup");
    await page.getByRole("link", { name: "the terms of this server" }).click();
    const terms = await beside;
    await expect(terms).toHaveURL("/terms");
    await expect(terms.getByText("What others may do with your files.")).toBeVisible();
    await terms.close();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  };

  await page.goto(`/new?collection=${open.id}`);
  await page.getByRole("button", { name: "Start with an instructions file" }).click();
  await page.getByLabel("Text of AGENTS.md").fill("Mine\n");
  await asks();
  await expect(page.getByLabel("Text of AGENTS.md")).toHaveValue("Mine\n");

  await page.goto(`/c/${open.id}/${made.id}/edit`);
  await write(page, "Typed.");
  await page.getByRole("button", { name: "Save as version 2" }).click();
  await asks();
  await expect(page.locator(".diff .add")).toContainText("Typed.");
  await page.getByLabel("I looked at the files, and everyone may read them").check();
  await page.getByRole("button", { name: "Save version 2 for everyone" }).click();
  await expect(page.getByText("Saved as version 2")).toBeVisible();

  await page.goto(`/c/${open.id}/${made.id}?view=history`);
  await page.getByRole("button", { name: "Restore version 1" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Restore version 1" }).click();
  await asks();

  await page.goto(`/c/${own.id}/${mine.id}`);
  await page.getByRole("button", { name: "Move", exact: true }).click();
  await page.getByLabel("To", { exact: true }).selectOption(open.id);
  await page.getByRole("button", { name: "Move to Open" }).click();
  await asks();

  await page.goto(`/c/${own.id}`);
  await page.getByRole("button", { name: "Publish…" }).click();
  await asks();
  await accessible(page);
});

test("what looks like a password is asked about before it is sent, by its text and by its file name", async ({ person }) => {
  const { page, collection, files } = await person();
  const place = await collection("Mine");
  const key = `key: ${"AKIA" + "A".repeat(16)}`;
  const sent: string[] = [];
  page.on("request", (request) => { if (request.method() === "POST" && new URL(request.url()).pathname.startsWith("/api/v2/items")) sent.push(request.url()); });
  const ask = page.getByRole("alert").filter({ hasText: "This may contain a password or key" });
  await page.goto(`/new?collection=${place.id}`);
  await page.getByRole("button", { name: "Start with an instructions file" }).click();
  await page.getByLabel("Text of AGENTS.md").fill(`${key}\n`);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(ask).toContainText("AGENTS.md:1");
  // A change takes the question away, and the next save asks about what is there then
  await page.getByLabel("Text of AGENTS.md").fill(`# Rules\n${key}\n`);
  await expect(ask).toHaveCount(0);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(ask).toContainText("AGENTS.md:2");
  expect(sent).toEqual([]);
  await page.getByLabel("Text of AGENTS.md").fill("# Rules\n");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page).toHaveURL(/saved=1/);
  expect(sent).toHaveLength(1);

  // A skill with a file whose name says enough
  await page.goto(`/new?collection=${place.id}`);
  const zip = Buffer.from(writeZip([...skill("deploy"), file(".env", "A=1\n")]));
  await page.getByTestId("files").setInputFiles({ name: "deploy.zip", mimeType: "application/zip", buffer: zip });
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(ask).toContainText("Files with names often used for passwords or keys .env");
  expect(sent).toHaveLength(1);
  await accessible(page);
  await ask.getByRole("button", { name: "It is not a secret, save it" }).click();
  await expect(page).toHaveURL(/saved=1/);
  expect(sent).toHaveLength(2);

  // The editor asks only about what is new, and about the note
  const [, , id] = new URL(page.url()).pathname.split("/").slice(1);
  await page.goto(`${new URL(page.url()).pathname}/edit`);
  await write(page, "One more line\n");
  const save = page.getByRole("button", { name: "Save as version 2" });
  await page.getByLabel("What did you change?").fill(key);
  await save.click();
  await expect(ask).toContainText("The note looks like a password or key.");
  await page.getByLabel("What did you change?").fill("");
  await write(page, `${key}\n`);
  await save.click();
  await expect(ask).toContainText("SKILL.md:");
  await expect(ask).not.toContainText(".env");
  expect(sent).toHaveLength(2);
  await ask.getByRole("button", { name: "It is not a secret, save it" }).click();
  await expect(page).toHaveURL(/saved=2/);
  expect((await files({ id }))["SKILL.md"]).toContain("AKIA");
});

test("nothing that is typed during a slow save gets lost", async ({ person }) => {
  const { page, item, collection, files } = await person();
  const made = await item((await collection("Things")).id, skill("slow"));
  await page.goto(`/c/${made.collectionId}/${made.id}/edit`);
  await write(page, "first");
  const post = await hold(page, /\/versions$/);
  await page.keyboard.press("ControlOrMeta+s");
  await post.arrived;
  await page.keyboard.type("SECOND");
  const onScreen = (await page.locator(".cm-content").innerText()).includes("SECOND");
  await expect(page.getByText("Nothing can be changed until it is done.")).toBeVisible();
  await expect(page.getByLabel("What did you change?")).not.toBeEditable();
  post.go();
  await expect(page.getByText("Saved as version 2")).toBeVisible();
  const saved = (await files(made))["SKILL.md"];
  expect([saved.includes("first"), saved.includes("SECOND")]).toEqual([true, onScreen]);
});

test("two tabs keep two drafts, and a later one offers what is there", async ({ person }) => {
  const { page: a, context, item, collection } = await person();
  const made = await item((await collection("Things")).id, skill("twice"));
  const address = `/c/${made.collectionId}/${made.id}/edit`;
  const b = await context.newPage();
  await a.goto(address);
  await b.goto(address);
  await write(a, "AAA");
  await expect(a.getByText(KEPT)).toBeVisible();
  await write(b, "BBB");
  await expect(b.getByText(KEPT)).toBeVisible();
  await a.reload();
  await expect(a.locator(".cm-content")).toContainText("AAA");
  await expect(a.locator(".cm-content")).not.toContainText("BBB");
  await b.reload();
  await expect(b.locator(".cm-content")).toContainText("BBB");
  // Until a page says that its text is kept, it would write what the other tab throws away
  for (const page of [a, b]) await expect(page.getByText(KEPT)).toBeVisible();
  // Another tab has none of its own, so it asks
  const c = await context.newPage();
  await c.goto(address);
  await expect(c.locator(".cm-content")).toContainText("First text.");
  await expect(c.locator(".cm-content")).not.toContainText(/AAA|BBB/);
  await expect(c.getByRole("button", { name: /^Open this draft/ })).toHaveCount(2);
  await c.getByRole("button", { name: /^Discard the draft/ }).first().click();
  await c.getByRole("dialog").getByRole("button", { name: "Discard", exact: true }).click();
  await expect(c.getByRole("button", { name: /^Open this draft/ })).toHaveCount(1);
  await c.getByRole("button", { name: /^Open this draft/ }).click();
  await expect(c.locator(".cm-content")).toContainText(/AAA|BBB/);
  // A save takes only its own draft with it
  expect(await draftKeys(c)).toHaveLength(1);
});

test("a tab that was doubled does not write over the draft of the first one", async ({ person }) => {
  const { page: a, context, item, collection } = await person();
  const made = await item((await collection("Things")).id, skill("doubled"));
  const address = `/c/${made.collectionId}/${made.id}/edit`;
  await a.goto(address);
  await write(a, "AAA");
  await expect(a.getByText(KEPT)).toBeVisible();
  // A doubled tab starts with the session storage of the first one
  const kept = await a.evaluate(() => ({ ...sessionStorage }));
  const b = await context.newPage();
  await b.goto("/library");
  await b.evaluate((all) => Object.entries(all).forEach(([k, v]) => sessionStorage.setItem(k, v)), kept);
  await b.goto(address);
  await write(b, "BBB");
  await expect(b.getByText(KEPT)).toBeVisible();
  await write(a, "CCC");
  await expect.poll(() => draftKeys(a)).toHaveLength(2);
  await expect(a.getByText(KEPT)).toBeVisible();
  await a.reload();
  await expect(a.locator(".cm-content")).toContainText("AAACCC");
  await b.reload();
  await expect(b.locator(".cm-content")).toContainText("AAABBB");
});

test("throwing the changes away drops the draft and saves nothing", async ({ person }) => {
  const { page, item, collection } = await person();
  const made = await item((await collection("Things")).id, skill("discarded"));
  const posts: string[] = [];
  page.on("request", (r) => { if (r.method() === "POST" && r.url().includes("/versions")) posts.push(r.url()); });
  await page.goto(`/c/${made.collectionId}/${made.id}/edit`);
  await write(page, "Never mind");
  await expect(page.getByText(KEPT)).toBeVisible();
  await page.getByRole("button", { name: "Discard" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Discard changes" }).click();
  await expect(page).toHaveURL(`/c/${made.collectionId}/${made.id}`);
  expect(await draftKeys(page)).toEqual([]);
  await page.goto(`/c/${made.collectionId}/${made.id}/edit`);
  await expect(page.getByText("No changes yet.")).toBeVisible();
  await expect(page.locator(".cm-content")).not.toContainText("Never mind");
  expect(posts).toEqual([]);
});

test("a draft whose base is gone asks about every difference, and a lost connection is no missing base", async ({ person }) => {
  const { page, item, collection, save } = await person();
  const made = await item((await collection("Things")).id, skill("no-base", file("d.md", "d\n"), file("e.md", "e\n")));
  const address = `/c/${made.collectionId}/${made.id}/edit`;
  await page.goto(address);
  await page.getByRole("button", { name: "d.md" }).click();
  await page.getByRole("button", { name: "Delete" }).click();
  await expect(page.getByText(KEPT)).toBeVisible();
  await save(made, [file("new.md", "new\n")], { deleted: ["e.md"] });
  // First the connection breaks
  await page.route(/\/versions\/1\/archive$/, (route) => route.abort(), { times: 1 });
  await page.reload();
  await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
  const gone = await page.request.delete(`/api/v2/items/${made.id}/versions/1?baseVersion=2`, { headers: await asPage(page) });
  expect(gone.ok()).toBe(true);
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("group", { name: "d.md" })).toBeVisible();
  await expect(page.getByRole("group", { name: "e.md" })).toBeVisible();
  await expect(page.getByRole("group", { name: "new.md" })).toBeVisible();
});

test("a file that somebody renamed meanwhile is one choice", async ({ person }) => {
  const { page, item, collection, save, files } = await person();
  const made = await item((await collection("Things")).id, [file("AGENTS.md", "Old\n")], "instructions", { name: "AGENTS.md" });
  await page.goto(`/c/${made.collectionId}/${made.id}/edit`);
  await write(page, "Mine");
  await save(made, [file("CLAUDE.md", "Old\n")], { deleted: ["AGENTS.md"] });
  await page.getByRole("button", { name: "Save as version 2" }).click();
  await page.getByLabel(/Keep mine/).check();
  await page.getByRole("button", { name: "Use these files" }).click();
  await page.getByRole("button", { name: "Save as version 3" }).click();
  await expect(page.getByText("Saved as version 3")).toBeVisible();
  expect(await files(made)).toEqual({ "AGENTS.md": "Old\nMine" });
});

test("the line that is typed stays above the bar with the save button", async ({ person }) => {
  const { page, item, collection } = await person();
  const place = await collection("Long");
  const long = await item(place.id, skill("long", file("lines.md", "One more line\n".repeat(80))));
  for (const height of [700, 860]) {
    await page.setViewportSize({ width: 1280, height });
    await page.goto(`/c/${place.id}/${long.id}/edit`);
    await page.getByRole("button", { name: "lines.md" }).click();
    await page.locator(".cm-content").click();
    await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.type("The last line");
    await expect.poll(async () => {
      const [line, bar] = [await page.locator(".cm-activeLine").boundingBox(), await page.locator(".savebar").boundingBox()];
      return bar!.y - (line!.y + line!.height);
    }).toBeGreaterThanOrEqual(0);
  }
});

test("undo stays in its file", async ({ person }) => {
  const { page, item, collection } = await person();
  const made = await item((await collection("Things")).id, skill("undo", file("a.txt", "same"), file("b.txt", "sameX")));
  await page.goto(`/c/${made.collectionId}/${made.id}/edit`);
  await page.getByRole("button", { name: "a.txt" }).click();
  await write(page, "X");
  await page.getByRole("button", { name: "b.txt" }).click();
  await page.locator(".cm-content").click();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(page.locator(".cm-content")).toHaveText("sameX");
});

test("a save whose answer gets lost is not repeated without a look", async ({ person }) => {
  const { page, item, collection } = await person();
  const place = await collection("Things");
  await page.goto(`/new?collection=${place.id}`);
  await page.getByRole("button", { name: "Start with a skill" }).click();
  await loseAnswer(page, /\/api\/v2\/items$/);
  const save = page.getByRole("button", { name: "Save", exact: true });
  await save.click();
  await expect(page.getByText("It is not clear whether this was saved.")).toBeVisible();
  await expect(save).toBeDisabled();
  await expect(page.getByRole("link", { name: /Look into the collection/ })).toHaveAttribute("href", `/c/${place.id}`);
  await page.getByRole("button", { name: /It is there/ }).click();
  const { data } = await (await page.request.get(`/api/v2/items?collection=${place.id}`)).json();
  expect(data).toHaveLength(1);

  // In the editor the same thing is a version that holds the same files
  const made = await item(place.id, skill("lost-answer"));
  await page.goto(`/c/${place.id}/${made.id}/edit`);
  await write(page, "Once");
  await loseAnswer(page, /\/versions$/);
  await page.getByRole("button", { name: "Save as version 2" }).click();
  await expect(page.getByText(/not clear whether/)).toBeVisible();
  await page.getByRole("button", { name: "Save as version 2" }).click();
  await expect(page.getByText("Version 2 has the same files as yours")).toBeVisible();
});

test("a new name whose save lost its answer is not forgotten", async ({ person }) => {
  const { page, item, collection } = await person();
  const place = await collection("Things");
  const edit = async (made: { id: string }, text: Buffer) => {
    await page.goto(`/c/${place.id}/${made.id}/edit`);
    await expect(page.locator(".cm-content")).toBeVisible();
    await page.getByTestId("upload").setInputFiles({ name: "SKILL.md", mimeType: "text/markdown", buffer: text });
    await loseAnswer(page, /\/versions$/);
    const save = page.getByRole("button", { name: "Save as version 2" });
    await save.click();
    await expect(page.getByText(/not clear whether/)).toBeVisible();
    await save.click();
    await expect(page.getByText("Version 2 has the same files as yours")).toBeVisible();
  };
  const made = await item(place.id, skill("before"));
  const changes: string[] = [];
  page.on("request", (request) => { if (request.method() === "PATCH") changes.push(request.url()); });
  await edit(made, Buffer.from(skill("after")[0].data));
  await expect(page.getByText("The library may still show the old name or description")).toBeVisible();
  // It says so, and changes nothing by itself
  expect((await (await page.request.get(`/api/v2/items/${made.id}`)).json()).name).toBe("before");
  expect(changes).toEqual([]);
  // The library had a name of its own, so there is nothing to say
  const own = await item(place.id, skill("before"), "skill", { name: "My name", description: "My words" });
  await edit(own, Buffer.from(skill("after")[0].data));
  await expect(page.getByText("The library may still show")).toHaveCount(0);
});

test("a file keeps the line ends that nobody touched", async ({ person }) => {
  const { page, item, collection, files } = await person();
  const made = await item((await collection("Things")).id, skill("ends", file("mixed.txt", "a\r\nb\nc\r\n"), file("windows.txt", "a\r\nb\r\n")));
  await page.goto(`/c/${made.collectionId}/${made.id}/edit`);
  await page.getByRole("button", { name: "mixed.txt" }).click();
  await write(page, "d");
  await page.getByRole("button", { name: "windows.txt" }).click();
  await write(page, "c");
  await page.keyboard.press("Enter");
  // The clipboard of another system brings its own line ends
  await page.locator(".cm-content").evaluate((box) => {
    const data = new DataTransfer();
    data.setData("text/plain", "d\ne\r\nf");
    box.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await page.getByRole("button", { name: "Save as version 2" }).click();
  await expect(page.getByText("Saved as version 2")).toBeVisible();
  const saved = await files(made);
  expect([saved["mixed.txt"], saved["windows.txt"]]).toEqual(["a\r\nb\nc\r\nd", "a\r\nb\r\nc\r\nd\r\ne\r\nf"]);
});

test("an upload in the editor takes the files as they are, and says what it did", async ({ person }) => {
  const { page, item, collection } = await person();
  const made = await item((await collection("Things")).id, skill("uploads", file("run.sh", "echo old\n", true)));
  await page.goto(`/c/${made.collectionId}/${made.id}/edit`);
  const upload = (name: string, text = "x") => ({ name, mimeType: "application/octet-stream", buffer: Buffer.from(text) });
  await page.getByTestId("upload").setInputFiles([upload("nested.zip", "not even a zip"), upload("run.sh", "echo new\n"), upload(".DS_Store")]);
  await expect(page.getByRole("button", { name: /nested\.zip/ })).toBeVisible();
  await expect(page.getByText(/Left out.*\.DS_Store/)).toBeVisible();
  await expect(page.getByText(/Replaced run\.sh/)).toBeVisible();
  await page.getByRole("button", { name: /run\.sh/ }).first().click();
  await expect(page.getByLabel("Executable")).toBeChecked();
});

test("a collection that becomes public meanwhile asks for the look", async ({ person }) => {
  const { page, collection, publicCollection } = await person();
  await publicCollection("Allowed now");
  const place = await collection("Soon open");
  await page.goto(`/new?collection=${place.id}`);
  await page.getByRole("button", { name: "Start with an instructions file" }).click();
  await page.getByLabel("Text of AGENTS.md").fill("Mine\n");
  const opened = await page.request.post(`/api/v2/collections/${place.id}/publish`, { headers: await asPage(page), data: { baseUpdatedAt: place.updatedAt, reviewed: [] } });
  expect(opened.ok()).toBe(true);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  const consent = page.getByLabel("I looked at the files, and everyone may read them");
  await expect(consent).toBeVisible();
  await expect(consent).not.toBeChecked();
  await expect(page.getByLabel("Text of AGENTS.md")).toHaveValue("Mine\n");
  await consent.check();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
});

test("a running save keeps its target and asks before the page goes", async ({ person }) => {
  const { page, collection } = await person();
  const place = await collection("Things");
  await page.goto(`/new?collection=${place.id}`);
  await page.getByRole("button", { name: "Start with a skill" }).click();
  const post = await hold(page, /\/api\/v2\/items$/);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await post.arrived;
  await expect(page.getByLabel("Save in")).toBeDisabled();
  let asked = "";
  page.once("dialog", (dialog) => { asked = dialog.type(); void dialog.dismiss(); });
  await page.evaluate(() => { location.href = "/library"; }).catch(() => {});
  await expect.poll(() => asked).toBe("beforeunload");
  post.go();
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
});

test("drafts stay until the sign-out has worked, and then everything goes", async ({ person }) => {
  const { page, item, collection } = await person();
  const made = await item((await collection("Things")).id, skill("signed-out"));
  await page.goto(`/c/${made.collectionId}/${made.id}/edit`);
  await write(page, "Unsaved");
  await expect(page.getByText(KEPT)).toBeVisible();
  await page.route("**/api/auth/signout", (route) => route.abort(), { times: 1 });
  const out = async () => {
    if (!(await page.locator("details.menu").evaluate((menu: HTMLDetailsElement) => menu.open))) await page.getByText("Account", { exact: true }).click();
    await page.getByRole("button", { name: "Sign out", exact: true }).click();
    const sure = page.getByRole("button", { name: "Sign out and lose them" });
    await expect(sure).toBeVisible();
    await sure.click();
  };
  await out();
  await expect(page.getByRole("alert")).toBeVisible();
  expect(await draftKeys(page)).toHaveLength(1);
  await page.reload();
  await expect(page.locator(".cm-content")).toContainText("Unsaved");
  // A draft that waits to be written does not come back after the sign-out
  const post = await hold(page, "**/api/auth/signout");
  await out();
  await post.arrived;
  await page.waitForTimeout(1_000);
  post.go();
  await expect(page).toHaveURL("/");
  expect(await draftKeys(page)).toEqual([]);
});

test("a sign-out that leaves drafts behind says so, and the next try takes them away", async ({ person }) => {
  const { page, item, collection } = await person();
  const made = await item((await collection("Things")).id, skill("left-behind"));
  await page.goto(`/c/${made.collectionId}/${made.id}/edit`);
  await write(page, "Unsaved");
  await expect(page.getByText(KEPT)).toBeVisible();
  // The server signs out and its answer gets lost, and then the browser does not let go of the drafts
  let asked = 0;
  await page.route("**/api/auth/signout", async (route) => { asked++; await route.fetch(); await route.abort(); });
  await page.evaluate(() => { const { clear } = IDBObjectStore.prototype; IDBObjectStore.prototype.clear = function () { IDBObjectStore.prototype.clear = clear; queueMicrotask(() => this.transaction.abort()); return clear.call(this); }; });
  await page.getByText("Account", { exact: true }).click();
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  const sure = page.getByRole("button", { name: "Sign out and lose them" });
  await sure.click();
  await expect(page.getByRole("dialog").getByRole("alert")).toContainText("You are signed out, but this browser could not delete your drafts");
  expect(await draftKeys(page)).toHaveLength(1);
  await sure.click();
  await expect(page).toHaveURL("/");
  expect([await draftKeys(page), asked]).toEqual([[], 1]);
});

for (const { what, method, path, start, sure, said } of [
  { what: "a sign-out everywhere", method: "DELETE", path: "/me/sessions", start: "Sign out everywhere", sure: "Sign out everywhere", said: "it is not clear whether the other browsers were signed out. Reload this page, sign in if it asks you to, and do it again." },
  { what: "the end of an account", method: "POST", path: "/me/delete", start: "Delete the account…", sure: "Delete everything", said: "it is not clear whether your account was deleted. Reload this page and try to sign in. If your items are still there, delete the account again. If it was deleted, signing in can create a new, empty account." },
]) {
  test(`${what} whose answer got lost is not taken for done`, async ({ person }) => {
    const { email, page, item, collection } = await person();
    const made = await item((await collection("Things")).id, skill("in-doubt"));
    await page.goto(`/c/${made.collectionId}/${made.id}/edit`);
    await write(page, "Unsaved");
    await expect(page.getByText(KEPT)).toBeVisible();
    await page.goto("/settings");
    expect(await draftKeys(page)).toHaveLength(1);
    const asked: string[] = [];
    page.on("request", (r) => { if (r.method() === method && r.url().endsWith(path)) asked.push(r.url()); });
    await loseAnswer(page, `**/api/v2${path}`, method);
    await page.getByRole("button", { name: start }).click();
    const dialog = page.getByRole("dialog");
    if (method === "POST") await dialog.getByRole("textbox").fill(email);
    await dialog.getByRole("button", { name: sure }).click();
    await expect(dialog.getByRole("alert")).toContainText(said);
    // The session is over, so the drafts are gone, and there is nobody left to ask for
    expect(await draftKeys(page)).toEqual([]);
    await dialog.getByRole("button", { name: sure }).click();
    await expect(dialog.getByRole("alert")).toContainText(said);
    expect(asked).toHaveLength(1);
    await expect(page).toHaveURL("/settings");
    // What the text says to do next
    await page.reload();
    await expect(page).toHaveURL("/signin?to=%2Fsettings");
    await expect(page.getByLabel("Email")).toBeVisible();
  });
}

test("the note is a part of the draft", async ({ person }) => {
  const { page, item, collection } = await person();
  const made = await item((await collection("Things")).id, skill("noted"));
  await page.goto(`/c/${made.collectionId}/${made.id}/edit`);
  await write(page, "More");
  await page.getByLabel("What did you change?").fill("Why I did it");
  await page.waitForTimeout(1_000);
  await expect(page.getByText(KEPT)).toBeVisible();
  await page.reload();
  await expect(page.getByLabel("What did you change?")).toHaveValue("Why I did it");
});

test("a sign-in with another account says first that it deletes the drafts in this browser", async ({ person }) => {
  const { page: editor, context, email, item, collection } = await person("alice");
  const made = await item((await collection("Private")).id, skill("alices"));
  await editor.goto(`/c/${made.collectionId}/${made.id}/edit`);
  await write(editor, "ALICE_PRIVATE");
  await expect(editor.getByText(KEPT)).toBeVisible();
  // Her session has ended, and Bob asks for a link in the same browser
  await context.clearCookies();
  const bob = email.replace("alice", "bob");
  const page = await context.newPage();
  await page.goto("/signin");
  await page.getByLabel("Email").fill(bob);
  await page.getByRole("button", { name: "Send me a sign-in link" }).click();
  await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
  await page.goto(await mailLink(bob));
  await expect(page.getByText("1 unsaved draft is kept in this browser")).toBeVisible();
  await expect(page.locator("main")).not.toContainText(/alice/i);
  await accessible(page);
  expect(await draftKeys(page)).toHaveLength(1);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL("/library");
  await expect.poll(() => draftKeys(page)).toEqual([]);
  await expect(editor.getByText("Your account is no longer signed in here, so no draft is kept.")).toBeVisible();
});

test("nobody finds the files of another account in a shared browser", async ({ person, visitor }) => {
  const alice = await person("alice");
  const made = await alice.item((await alice.collection("Private")).id, skill("alices"));
  await alice.page.goto(`/c/${made.collectionId}/${made.id}/edit`);
  await write(alice.page, "ALICE_PRIVATE");
  await expect(alice.page.getByText(KEPT)).toBeVisible();
  // Her session ends on the server, and Bob signs in with this browser
  await alice.context.clearCookies();
  const bob = await person("bob");
  await alice.context.addCookies(await bob.context.cookies());
  await alice.page.goto("/library");
  await expect.poll(() => draftKeys(alice.page)).toEqual([]);

  // Files that waited for a sign-in are there once, for the address that it leads to
  const page = await visitor();
  await page.goto("/new");
  await page.getByTestId("files").setInputFiles({ name: "AGENTS.md", mimeType: "text/markdown", buffer: Buffer.from("DROPPED\r\n") });
  await page.getByRole("button", { name: "Sign in to save" }).click();
  await page.getByLabel("Email").fill("dropper@example.com");
  await page.getByRole("button", { name: "Send me a sign-in link" }).click();
  await expect(page).toHaveURL("/signin?sent=1");
  await openMail(page, "dropper@example.com");
  await expect(page.getByRole("heading", { name: "One item to save" })).toBeVisible();
  await expect(page).toHaveURL("/new");
  expect((await draftKeys(page)).filter((key) => key.startsWith("new "))).toEqual([]);
  const again = await page.context().newPage();
  await again.goto("/new?draft=1");
  await expect(again.getByRole("heading", { name: "Add to your library" })).toBeVisible();
  await expect(again.getByRole("heading", { name: "One item to save" })).toHaveCount(0);
});

test("a server that is busy: the page counts down, can be stopped, and loses nothing", async ({ person }) => {
  const { page, item, collection, files } = await person();
  const place = await collection("Things");
  const busy = { status: 429, headers: { "Retry-After": "2" }, json: { error: "rate_limited", message: "Too many requests.", details: { retryAfterSeconds: 2 } } };
  let [refuse, running, most] = [1, 0, 0];
  await page.route(/\/api\/v2\/items(\/\w+\/versions)?$/, async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    most = Math.max(most, ++running);
    if (refuse-- > 0) await route.fulfill(busy);
    else await route.fulfill({ response: await route.fetch() });
    running--;
  });
  await page.goto(`/new?collection=${place.id}`);
  await page.getByTestId("files").setInputFiles(["one", "two", "three"].map((name) => ({ name: `${name}.zip`, mimeType: "application/zip", buffer: Buffer.from(writeZip(skill(name))) })));
  await page.getByRole("button", { name: "Save 3 items" }).click();
  await expect(page.getByText("The server is busy")).toBeVisible();
  await expect(page.getByText(/Saving continues by itself in [12] seconds?/)).toBeVisible();
  await expect(page.getByText("3 items saved")).toBeVisible();
  // One upload after the other: the server takes two at a time from one account
  expect(most).toBe(1);

  const made = await item(place.id, skill("edited"));
  await page.goto(`/c/${place.id}/${made.id}/edit`);
  await write(page, "Still here.");
  refuse = 1000;
  await page.getByRole("button", { name: "Save as version 2" }).click();
  await page.getByRole("button", { name: "Stop waiting" }).click();
  await expect(page.getByText("You stopped the wait. What is not saved yet is still here.")).toBeVisible();
  await expect(page.locator(".cm-content")).toContainText("Still here.");
  refuse = 1;
  await page.getByRole("button", { name: "Save as version 2" }).click();
  await expect(page.getByText("Saved as version 2")).toBeVisible();
  expect((await files(made))["SKILL.md"]).toContain("Still here.");
});

test("a role that is gone changes nothing, and a terminal cannot be let in after the sign-out", async ({ person }) => {
  const { email, page, promote } = await person();
  await promote();
  await page.goto("/admin");
  await database((db) => db.query(`UPDATE "User" SET "role" = 'user' WHERE "email" = $1`, [email]));
  const open = page.getByLabel("Allow new accounts");
  await open.click();
  await expect(page.getByText("You are no longer an admin")).toBeVisible();
  await expect(open).toBeChecked();

  const login = await (await fetch(`${ORIGIN}/api/v2/cli/logins`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ codeChallenge: "a".repeat(43), machine: "laptop", role: "write", scope: "all", expiresInDays: 30 }) })).json();
  await page.goto(`/signin?cli=${login.loginId}`);
  await page.getByLabel("Code from the terminal").fill(login.code);
  await database((db) => db.query(`DELETE FROM "Session" WHERE "userId" = (SELECT "id" FROM "User" WHERE "email" = $1)`, [email]));
  await page.getByRole("button", { name: "Sign this terminal in" }).click();
  await expect(page.getByText("You are signed out. Sign in again in another tab, then try again here.")).toBeVisible();
  await expect(page.getByLabel("Code from the terminal")).toHaveValue(login.code);
});
