import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { openZip, writeZip } from "../../packages/core/src";
import { accessible, database, expect, file, mailLink, openMail, ORIGIN, skill, test, write } from "./journey";

const names = (bytes: Buffer) => openZip(bytes, Infinity).map((e) => e.shown);

test("a folder of skills from the first page to the install command, with the sign-in in between", async ({ visitor }, info) => {
  const folder = join(info.outputDir, "skills");
  for (const [path, text] of [
    ["one/SKILL.md", "---\nname: one\ndescription: The first.\n---\nOne\n"], ["one/scripts/run.sh", "#!/bin/sh\necho one\n"],
    ["two/SKILL.md", "---\nname: two\ndescription: The second.\n---\nTwo\n"], ["two/.DS_Store", "x"], ["README.md", "Not part of a skill\n"],
  ]) {
    await mkdir(dirname(join(folder, path)), { recursive: true });
    await writeFile(join(folder, path), text);
  }
  const page = await visitor();
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("One place for the files that steer your coding agents");
  await page.getByTestId("folder").setInputFiles(folder);
  await expect(page.getByRole("heading", { name: "2 items to save" })).toBeVisible();
  await expect(page.getByText("1 file or folder left out")).toBeVisible();
  await expect(page.getByText("1 file not used")).toBeVisible();
  await accessible(page);
  await page.getByRole("button", { name: "Sign in to save" }).click();

  await page.getByLabel("Email").fill("folder@example.com");
  await page.getByRole("button", { name: "Send me a sign-in link" }).click();
  await expect(page).toHaveURL("/signin?sent=1");
  await openMail(page, "folder@example.com");
  // The files waited in the browser
  await expect(page.getByRole("heading", { name: "2 items to save" })).toBeVisible();
  await expect(page.getByText("You are signed in, but nothing is saved yet")).toBeVisible();
  // So did the names of what is not used
  await expect(page.getByText("1 file not used")).toBeVisible();
  await page.getByRole("button", { name: "Save 2 items" }).click();
  await expect(page.getByText("2 items saved")).toBeVisible();
  await expect(page.getByText("1 file not used")).toBeVisible();
  await page.getByRole("link", { name: "Open the collection" }).click();
  await expect(page.locator(".command code")).toHaveText(new RegExp(`npx lynxprompt pull ${ORIGIN}/c/[0-9a-f]{32}$`));
  await page.getByRole("link", { name: "one", exact: true }).click();
  await page.getByRole("link", { name: "run.sh" }).click();
  await expect(page.locator(".lines")).toContainText("echo one");
});

test("the link in the mail works once", async ({ person, visitor }) => {
  const { email, context } = await person();
  const other = await visitor();
  await openMail(other, email);
  await expect(other).toHaveURL("/signin?error=Verification");
  await expect(other.getByText("It was already used, its 15 minutes are over")).toBeVisible();
  // The one who is signed in stays so
  expect((await context.request.get("/api/v2/me")).status()).toBe(200);
});

test("the page of a mail link signs nobody in by itself", async ({ visitor }) => {
  const page = await visitor();
  await page.goto("/signin?to=%2Fnew");
  await page.getByLabel("Email").fill("reader@example.com");
  await page.getByRole("button", { name: "Send me a sign-in link" }).click();
  await expect(page).toHaveURL("/signin?sent=1");
  await expect(page.getByText("We sent a link to reader@example.com.")).toBeVisible();
  const link = await mailLink("reader@example.com");
  // A program that opens every link in a mail
  const program = await visitor();
  const asked: string[] = [];
  program.on("request", (request) => asked.push(request.url()));
  await program.goto(link);
  await expect(program.getByText("reader@example.com")).toBeVisible();
  await accessible(program);
  await program.waitForLoadState("networkidle");
  expect(asked.filter((url) => !url.startsWith(ORIGIN))).toEqual([]);
  expect(await program.locator("a").evaluateAll((all) => all.map((a) => (a as HTMLAnchorElement).origin))).toEqual([ORIGIN]);
  expect((await program.request.get("/api/v2/me")).status()).toBe(401);
  // To open the address of the form is no way in either
  await program.goto(link.replace("/signin/confirm", "/api/auth/callback/email"));
  await expect(program).toHaveURL("/signin?error=Verification");
  // The link still works for the person, who comes out where they wanted to go
  const referers: string[] = [];
  page.on("request", (request) => { void request.allHeaders().then((all) => referers.push(all.referer ?? ""), () => {}); });
  await page.goto(link);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL("/new");
  // No page and no file that the browser asked for on the way got to know the token
  await page.waitForLoadState("networkidle");
  expect(referers.length).toBeGreaterThan(3);
  expect(referers.filter((referer) => referer.includes("token"))).toEqual([]);
  expect((await page.request.get("/api/v2/me")).status()).toBe(200);
  await program.goto("/signin/confirm?email=reader%40example.com");
  await expect(program).toHaveURL("/signin?error=Verification");
});

test("the sign-in waits for its script, so no address ever holds the mail address", async ({ visitor }) => {
  const page = await visitor();
  let go!: () => void;
  const released = new Promise<void>((done) => (go = done));
  await page.route(/\/_next\/static\/.*\.js/, async (route) => { await released; await route.continue(); });
  await page.goto("/signin?to=%2Fnew", { waitUntil: "commit" });
  await expect(page.getByLabel("Email")).toBeDisabled();
  await expect(page.getByRole("button", { name: "Send me a sign-in link" })).toBeDisabled();
  go();
  await page.getByLabel("Email").fill("early@example.com");
  await page.getByRole("button", { name: "Send me a sign-in link" }).click();
  await expect(page).toHaveURL("/signin?sent=1");
});

test("the page for what is not there leads back after the sign-in", async ({ person, visitor }) => {
  const { email, item, collection } = await person();
  const made = await item((await collection("Mine")).id, skill("my-notes"));
  const page = await visitor();
  await page.goto(`/c/${made.collectionId}/${made.id}?view=history`);
  await page.locator("main").getByRole("link", { name: "Sign in" }).click();
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Send me a sign-in link" }).click();
  await expect(page).toHaveURL("/signin?sent=1");
  await openMail(page, email);
  await expect(page).toHaveURL(`/c/${made.collectionId}/${made.id}?view=history`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("my-notes");
});

test("a mail link that is too old", async ({ visitor }) => {
  const page = await visitor();
  await page.goto("/signin");
  await page.getByLabel("Email").fill("late@example.com");
  await page.getByRole("button", { name: "Send me a sign-in link" }).click();
  await expect(page).toHaveURL("/signin?sent=1");
  const link = await mailLink("late@example.com");
  await database((db) => db.query(`UPDATE "VerificationToken" SET "expires" = now() - interval '1 second' WHERE "identifier" = 'late@example.com'`));
  await page.goto(link);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByText("Ask for a new one.")).toBeVisible();
  expect((await page.request.get("/api/v2/me")).status()).toBe(401);
});

test.describe("a way in that does not open", () => {
  for (const [code, text] of [["TooManyTries", "Wait a minute"], ["SignupClosed", "does not accept new ones"], ["Failed", "The server could not sign you in"], ["Other", "The sign-in did not work"], ["constructor", "The sign-in did not work"], ["__proto__", "The sign-in did not work"]]) {
    test(`says why: ${code}`, async ({ visitor }) => {
      const page = await visitor();
      await page.goto(`/signin?error=${code}`);
      await expect(page.locator("main").getByRole("alert")).toContainText(text);
      await expect(page.getByLabel("Email")).toBeVisible();
    });
  }
});

test("a zip that is dropped on the page", async ({ person }) => {
  const { page } = await person();
  await page.goto("/new");
  const zip = [...writeZip(skill("from-a-zip", file("notes/a.md", "A\n")).map((f) => ({ ...f, path: `from-a-zip/${f.path}` })))];
  const data = await page.evaluateHandle((bytes) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([new Uint8Array(bytes)], "from-a-zip.zip", { type: "application/zip" }));
    return transfer;
  }, zip);
  await page.locator("body").dispatchEvent("drop", { dataTransfer: data });
  await expect(page.getByRole("heading", { name: "from-a-zip" })).toBeVisible();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { level: 1, name: "from-a-zip" })).toBeVisible();
  await expect(page.locator(".command code").first()).toContainText("npx lynxprompt pull");
});

test("two files edited, a draft that survives, a new version, the comparison and the way back", async ({ person }) => {
  const { page, item, collection } = await person();
  const place = await collection("Web team");
  const made = await item(place.id, skill("release-notes", file("format.md", "One line each\n")));
  await page.goto(`/c/${place.id}/${made.id}`);
  await page.getByRole("link", { name: "Edit files" }).click();
  await write(page, "Second text.");
  await page.getByRole("button", { name: "format.md" }).click();
  await write(page, "Newest first");
  await expect(page.getByText("2 files changed. A draft is kept in this browser.")).toBeVisible();
  await accessible(page);

  await page.reload();
  await expect(page.getByText("Your draft is back")).toBeVisible();
  await page.getByRole("button", { name: "Changes (2)" }).click();
  await expect(page.locator(".diff .add")).toHaveText([/Second text\./, /Newest first/]);
  await page.getByLabel("What did you change?").fill("Says the order");
  await page.getByRole("button", { name: "Save as version 2" }).click();
  await expect(page.getByText("Saved as version 2")).toBeVisible();

  await page.getByRole("link", { name: "History" }).click();
  await expect(page.getByText("Says the order")).toBeVisible();
  await page.getByRole("link", { name: "What changed" }).click();
  await expect(page.locator(".diff .add")).toHaveText([/Second text\./, /Newest first/]);
  await page.getByRole("link", { name: "History" }).click();
  await page.getByRole("button", { name: "Restore version 1" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Restore version 1" }).click();
  await expect(page.getByText("Version 1 is back, as version 3")).toBeVisible();
  await expect(page.locator(".markdown")).not.toContainText("Second text.");
  // The draft went with the save
  await page.getByRole("link", { name: "Edit files" }).click();
  await expect(page.getByText("No changes yet.")).toBeVisible();
});

test("a file added, renamed, made executable and deleted in the editor", async ({ person }) => {
  const { page, item, collection } = await person();
  const place = await collection("Things");
  const made = await item(place.id, skill("files", file("old.md", "Old\n")));
  await page.goto(`/c/${place.id}/${made.id}/edit`);
  await page.getByRole("button", { name: "Add a file" }).click();
  await page.getByLabel("Path of the file").fill("../run.sh");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.getByText("The path holds . or .. as a folder.")).toBeVisible();
  await page.getByLabel("Path of the file").fill("scripts/go.sh");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await write(page, "#!/bin/sh");
  await page.getByLabel("Executable").check();
  await page.getByRole("button", { name: "Rename" }).click();
  await page.getByLabel("Path of the file").fill("scripts/run.sh");
  await page.getByRole("dialog").getByRole("button", { name: "Rename" }).click();
  await page.getByRole("button", { name: "old.md" }).click();
  await page.getByRole("button", { name: "Delete" }).click();
  await expect(page.getByRole("button", { name: "Bring back old.md" })).toBeVisible();
  // Without its main file a skill is none
  await page.getByRole("button", { name: "SKILL.md" }).click();
  await page.getByRole("button", { name: "Delete" }).click();
  await expect(page.getByText("A skill needs a file SKILL.md at the top")).toBeVisible();
  await expect(page.getByRole("button", { name: "Save as version 2" })).toBeDisabled();
  await page.getByRole("button", { name: "Bring back SKILL.md" }).click();
  await page.keyboard.press("Tab");
  await page.getByRole("button", { name: "Save as version 2" }).click();
  await expect(page.getByText("Saved as version 2")).toBeVisible();
  const { manifest } = await (await page.request.get(`/api/v2/items/${made.id}`)).json();
  expect(manifest.files.map((f: { path: string; executable: boolean }) => [f.path, f.executable])).toEqual([["SKILL.md", false], ["scripts/run.sh", true]]);
});

test("a newer version is never overwritten", async ({ person }) => {
  const { page, item, collection, save } = await person();
  const place = await collection("Things");
  const made = await item(place.id, skill("both", file("a.md", "a\n"), file("b.md", "b\n")));
  await page.goto(`/c/${place.id}/${made.id}/edit`);
  await page.getByRole("button", { name: "a.md" }).click();
  await write(page, "mine");
  // Another browser changes another file: both fit together
  const second = await save(made, [file("b.md", "theirs b\n")]);
  await page.getByRole("button", { name: "Save as version 2" }).click();
  await expect(page.getByText("Version 2 was saved while you were editing")).toBeVisible();
  // It names what came together without a question
  await expect(page.getByText("Taken from version 2, where only that version has changes: b.md")).toBeVisible();
  await expect(page.getByText("Kept as you have it, where only you have changes: a.md")).toBeVisible();
  // And now the same file
  await save(second, [file("a.md", "theirs a\n")]);
  await page.getByRole("button", { name: "Save as version 3" }).click();
  await expect(page.getByRole("heading", { name: "Version 3 was saved while you were editing" })).toBeFocused();
  await accessible(page);
  await page.getByLabel("Keep mine").check();
  await page.getByRole("button", { name: "Use these files" }).click();
  await page.getByRole("button", { name: "Save as version 4" }).click();
  await expect(page.getByText("Saved as version 4")).toBeVisible();
  const read = async (path: string) => { await page.getByRole("link", { name: path }).click(); return page.locator(".markdown").innerText(); };
  expect(await read("a.md")).toBe("a mine");
  expect(await read("b.md")).toBe("theirs b");
});

test("several items into another collection", async ({ person }) => {
  const { page, item, collection } = await person();
  const [from, to] = [await collection("From"), await collection("Empty")];
  for (const name of ["one", "two", "three"]) await item(from.id, skill(name));
  await page.goto("/library");
  await page.getByLabel("Select one").check();
  await page.getByLabel("Select three").check();
  await page.getByRole("button", { name: "Move…" }).click();
  await page.getByLabel("To", { exact: true }).selectOption(to.id);
  await accessible(page);
  await page.getByRole("button", { name: "Move to Empty" }).click();
  await expect(page).toHaveURL(`/c/${to.id}`);
  await expect(page.locator(".list .title")).toHaveCount(2);
  await expect(page.locator(".list")).toContainText("one");
  await expect(page.locator(".list")).toContainText("three");
});

test("a collection that becomes public, is read without an account, and becomes private again", async ({ person, visitor }) => {
  const admin = await person("admin");
  await admin.promote();
  const { email, page, item, collection } = await person("author");
  const place = await collection("Shared tools");
  const made = await item(place.id, skill("open-notes", file("run.sh", "#!/bin/sh\n", true), file("deploy.md", `key: ${"AKIA" + "A".repeat(16)}\n`)));
  await page.goto(`/c/${place.id}`);
  await expect(page.getByRole("heading", { name: "Publishing is off for your account" })).toBeVisible();

  await admin.page.goto(`/admin?q=${email}`);
  await accessible(admin.page);
  await admin.page.getByLabel("Can publish").click();
  // It shows what the server has stored
  await expect(admin.page.getByLabel("Can publish")).toBeChecked();

  const guest = await visitor();
  expect((await guest.goto(`/c/${place.id}/${made.id}`))!.status()).toBe(404);
  await page.reload();
  await page.getByRole("button", { name: "Publish…" }).click();
  await expect(page.getByText("Files marked as executable")).toBeVisible();
  await expect(page.getByText("Text that looks like a password or key")).toBeVisible();
  await expect(page.getByRole("button", { name: "Publish for everyone" })).toBeDisabled();
  await accessible(page);
  await page.getByLabel("I looked at the files, and everyone may read them").check();
  await page.getByRole("button", { name: "Publish for everyone" }).click();
  await expect(page.getByText("This collection is public")).toBeVisible();

  await guest.goto("/public");
  await guest.getByRole("link", { name: "open-notes" }).click();
  await expect(guest.getByRole("heading", { level: 1, name: "open-notes" })).toBeVisible();
  await expect(guest.getByRole("link", { name: "Edit files" })).toHaveCount(0);
  await expect(guest.getByRole("link", { name: "History" })).toHaveCount(0);
  await expect(guest.locator("body")).not.toContainText(email);
  // Whoever may read an item can still not edit it
  expect((await admin.page.goto(`/c/${place.id}/${made.id}`))!.status()).toBe(200);
  expect((await admin.page.goto(`/c/${place.id}/${made.id}/edit`))!.status()).toBe(404);

  // A save into a public collection shows its files first
  await page.goto(`/c/${place.id}/${made.id}/edit`);
  await write(page, "More.");
  await page.getByRole("button", { name: "Save as version 2" }).click();
  await expect(page.getByRole("heading", { name: "This collection is public" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Save version 2 for everyone" })).toBeDisabled();
  await page.getByLabel("I looked at the files, and everyone may read them").check();
  await page.getByRole("button", { name: "Save version 2 for everyone" }).click();
  await expect(page.getByText("Saved as version 2")).toBeVisible();

  await page.goto(`/c/${place.id}`);
  await page.getByRole("button", { name: "Make private" }).click();
  await page.getByRole("button", { name: "Make it private" }).click();
  await expect(page.getByText("This collection is private again")).toBeVisible();
  expect((await guest.goto(`/c/${place.id}/${made.id}`))!.status()).toBe(404);
});

test("a read link opens one collection, and ends when it is revoked", async ({ person, visitor }) => {
  const { page, item, collection } = await person();
  const place = await collection("For the design team");
  await item(place.id, skill("shared-skill", file("notes.md", "Read me\n")));
  await page.goto(`/c/${place.id}`);
  await page.getByLabel("For whom").fill("Design team");
  await page.getByRole("button", { name: "Create a read link" }).click();
  const link = await page.locator(".notice .command code").innerText();
  expect(link).toMatch(new RegExp(`^${ORIGIN}/share#lpr_[0-9a-f]{64}$`));

  const guest = await visitor();
  const asked: string[] = [];
  guest.on("request", (request) => asked.push(request.url() + JSON.stringify(request.headers().referer ?? "")));
  await guest.goto(link);
  await expect(guest.getByRole("heading", { level: 1, name: "For the design team" })).toBeVisible();
  await guest.getByRole("button", { name: "shared-skill" }).click();
  await guest.getByRole("button", { name: "notes.md" }).click();
  await expect(guest.locator(".markdown")).toHaveText("Read me");
  await accessible(guest);
  const download = guest.waitForEvent("download");
  await guest.getByRole("button", { name: "Download the zip" }).click();
  expect(names(await readFile(await (await download).path()))).toEqual(["SKILL.md", "notes.md"]);
  await guest.goBack();
  await expect(guest.getByRole("button", { name: "shared-skill" })).toBeVisible();
  // The secret is in no address that a server sees, and stays nowhere
  const secret = link.split("#")[1];
  expect(asked.filter((url) => url.includes(secret))).toEqual([]);
  expect(await guest.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }, document.cookie]))).not.toContain(secret);

  await page.getByRole("button", { name: "Revoke" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Revoke" }).click();
  await expect(page.getByRole("button", { name: "Revoke" })).toHaveCount(0);
  await guest.reload();
  await expect(guest.getByText("This read link does not work.")).toBeVisible();
});

test("the export, and the ways to delete", async ({ person }) => {
  const { email, page, item, collection } = await person();
  const place = await collection("Old things");
  const made = await item(place.id, skill("goes-away"));
  await page.goto("/settings");
  const download = page.waitForEvent("download");
  await page.getByRole("link", { name: "Export with all versions" }).click();
  expect(names(await readFile(await (await download).path())).some((name) => name.endsWith("/SKILL.md"))).toBe(true);
  await expect(page.getByText("The download starts.")).toBeVisible();

  await page.goto(`/c/${place.id}`);
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(page.getByText("It still holds 1 item. Move or delete it first.")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Delete", exact: true })).toBeFocused();
  await page.goto(`/c/${place.id}/${made.id}`);
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(page.getByText("This deletes 1 file and its one version.")).toBeVisible();
  await page.getByRole("button", { name: "Delete the item" }).click();
  await expect(page.getByText("Nothing in here yet")).toBeVisible();
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await page.getByRole("button", { name: "Delete the collection" }).click();
  await expect(page).toHaveURL("/library");

  await page.goto("/settings");
  await page.getByRole("button", { name: "Delete the account…" }).click();
  await expect(page.getByRole("button", { name: "Delete everything" })).toBeDisabled();
  await page.getByLabel(`Type ${email} to continue`).fill(email);
  await page.getByRole("button", { name: "Delete everything" }).click();
  await expect(page).toHaveURL("/");
  await expect(page.getByRole("status").filter({ hasText: "Your account and everything in it are deleted from this server." })).toBeVisible();
  await expect(page.getByRole("link", { name: "Sign in" })).toBeVisible();
});

test("a token is shown once, works, and ends", async ({ person }) => {
  const { page, context } = await person();
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: ORIGIN });
  await page.goto("/settings");
  await page.getByRole("button", { name: "New token" }).click();
  await page.getByLabel("Name", { exact: true }).fill("Build server");
  await accessible(page);
  await page.getByRole("button", { name: "Create token" }).click();
  const secret = await page.locator(".notice .secret code").innerText();
  // The dialog is gone, so the person reaches the secret
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByRole("button", { name: "Copy token" }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(secret);
  const status = async () => (await fetch(`${ORIGIN}/api/v2/me`, { headers: { authorization: `Bearer ${secret}` } })).status;
  expect(await status()).toBe(200);
  await page.reload();
  await expect(page.locator("body")).not.toContainText(secret);
  await page.getByRole("button", { name: "Revoke" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Revoke" }).click();
  await expect(page.getByText("Build server is revoked.")).toBeVisible();
  await expect(page.getByText("No active tokens or read links.")).toBeVisible();
  expect(await status()).toBe(401);
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page.getByRole("link", { name: "Sign in" })).toBeVisible();
  await expect(page.getByText("You are signed out.")).toBeVisible();
  expect((await context.request.get("/api/v2/me")).status()).toBe(401);
});

test("a terminal that asks to sign in", async ({ person }) => {
  const { page } = await person();
  const login = await (await fetch(`${ORIGIN}/api/v2/cli/logins`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ codeChallenge: createHash("sha256").update("a".repeat(43)).digest("base64url"), machine: "laptop", role: "write", scope: "all", expiresInDays: 30 }) })).json();
  await page.goto(`/signin?cli=${login.loginId}`);
  await expect(page.getByText("laptop")).toBeVisible();
  await accessible(page);
  await page.getByLabel("Code from the terminal").fill(login.code);
  await page.getByLabel("It may").selectOption("read");
  await page.getByRole("button", { name: "Sign this terminal in" }).click();
  await expect(page.getByText("The terminal is signed in")).toBeVisible();
});

test("an old address leads its reader to the item and tells others nothing", async ({ person, visitor }) => {
  const { page, item, collection } = await person();
  const place = await collection("Things");
  const made = await item(place.id, skill("moved"));
  await page.goto(`/blueprints/bp_${made.id}`);
  await expect(page).toHaveURL(`/c/${place.id}/${made.id}`);
  const guest = await visitor();
  expect((await guest.goto(`/blueprints/bp_${made.id}`))!.status()).toBe(404);
  await expect(guest.getByRole("heading", { level: 1 })).toBeVisible();
});

test("text from a file is text", async ({ person }) => {
  const { page, item, collection } = await person();
  const place = await collection("Things");
  const bad = "<script>window.hit = 1</script>\n\n<img src=x onerror=\"window.hit = 1\">\n\n![a picture](https://example.com/spy.png)\n\n[click](javascript:window.hit=1) and [web](https://example.com/)\n\nleft\u202eright\n";
  const made = await item(place.id, [file("AGENTS.md", bad)], "instructions", { name: "<b>bad</b>\u200b name", description: "<img src=x onerror=window.hit=1>" });
  const outside: string[] = [];
  page.on("request", (request) => { if (!request.url().startsWith(ORIGIN)) outside.push(request.url()); });
  for (const path of [`/c/${place.id}/${made.id}`, `/c/${place.id}/${made.id}?source=1&file=AGENTS.md`, `/c/${place.id}`, "/library"]) {
    await page.goto(path);
    await expect(page.locator("main")).toContainText("<b>bad</b>");
    await expect(page.locator("main b, main img, main script:not([nonce])")).toHaveCount(0);
  }
  await page.goto(`/c/${place.id}/${made.id}`);
  await expect(page.locator(".markdown")).toContainText("<script>");
  await expect(page.locator(".markdown a")).toHaveAttribute("href", "https://example.com/");
  await expect(page.locator(".hidden-character").first()).toBeVisible();
  await page.goto(`/c/${place.id}/${made.id}/edit`);
  await expect(page.locator(".cm-specialChar")).toBeVisible();
  await page.getByRole("button", { name: "Preview" }).click();
  await expect(page.locator(".markdown")).toContainText("<script>");
  expect(await page.evaluate(() => (window as { hit?: number }).hit)).toBeUndefined();
  expect(outside).toEqual([]);
  // A text that is made to go deep takes no page down
  for (const text of [">".repeat(5_000), "- ".repeat(5_000), "[".repeat(5_000)]) {
    const deep = await item(place.id, [file("AGENTS.md", text)], "instructions", { name: "deep" });
    expect((await page.goto(`/c/${place.id}/${deep.id}`))!.status()).toBe(200);
    await expect(page.getByRole("heading", { level: 1, name: "deep" })).toBeVisible();
  }
});

test("an address of Auth.js leads where it says, and never to another site", async ({ person, visitor }) => {
  const { page } = await person();
  for (const [wanted, there] of [["/settings", "/settings"], [`${ORIGIN}/new`, "/new"], ["https://example.com/", "/"], ["/\\example.com", "/"]]) {
    await page.goto(`/auth/signin?callbackUrl=${encodeURIComponent(wanted)}`);
    await expect(page, wanted).toHaveURL(ORIGIN + there);
  }
  const guest = await visitor();
  await guest.goto("/signin?callbackUrl=%2Fsettings");
  await guest.getByLabel("Email").fill("wants-settings@example.com");
  await guest.getByRole("button", { name: "Send me a sign-in link" }).click();
  await expect(guest).toHaveURL("/signin?sent=1");
  await openMail(guest, "wants-settings@example.com");
  await expect(guest).toHaveURL("/settings");
});

test("a second mail leads to the terminal like the first one", async ({ visitor }) => {
  const page = await visitor();
  const login = await (await fetch(`${ORIGIN}/api/v2/cli/logins`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ codeChallenge: createHash("sha256").update("b".repeat(43)).digest("base64url"), machine: "second-mail", role: "read", scope: "all", expiresInDays: 30 }) })).json();
  const ask = async () => {
    await page.getByLabel("Email").fill("second@example.com");
    await page.getByRole("button", { name: "Send me a sign-in link" }).click();
    await expect(page).toHaveURL("/signin?sent=1");
  };
  await page.goto(`/signin?cli=${login.loginId}`);
  await ask();
  const first = await mailLink("second@example.com");
  await page.getByRole("link", { name: "ask again" }).click();
  await expect(page).toHaveURL("/signin?again=1");
  await ask();
  await expect.poll(() => mailLink("second@example.com")).not.toBe(first);
  await openMail(page, "second@example.com");
  await expect(page).toHaveURL(`/signin?cli=${login.loginId}`);
  await expect(page.getByText("second-mail")).toBeVisible();
});
