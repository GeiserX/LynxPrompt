import { readFile } from "node:fs/promises";
import { openZip } from "../../packages/core/src";
import { expect, file, skill, test } from "./journey";

// What a page says has to be true, also later and in another tab.

test("a long history: every version has one before it, and any two can be compared", async ({ person }) => {
  const { page, item, collection, save } = await person();
  const place = await collection("Things");
  let now = await item(place.id, skill("long", file("n.md", "1\n")));
  const here = `/c/${place.id}/${now.id}`;
  await page.goto(`${here}?saved=1`);
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  for (let i = 2; i <= 27; i++) now = await save(now, [file("n.md", `${i}\n`)]);
  // The address of an old success says nothing about a version that somebody else saved
  await page.reload();
  await expect(page.locator(".facts")).toContainText("Version 27");
  await expect(page.getByText(/^Saved/)).toHaveCount(0);

  await page.goto(`${here}?view=history`);
  await expect(page.getByRole("link", { name: "What changed in version 3", exact: true })).toBeVisible();
  await page.getByRole("link", { name: "What changed in version 3", exact: true }).click();
  await expect(page.locator(".diff .add")).toHaveText(["+3"]);
  await page.goto(`${here}?view=compare&from=1&to=99`);
  await expect(page.getByText("There is no version 99")).toBeVisible();
  await page.goto(`${here}?view=history`);
  await page.getByRole("button", { name: "Delete version 3", exact: true }).click();
  await expect(page.getByText(/Earlier backups keep a copy until/)).toBeVisible();
});

test("a read link shows and downloads the same files, survives a reload, and says when it has ended", async ({ person, visitor }) => {
  const { page, item, collection, save } = await person();
  const place = await collection("For the design team");
  const made = await item(place.id, skill("shared-skill"));
  await page.goto(`/c/${place.id}`);
  await page.getByLabel("For whom").fill("Design team");
  await page.getByRole("button", { name: "Create a read link" }).click();
  const link = await page.locator(".notice .command code").innerText();

  const guest = await visitor();
  await guest.goto(link);
  await guest.getByRole("button", { name: "shared-skill" }).click();
  await expect(guest.getByRole("heading", { level: 1, name: "shared-skill" })).toBeVisible();
  // One entry of the browser holds the secret: the one that the person opened
  expect(new URL(guest.url()).hash).toBe("");
  await save(made, [file("new.txt", "new\n")]);
  const download = guest.waitForEvent("download");
  await guest.getByRole("button", { name: "Download the zip" }).click();
  const done = await download;
  expect(done.suggestedFilename()).toBe("shared-skill-1.zip");
  expect(openZip(await readFile(await done.path()), Infinity).map((e) => e.shown)).toEqual(["SKILL.md"]);
  // A reload of the item goes back to the link, which still opens
  await guest.reload();
  await expect(guest.getByRole("button", { name: "shared-skill" })).toBeVisible();
  await expect(guest).toHaveURL(link);

  await page.getByRole("button", { name: "Revoke Design team" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Revoke" }).click();
  await expect(page.locator("main")).not.toContainText(link);
  await expect(page.getByRole("heading", { name: "Read links" })).toBeFocused();
  await guest.getByRole("button", { name: "shared-skill" }).click();
  await expect(guest.getByText("This read link does not work.")).toBeVisible();
  await expect(guest.locator("main")).not.toContainText("signed out");
});

test("a new description leaves the place in the repository alone", async ({ person }) => {
  const { page, item, collection } = await person();
  const place = await collection("Things");
  const read = async (id: string) => (await (await page.request.get(`/api/v2/items/${id}`)).json()).repositoryPath;
  for (const repositoryPath of ["", null, "packages/web"]) {
    const made = await item(place.id, [file("AGENTS.md", "# Rules\n")], "instructions", { repositoryPath });
    await page.goto(`/c/${place.id}/${made.id}`);
    await page.getByRole("button", { name: "Edit details" }).click();
    await page.getByLabel(/^Description/).fill("Says more");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    // The page has loaded again by itself, so the next one does not run into it
    await expect(page.locator("main p", { hasText: "Says more" })).toBeVisible();
    expect(await read(made.id)).toBe(repositoryPath);
  }
});

test("a wrong name or a text that is too long can be mended where it was typed", async ({ person }) => {
  const { page } = await person();
  await page.goto("/new");
  await page.getByRole("button", { name: /instruction/i }).first().click();
  const name = page.getByLabel(/name/i).first();
  await name.fill("sub/AGENTS.md");
  await expect(page.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
  await name.fill("AGENTS.md");
  const text = page.locator("textarea").first();
  await text.fill("x".repeat(300_000));
  await expect(text).toBeVisible();
  await text.fill("# Rules\n");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("AGENTS.md");
});

test("a command stands only where it works", async ({ person, visitor }) => {
  const { page, item, collection } = await person();
  const place = await collection("Things");
  const command = async (files: ReturnType<typeof skill>, kind: string, more = {}) => {
    const made = await item(place.id, files, kind, more);
    await page.goto(`/c/${place.id}/${made.id}`);
    await expect(page.getByRole("heading", { name: "Install" })).toBeVisible();
    return (await page.locator(".command code").allInnerTexts()).map((c) => c.replace(/.*\/c\/\w+\/\w+/, "…"));
  };
  expect(await command(skill("a"), "skill")).toEqual(["…", "… -g"]);
  expect(await command([file("reviewer.md", "---\nname: reviewer\ndescription: b\n---\n")], "agent")).toEqual(["…", "… -g --for claude-code"]);
  await page.goto(`/c/${place.id}`);
  await expect(page.locator(".command code").first()).toHaveText(new RegExp(`^npx lynxprompt pull http://localhost:\\d+/c/${place.id}$`));
  expect(await command([file("notes.md", "Loose\n")], "instructions")).toEqual([]);
  await page.goto(`/c/${place.id}`);
  await expect(page.getByRole("link", { name: "notes.md" }).first()).toBeVisible();
  await expect(page.locator(".command code", { hasText: "pull" })).toHaveCount(0);
  const guest = await visitor();
  await guest.goto("/");
  await expect(guest.locator(".command code")).toContainText("npx lynxprompt pull");
  await expect(guest.getByRole("button", { name: /^Copy/ })).toHaveCount(0);
});

test("an old version and both sides of a comparison can be downloaded", async ({ person }) => {
  const { page, item, collection, save } = await person();
  const first = await item((await collection("Things")).id, skill("sides", file("n.md", "one\n")));
  await save(await save(first, [file("n.md", "two\n")]), [file("n.md", "three\n")]);
  const text = async (label: string) => {
    const download = page.waitForEvent("download");
    await page.getByRole("link", { name: label }).click();
    const done = await download;
    expect(done.suggestedFilename()).toBe(`sides-${label.split(" ").at(-1)}.zip`);
    return openZip(await readFile(await done.path()), Infinity).find((e) => e.shown === "n.md")!.unpack(100)!.toString("utf8");
  };
  const here = `/c/${first.collectionId}/${first.id}`;
  await page.goto(`${here}?v=1`);
  expect(await text("Download version 1")).toBe("one\n");
  await page.goto(`${here}?view=compare&from=2&to=3`);
  expect([await text("Download version 2"), await text("Download version 3")]).toEqual(["two\n", "three\n"]);
});

test("the button of a download stays where it is when the page says that it starts", async ({ person }) => {
  const { page, item, collection } = await person();
  const made = await item((await collection("Things")).id, skill("still", file("n.md", "one\n")));
  const zip = page.getByRole("link", { name: "Download the zip" });
  const said = page.getByText("The download starts.");
  for (const width of [1280, 360]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(`/c/${made.collectionId}/${made.id}`);
    const [before, row] = [(await zip.boundingBox())!, (await page.locator(".head", { has: zip }).last().boundingBox())!];
    if (width === 1280) expect(Math.abs(before.x + before.width - row.x - row.width)).toBeLessThan(1);
    await Promise.all([page.waitForEvent("download"), zip.click()]);
    await expect(said).toBeVisible();
    expect(await zip.boundingBox()).toEqual(before);
    expect((await said.boundingBox())!.y).toBeGreaterThanOrEqual(before.y + before.height);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
});

test("a read link shows what is there now, and a second try does not get between the item and the link", async ({ person, visitor }) => {
  const { page, item, collection, save } = await person();
  const place = await collection("Shared");
  const made = await item(place.id, skill("newest"));
  await page.goto(`/c/${place.id}`);
  await page.getByLabel("For whom").fill("A friend");
  await page.getByRole("button", { name: "Create a read link" }).click();
  const link = await page.locator(".notice .command code").innerText();
  const guest = await visitor();
  await guest.goto(link);
  const open = guest.getByRole("button", { name: "newest" });
  await open.click();
  await expect(guest.getByText("Shared with you, version 1")).toBeVisible();
  await guest.getByRole("button", { name: "Back to all items" }).click();
  await save(made, [file("new.txt", "new\n")]);
  // The browser shows what was open. A new choice asks the server
  await guest.goForward();
  await expect(guest.getByText("Shared with you, version 1")).toBeVisible();
  await guest.goBack();
  await open.click();
  await expect(guest.getByText("Shared with you, version 2")).toBeVisible();
  await guest.goBack();

  await guest.route(/\/archive$/, (route) => route.abort(), { times: 2 });
  for (let i = 0; i < 2; i++) {
    await open.click();
    await expect(guest.getByText("The server did not answer.")).toBeVisible();
  }
  await open.click();
  await expect(guest.getByText("Shared with you, version 2")).toBeVisible();
  await guest.reload();
  await expect(open).toBeVisible();
  await expect(guest).toHaveURL(link);
});

test("the own name can be set back, and the page says who sees it", async ({ person }) => {
  const { page } = await person();
  await page.goto("/settings");
  const name = page.getByLabel("Your name");
  const form = page.locator("form", { has: name });
  await expect(form).toContainText("every program that has a token of yours");
  for (const value of ["Alice", "Bob", "Alice"]) {
    await name.fill(value);
    await form.getByRole("button", { name: "Save" }).click();
    await expect(form.getByText("Saved.")).toBeVisible();
    await expect(form.getByRole("button", { name: "Save" })).toBeDisabled();
    expect((await (await page.request.get("/api/v2/me")).json()).account.name).toBe(value);
  }
});

test("files that come while others are read are not read behind the back of the page", async ({ person }) => {
  const { page } = await person();
  await page.goto("/new");
  await page.evaluate(() => {
    const real = Blob.prototype.arrayBuffer;
    let go!: () => void;
    const held = new Promise<void>((done) => (go = done));
    const read: string[] = [];
    Object.assign(window, { go, read });
    Blob.prototype.arrayBuffer = async function () { read.push((this as File).name); await held; return real.call(this); };
  });
  const files = page.getByTestId("files");
  await files.setInputFiles({ name: "AGENTS.md", mimeType: "text/markdown", buffer: Buffer.from("First\n") });
  await expect(page.getByText("Reading the files…")).toBeVisible();
  await files.setInputFiles({ name: "CLAUDE.md", mimeType: "text/markdown", buffer: Buffer.from("Second\n") });
  const drop = await page.evaluateHandle(() => { const transfer = new DataTransfer(); transfer.items.add(new File(["Third\n"], "GEMINI.md")); return transfer; });
  await page.locator("body").dispatchEvent("drop", { dataTransfer: drop });
  await page.evaluate(() => (window as unknown as { go: () => void }).go());
  await expect(page.getByRole("heading", { name: "One item to save" })).toBeVisible();
  await expect(page.getByLabel("File name")).toHaveValue("AGENTS.md");
  expect(await page.evaluate(() => (window as unknown as { read: string[] }).read)).toEqual(["AGENTS.md"]);
});

test("on a phone a tap leads to the opened file and to the changes, and a wide window stays at the top", async ({ person }) => {
  const { page, item, collection, save } = await person();
  const made = await item((await collection("Things")).id, skill("tap", file("clean.py", "print(1)\n".repeat(60))));
  await save(made, [file("clean.py", "print(2)\n".repeat(60))]);
  const address = `/c/${made.collectionId}/${made.id}`;
  const top = () => page.evaluate(() => scrollY);
  await page.setViewportSize({ width: 393, height: 659 });
  await page.goto(address);
  await page.getByRole("link", { name: "Go to the files" }).click();
  await expect(page.getByRole("navigation", { name: "Files" })).toBeInViewport({ ratio: 1 });
  await page.getByRole("navigation", { name: "Files" }).getByRole("link", { name: "clean.py" }).click();
  await expect(page.getByRole("heading", { name: "clean.py" })).toBeInViewport();
  await page.goto(`${address}?view=history`);
  await page.getByRole("link", { name: "What changed in version 2" }).click();
  await expect(page.getByText("print(1)").first()).toBeInViewport();
  await page.goto(`${address}?view=compare`);
  await page.getByRole("button", { name: "Compare" }).click();
  await expect(page).toHaveURL(/#changes$/);
  await expect(page.getByText("print(1)").first()).toBeInViewport();
  await page.setViewportSize({ width: 1280, height: 500 });
  await page.goto(address);
  await expect(page.getByRole("link", { name: "Go to the files" })).toBeHidden();
  await page.getByRole("navigation", { name: "Files" }).getByRole("link", { name: "clean.py" }).click();
  await expect(page.getByRole("heading", { name: "clean.py" })).toBeAttached();
  expect(await top()).toBe(0);
});
