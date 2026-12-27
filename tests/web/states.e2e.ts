import type { Page } from "@playwright/test";
import { asPage, expect, file, hold, loseAnswer, mailLink, openMail, skill, test } from "./journey";
import { writeZip } from "../../packages/core/src";

// What a page says and does while it waits, and when an answer is missing.

/** Presses a button again 500 ms after the first press, from inside the page: while the next page loads, Playwright finds no element. Gives what the button showed. */
async function pressesAgain(page: Page, first: string) {
  const said = page.waitForEvent("console", (m) => m.text().startsWith("SAW "));
  await page.evaluate((name) => {
    const find = (text: string) => [...document.querySelectorAll("button")].find((one) => one.textContent === text)!;
    const button = find(name);
    button.addEventListener("click", () => setTimeout(() => {
      const saw = { text: button.textContent, off: button.matches(":disabled"), seen: button.checkVisibility() };
      button.click();
      button.closest("dialog")?.dispatchEvent(new Event("cancel", { cancelable: true }));
      console.info("SAW " + JSON.stringify(saw));
    }, 500), { once: true });
  }, first);
  return async () => JSON.parse((await said).text().slice(4));
}

test("a second press while the next page loads does nothing", async ({ person }) => {
  const { page } = await person();
  let sent = 0;
  page.on("request", (request) => { if (request.method() === "POST" && request.url().endsWith("/api/v2/collections")) sent++; });
  const next = await hold(page, /\/c\/\w+$/, "GET");
  await page.getByRole("button", { name: "New collection" }).click();
  await page.getByLabel("Name", { exact: true }).fill("Once");
  const create = page.getByRole("button", { name: "Create collection" });
  const saw = await pressesAgain(page, "Create collection");
  await create.click({ noWaitAfter: true });
  await next.arrived;
  expect(await saw()).toEqual({ text: "Create collection", off: true, seen: true });
  next.go();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Once");
  expect(sent).toBe(1);
  await page.goBack();
  await page.getByRole("button", { name: "New collection" }).click();
  await expect(create).toBeEnabled();
});

test("a publish whose answer got lost is told at the next press", async ({ person }) => {
  const { page, collection, publicCollection } = await person();
  await publicCollection("Allowed now");
  const place = await collection("Soon open");
  await page.goto(`/c/${place.id}`);
  await page.getByRole("button", { name: "Publish…" }).click();
  await page.getByRole("dialog").getByRole("checkbox").check();
  await loseAnswer(page, /\/publish$/);
  const publish = page.getByRole("button", { name: "Publish for everyone" });
  await publish.click();
  await expect(page.getByText("The server's answer got lost")).toBeVisible();
  await publish.click();
  await expect(page.getByText("This collection is public", { exact: true })).toBeVisible();
  await expect(page).toHaveURL(`/c/${place.id}?published=1`);
});

test("a save that fails or waits says so where the button is", async ({ person }) => {
  const { page, collection } = await person();
  const place = await collection("Things");
  const SIZES = [{ width: 1440, height: 900 }, { width: 1100, height: 800 }, { width: 393, height: 659 }];
  const TOO_LARGE = { error: "request_too_large", message: "Too large.", details: { limit: "requestBytes", max: 6_000_000 } };
  const refuse = (status: number, json: object) => page.route(/\/api\/v2\/items$/, (route) => (route.request().method() === "POST" ? route.fulfill({ status, json }) : route.fallback()));
  for (const size of SIZES) {
    await page.setViewportSize(size);
    await page.goto(`/new?collection=${place.id}`);
    await page.getByRole("button", { name: "Start with an instructions file" }).click();
    const save = page.getByRole("button", { name: "Save", exact: true });
    await refuse(413, TOO_LARGE);
    await save.click();
    await expect(page.getByText("The files are larger than 6 MB in total.")).toBeInViewport({ ratio: 1 });
    await page.unroute(/\/api\/v2\/items$/);
    await refuse(429, { error: "rate_limited", details: { retryAfterSeconds: 60 } });
    await save.click();
    await expect(page.getByRole("button", { name: "Stop waiting" })).toBeInViewport({ ratio: 1 });
    await page.getByRole("button", { name: "Stop waiting" }).click();
    await expect(page.getByText(/^You stopped the wait/)).toBeInViewport({ ratio: 1 });
    await page.unroute(/\/api\/v2\/items$/);
    await page.getByRole("button", { name: "Start over" }).click();
    await page.getByRole("button", { name: "Discard them" }).click();
    await expect(page.getByRole("button", { name: "Start with an instructions file" })).toBeVisible();
  }
  // One of many: the button leads to it
  let posts = 0;
  await page.route(/\/api\/v2\/items$/, (route) => (route.request().method() === "POST" && ++posts === 1 ? route.fulfill({ status: 413, json: TOO_LARGE }) : route.fallback()));
  await page.goto(`/new?collection=${place.id}`);
  await page.getByTestId("files").setInputFiles(["one", "two", "three"].map((name) => ({ name: `${name}.zip`, mimeType: "application/zip", buffer: Buffer.from(writeZip(skill(name))) })));
  await page.getByRole("button", { name: "Save 3 items" }).click();
  // The other two are saved, so the one that is left has its reason at the button
  await expect(page.getByText("The files are larger than 6 MB in total.")).toBeInViewport({ ratio: 1 });
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("3 items saved")).toBeVisible();
});

test("the button behind a mail link sends once, also without scripts", async ({ visitor }) => {
  const page = await visitor();
  const ask = async (email: string) => {
    await page.goto("/signin");
    await page.getByLabel("Email").fill(email);
    await page.getByRole("button", { name: "Send me a sign-in link" }).click();
    await expect(page).toHaveURL("/signin?sent=1");
    return mailLink(email);
  };
  const plain = await visitor({ javaScriptEnabled: false });
  await ask("plain-line@example.com");
  await openMail(plain, "plain-line@example.com");
  await expect(plain).toHaveURL("/library");

  await page.goto(await ask("slow-line@example.com"));
  const post = await hold(page, /\/api\/auth\/callback\/email$/);
  const saw = await pressesAgain(page, "Sign in");
  await page.getByRole("button", { name: "Sign in", exact: true }).click({ noWaitAfter: true });
  await post.arrived;
  expect(await saw()).toEqual({ text: "Signing in…", off: true, seen: true });
  post.go();
  await expect(page).toHaveURL("/library");
});

test("a download and an item of a read link say that they are on their way", async ({ person, visitor }) => {
  const { page, item, collection } = await person();
  const place = await collection("Shared");
  const made = await item(place.id, [file("AGENTS.md", "Text\n")], "instructions");
  const archive = new RegExp(`/items/${made.id}/archive`);
  const link = await (await page.request.post("/api/v2/tokens", { headers: await asPage(page), data: { name: "Guest", role: "read_link", scope: "collection", collectionId: place.id, expiresInDays: 1 } })).json();
  const guest = await visitor();
  await guest.goto(`/share#${link.secret}`);
  const files = await hold(guest, archive, "GET");
  await guest.getByRole("button", { name: "AGENTS.md" }).click();
  await files.arrived;
  await expect(guest.getByRole("listitem").getByText("Opening…")).toBeVisible();
  files.go();
  await expect(guest.getByRole("button", { name: "Back to all items" })).toBeVisible();

  await page.goto("/settings");
  const first = await hold(page, /\/api\/v2\/me$/, "GET");
  await page.getByRole("link", { name: "Export with all versions" }).click();
  await first.arrived;
  await expect(page.getByText("Asking the server for the download…")).toBeVisible();
  first.go();
  await expect(page.getByText(/^The download starts/)).toBeVisible();
});
