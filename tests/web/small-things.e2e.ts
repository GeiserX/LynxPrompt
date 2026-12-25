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
  await expect(page.getByText(/Backups that were made before keep a copy/)).toBeVisible();
});

test("a read link shows and downloads the same files, survives a reload, and says when it has ended", async ({ person, visitor }) => {
  const { page, item, collection, save } = await person();
  const place = await collection("For the design team");
  const made = await item(place.id, skill("shared-skill"));
  await page.goto(`/c/${place.id}`);
  await page.getByLabel("For whom").fill("Design team");
  await page.getByRole("button", { name: "Make a read link" }).click();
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
  expect(done.suggestedFilename()).toBe(`${made.id}-1.zip`);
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
  await expect(guest.getByText("This read link does not work any more.")).toBeVisible();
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
