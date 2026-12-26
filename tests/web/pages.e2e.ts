import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { accessible, expect, file, skill, test, type Person } from "./journey";

// Every page, narrow and wide, dark and light: nothing sticks out, axe finds
// nothing serious, and the console stays empty.

// Without a hyphen or a space, at which a browser could break the line by itself
const LONG = `${"a_name_without_any_space_".repeat(6)} دليل كتابة التقارير`;

async function filled({ collection, item, save, promote }: Person) {
  await promote();
  const place = await collection("Web team");
  const made = await item(place.id, skill("release-notes", file("scripts/collect.sh", "#!/bin/sh\ngit log\n", true), file(`${"deep/".repeat(12)}${"n".repeat(120)}.md`, `${"x".repeat(400)}\n`)));
  await save(made, [file("SKILL.md", "---\nname: release-notes\ndescription: Newer.\n---\n\n| A | B |\n|---|---|\n| 1 | 2 |\n")], { note: LONG });
  await item(place.id, [file("AGENTS.md", "# Rules\n")], "instructions", { name: LONG, description: LONG });
  const here = `/c/${place.id}/${made.id}`;
  return ["/library", "/new", `/c/${place.id}`, here, `${here}?view=history`, `${here}?view=compare`, `${here}/edit`, "/settings", "/admin"];
}
const OPEN = ["/", "/public", "/share", "/signin", "/signin?sent=1", "/signin?error=Verification", "/signin/confirm?token=t&email=somebody%40example.com", "/security", "/nothing"];

for (const width of [360, 1440]) {
  for (const theme of ["dark", "light"]) {
    test(`every page at ${width} px in the ${theme} theme`, async ({ person, visitor }) => {
      test.setTimeout(150_000);
      const me = await person();
      const looks = async (page: Person["page"], paths: string[]) => {
        await page.setViewportSize({ width, height: 800 });
        await page.context().addCookies([{ name: "theme", value: theme, url: page.url() === "about:blank" ? "http://localhost" : page.url() }]);
        for (const path of paths) {
          await page.goto(path);
          if (path.endsWith("/edit")) await expect(page.locator(".cm-content")).toBeVisible();
          await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
          await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
          expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), `${path} is wider than the window`).toBeLessThanOrEqual(0);
          await accessible(page);
        }
      };
      await looks(me.page, await filled(me));
      await looks(await visitor(), OPEN);
    });
  }
}

/** Words on the page that a line break cuts in two. */
const broken = (page: Person["page"], where: string) => page.locator(where).evaluateAll((all) => all.flatMap((box) => {
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  const cut: string[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) for (const word of node.textContent!.matchAll(/[\p{L}\p{N}]+/gu)) {
    const range = document.createRange();
    range.setStart(node, word.index);
    range.setEnd(node, word.index + word[0].length);
    if (new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size > 1) cut.push(word[0]);
  }
  return cut;
}));

for (const width of [360, 1280]) {
  test(`buttons and names keep their words whole at ${width} px`, async ({ person }) => {
    const { page, item, collection, promote } = await person();
    await promote();
    await page.setViewportSize({ width, height: 800 });
    const place = await collection("For the design team");
    const made = await item(place.id, skill("tidy-notes", file("a.txt", "one\n")));
    await page.goto("/settings");
    await page.getByRole("button", { name: "New token" }).click();
    await page.getByLabel("Name", { exact: true }).fill("Second machine");
    await page.getByRole("button", { name: "Create token" }).click();
    // A token is no command, so it has no prompt in front
    await expect(page.locator(".notice .command code")).toHaveText(/^lp_/);
    expect(await page.locator(".notice .command code").evaluate((code) => getComputedStyle(code, "::before").content)).toBe("none");
    await expect(page.getByRole("row", { name: /Second machine/ })).toBeVisible();
    expect(await broken(page, ".table td, .table th, .table button")).toEqual([]);
    await page.goto("/admin");
    expect(await broken(page, ".table button, .table th, .table .words > :not(small)")).toEqual([]);
    await page.goto(`/c/${place.id}/${made.id}/edit`);
    await page.getByRole("button", { name: "a.txt" }).click();
    await page.locator(".cm-content").fill("two\n");
    await expect(page.getByRole("button", { name: "Undo changes" })).toBeVisible();
    expect(await broken(page, ".actions.tight")).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  });
}

test("an example takes the focus to what it made", async ({ person }) => {
  const { page } = await person();
  await page.goto("/new");
  await page.getByRole("button", { name: "Start with a skill" }).press("Enter");
  await expect(page.getByRole("heading", { name: "One item to save" })).toBeFocused();
});

test("the keyboard reaches everything", async ({ person }) => {
  const { page, item, collection } = await person();
  const place = await collection("Things");
  const made = await item(place.id, skill("keys"));
  await page.goto(`/c/${place.id}/${made.id}`);
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "Skip to the content" })).toBeFocused();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "Library" }).last()).toBeFocused();
  // A dialog keeps the focus and gives it back
  await page.getByRole("button", { name: "Edit details" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByLabel("Name in the library")).toBeVisible();
  for (let i = 0; i < 12; i++) await page.keyboard.press("Tab");
  expect(await page.evaluate(() => document.activeElement === document.body || !!document.activeElement?.closest("dialog"))).toBe(true);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Edit details" })).toBeFocused();
  // The editor does not hold the Tab key
  await page.goto(`/c/${place.id}/${made.id}/edit`);
  await page.locator(".cm-content").focus();
  await page.keyboard.press("Tab");
  await expect(page.getByLabel("What did you change?")).toBeFocused();
});

test("a long library, the largest item, and a drop of 500 files", async ({ person }, info) => {
  test.setTimeout(150_000);
  const { page, item, collection } = await person();
  const place = await collection("Many");
  // More than one page of the list. One account may send two at a time.
  await Promise.all([0, 1].map(async (worker) => { for (let i = worker; i < 120; i += 2) await item(place.id, skill(`item-${i}`)); }));
  const big = await item(place.id, skill("big", ...Array.from({ length: 99 }, (_, i) => file(`part-${i % 10}/file-${i}.md`, `File ${i}\n`))));
  await page.goto("/library");
  const rows = page.locator(".list .title");
  const first = await rows.count();
  await page.getByRole("button", { name: "Show more" }).click();
  await expect.poll(() => rows.count()).toBeGreaterThan(first);
  await page.getByRole("searchbox").fill("item-77");
  await page.keyboard.press("Enter");
  await expect(rows).toHaveText(["item-77"]);
  await page.goto(`/c/${place.id}/${big.id}/edit`);
  await page.getByText("part-7", { exact: true }).click();
  await page.getByRole("button", { name: "file-77.md" }).click();
  await expect(page.locator(".cm-content")).toContainText("File 77");
  const folder = join(info.outputDir, "many");
  for (let s = 0; s < 10; s++) {
    await mkdir(join(folder, `skill-${s}`), { recursive: true });
    await writeFile(join(folder, `skill-${s}`, "SKILL.md"), `---\nname: skill-${s}\ndescription: One of ten.\n---\n`);
    for (let i = 1; i < 50; i++) await writeFile(join(folder, `skill-${s}`, `${i}.md`), "x\n");
  }
  await page.goto("/new");
  await page.getByTestId("folder").setInputFiles(folder);
  await expect(page.getByRole("heading", { name: "10 items to save" })).toBeVisible();
  await page.getByRole("button", { name: "Save 10 items" }).click();
  await expect(page.getByText("10 items saved")).toBeVisible({ timeout: 60_000 });
});
