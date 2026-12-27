import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { AxeBuilder } from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { expect, file, skill, test } from "./journey";

// What only a browser can tell: colours, sizes, and what covers what.

/** What axe finds with the rules that `accessible` leaves out, because they are off or not serious. */
async function found(page: Page, rules: string[], where = "body"): Promise<string[]> {
  const { violations } = await new AxeBuilder({ page }).include(where).withRules(rules).analyze();
  return violations.flatMap((v) => v.nodes.map((n) => `${v.id}: ${n.target.join(" ")}`));
}

/** Presses Tab while the focus stays inside `list`. Names each stop, and those that `bar` covers. */
async function tabs(page: Page, list: string, bar: string) {
  const stops: string[] = [];
  const covered: string[] = [];
  for (let i = 0; i < 80; i++) {
    const at = await page.evaluate(([inside, over]) => {
      const now = document.activeElement!;
      if (!now.closest(inside)) return null;
      const [a, b] = [now.getBoundingClientRect(), document.querySelector(over)!.getBoundingClientRect()];
      return { name: now.getAttribute("aria-label") ?? now.textContent!, hidden: a.bottom > b.top && a.top < b.bottom };
    }, [list, bar]);
    if (!at) break;
    stops.push(at.name);
    if (at.hidden) covered.push(at.name);
    await page.keyboard.press("Tab");
  }
  return { stops, covered };
}

for (const theme of ["dark", "light"]) {
  test(`the search in the editor can be read and pressed in the ${theme} theme`, async ({ person }) => {
    const { page, context, item, collection } = await person();
    const place = await collection("Things");
    const made = await item(place.id, skill("release-notes"));
    await context.addCookies([{ name: "theme", value: theme, url: page.url() }]);
    for (const width of [1280, 360]) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(`/c/${place.id}/${made.id}/edit`);
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await page.locator(".cm-content").click();
      await page.keyboard.press("ControlOrMeta+f");
      for (const name of ["Find", "Replace"]) {
        const field = page.getByRole("textbox", { name, exact: true });
        await field.fill("release");
        const contrast = await field.evaluate((input) => {
          const light = (colour: string) => {
            const [r, g, b] = colour.match(/[\d.]+/g)!.map((part) => Number(part) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
            return 0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05;
          };
          const { color, backgroundColor } = getComputedStyle(input);
          const [a, b] = [light(color), light(backgroundColor)];
          return Math.max(a, b) / Math.min(a, b);
        });
        expect(contrast, `${name} at ${width} px`).toBeGreaterThan(7);
      }
      expect(await found(page, ["target-size", "color-contrast"], ".cm-panel")).toEqual([]);
      // As high as the small buttons beside the name of the file
      const least = (await page.getByRole("button", { name: "Rename", exact: true }).boundingBox())!.height;
      for (const control of await page.locator(".cm-panel :is(input:not([type=checkbox]), button, label)").all()) expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(least - 0.5);
      // The button that closes it lies on top of nothing
      expect(await page.locator(".cm-panel").evaluate((panel) => {
        const close = panel.querySelector("[name=close]")!.getBoundingClientRect();
        return [...panel.querySelectorAll("input, label, button:not([name=close])")].filter((one) => { const r = one.getBoundingClientRect(); return r.right > close.left && r.left < close.right && r.bottom > close.top && r.top < close.bottom; }).length;
      })).toBe(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    }
  });
}

test("a long name of a collection leaves room for the names of its items, and stands in full in the list", async ({ person }) => {
  const { page, item, collection } = await person();
  const place = await collection("Release notes and changelogs for the customer support team in Spain");
  await collection("Release notes and changelogs for the warehouse");
  await item(place.id, skill("weekly-summary-for-managers"));
  for (const width of [1280, 961, 700, 641, 390]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/library");
    expect(await page.locator(".list .title").evaluate((name) => name.getClientRects().length), `lines at ${width} px`).toBe(1);
    expect(await page.locator(".places a > :first-child").evaluateAll((all) => all.filter((name) => name.scrollWidth > name.clientWidth).map((name) => name.textContent)), `cut at ${width} px`).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  }
});

test("the history shows a long note in full", async ({ person }) => {
  const { page, item, collection, save } = await person();
  const place = await collection("Things");
  const made = await item(place.id, skill("notes"));
  await save(made, [file("SKILL.md", "---\nname: notes\ndescription: Newer.\n---\n")], { note: `${"Why this changed. ".repeat(25)}The end.` });
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(`/c/${place.id}/${made.id}?view=history`);
    const note = page.locator(".list .about");
    await expect(note).toContainText("The end.");
    expect(await note.evaluate((box) => box.scrollHeight - box.clientHeight), `hidden at ${width} px`).toBeLessThanOrEqual(1);
  }
});

test("the bar with the save button covers no file that has the focus", async ({ person }) => {
  const { page, item, collection } = await person();
  const place = await collection("Things");
  const made = await item(place.id, skill("many", ...["references", "scripts"].flatMap((folder) => Array.from({ length: 8 }, (_, i) => file(`${folder}/file-${i}.md`, "x\n")))));
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`/c/${place.id}/${made.id}/edit`);
  await expect(page.locator(".cm-content")).toBeVisible();
  await page.locator(".tree summary").first().focus();
  const { stops, covered } = await tabs(page, ".tree", ".savebar");
  expect(stops.length).toBeGreaterThanOrEqual(18);
  expect(covered).toEqual([]);
});

test("the bar with the save button covers no change and no part of the preview that has the focus", async ({ person }) => {
  const { page, item, collection } = await person();
  const place = await collection("Things");
  const blocks = Array.from({ length: 20 }, (_, i) => `\`\`\`\necho ${i}\n\`\`\`\n`).join("\n");
  const made = await item(place.id, skill("many", file("code.md", blocks)));
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`/c/${place.id}/${made.id}/edit`);
  await page.getByRole("button", { name: "code.md", exact: true }).click();
  await page.getByRole("button", { name: "Preview", exact: true }).click();
  await page.locator(".markdown pre").first().focus();
  const preview = await tabs(page, ".markdown", ".savebar");
  expect(preview.stops).toHaveLength(20);
  expect(preview.covered).toEqual([]);

  await page.getByTestId("upload").setInputFiles(Array.from({ length: 12 }, (_, i) => ({ name: `new-${i}.txt`, mimeType: "text/plain", buffer: Buffer.from("x\n") })));
  await page.getByRole("button", { name: "Changes (12)", exact: true }).click();
  await page.locator(".lines.diff").first().focus();
  const changes = await tabs(page, ".stack", ".savebar");
  expect(changes.stops).toHaveLength(12);
  expect(changes.covered).toEqual([]);
});

test("the bar of the selected items covers no row that has the focus", async ({ person }) => {
  const { page, item, collection } = await person();
  const place = await collection("Things");
  for (let i = 0; i < 16; i++) await item(place.id, skill(`item-${i}`));
  await page.setViewportSize({ width: 390, height: 700 });
  await page.goto("/library");
  await page.locator(".list input").first().check();
  await expect(page.locator(".bar")).toBeVisible();
  await page.locator(".list input").first().focus();
  const { stops, covered } = await tabs(page, ".list", ".bar");
  expect(stops).toHaveLength(32);
  expect(covered).toEqual([]);
});

test("with forced colours only the open page and the open view have a line", async ({ person }) => {
  const { page, item, collection } = await person();
  const place = await collection("Things");
  const made = await item(place.id, skill("notes"));
  await page.emulateMedia({ forcedColors: "active" });
  const lined = (where: string) => page.locator(where).evaluateAll((all) => {
    const canvas = getComputedStyle(document.body).backgroundColor;
    return all.filter((one) => { const { borderTopWidth, borderTopColor, borderBottomWidth, borderBottomColor } = getComputedStyle(one); return (borderBottomWidth !== "0px" && borderBottomColor !== canvas) || (borderTopWidth !== "0px" && borderTopColor !== canvas); }).map((one) => one.textContent);
  });
  await page.goto("/library");
  expect(await lined(".top nav a, .menu > summary")).toEqual(["Library"]);
  await page.goto(`/c/${place.id}/${made.id}?view=history`);
  expect(await lined(".tabs a")).toEqual(["History"]);
  // The line below the views stays whole: only the open one lies on it
  expect(await page.locator(".tabs a").evaluateAll((all) => {
    const line = all[0].closest(".tabs")!.getBoundingClientRect().bottom - 1;
    return all.filter((one) => one.getBoundingClientRect().bottom > line + 0.1).map((one) => one.textContent);
  })).toEqual(["History"]);
  // The arrow of the menu points down
  expect(await page.locator(".menu > summary").evaluate((menu) => { const { borderTopColor, borderLeftColor } = getComputedStyle(menu, "::after"); return borderTopColor === borderLeftColor; })).toBe(false);
});

test("the lines that open a file of a new item are high enough to press", async ({ person }, info) => {
  const { page } = await person();
  const folder = join(info.outputDir, "tidy-notes");
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, "SKILL.md"), "---\nname: tidy-notes\ndescription: Tidies notes.\n---\n");
  for (const name of ["a.md", "b.md"]) await writeFile(join(folder, name), "x\n");
  await page.goto("/new");
  await page.getByTestId("folder").setInputFiles(folder);
  await page.getByText("Look at the files", { exact: true }).click();
  await expect(page.locator("details details > summary")).toHaveCount(3);
  expect(await found(page, ["target-size"], "details")).toEqual([]);
});

test("headings follow each other, and each part of a page has a name of its own", async ({ person }) => {
  const { page, item, collection, save, promote } = await person();
  await promote();
  const place = await collection("Things");
  const made = await item(place.id, skill("notes", file("a.txt", "1\n")));
  await save(made, skill("notes", file("a.txt", "2\n")));
  await page.goto("/settings");
  await page.getByRole("button", { name: "New token" }).click();
  await page.getByLabel("Name", { exact: true }).fill("Laptop");
  await page.getByRole("button", { name: "Create token" }).click();
  await expect(page.getByRole("row", { name: /Laptop/ })).toBeVisible();
  const rules = ["heading-order", "landmark-unique"];
  const here = `/c/${place.id}/${made.id}`;
  for (const path of ["/settings", "/admin", here, `${here}?v=1`, `${here}?view=compare`, `${here}/edit`]) {
    await page.goto(path);
    if (path.endsWith("/edit")) {
      await page.getByRole("button", { name: "a.txt" }).click();
      await page.locator(".cm-content").fill("3\n");
      await page.getByRole("button", { name: /^Changes/ }).click();
      await expect(page.getByRole("heading", { name: "1 file changed" })).toBeVisible();
    }
    expect(await found(page, rules), path).toEqual([]);
  }
});
