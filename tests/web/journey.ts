import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { resolve } from "node:path";
import { AxeBuilder } from "@axe-core/playwright";
import { expect, test as base, type BrowserContext, type Page, type Route } from "@playwright/test";
import { openZip, writeZip, type FileContent } from "../../packages/core/src";
import { withClient } from "../server/databases";

export { expect } from "@playwright/test";

// What the journeys share: people who sign in, their items, and an ear for errors.

export const PORT = Number(process.env.SITE_PORT ?? 3000);
export const ORIGIN = `http://localhost:${PORT}`;

export const file = (path: string, text: string | Uint8Array, executable = false): FileContent => ({ path, data: Buffer.from(text as string), executable });
export const skill = (name: string, ...more: FileContent[]) => [file("SKILL.md", `---\nname: ${name}\ndescription: Made for ${name}.\n---\n\n# ${name}\n\nFirst text.\n`), ...more];

/** The link in the newest mail. */
export async function mailLink(email: string): Promise<string> {
  let link = "";
  await expect.poll(async () => (link = await (await fetch(`http://127.0.0.1:${PORT + 1}/?to=${email}`)).text())).not.toBe("");
  return link;
}
/** Follows the mail to a session: the link opens a page, and its button signs in. */
export async function openMail(page: Page, email: string): Promise<void> {
  await page.goto(await mailLink(email));
  await page.getByRole("button", { name: "Sign in" }).click();
}

/** For what only time or an operator does. */
export const database = <T>(work: Parameters<typeof withClient<T>>[1]): Promise<T> => withClient(process.env.SITE_OWNER_URL!, work);

/** What a page of this browser sends with a write. */
export const asPage = async (page: Page) => ({ origin: ORIGIN, "x-for-account": (await (await page.request.get("/api/v2/me")).json()).account.id as string });

type Collection = { id: string; name: string; updatedAt: string };
type Item = { id: string; collectionId: string; version: number };
export type Person = {
  email: string; page: Page; context: BrowserContext;
  collection: (name: string) => Promise<Collection>;
  item: (collectionId: string, files: FileContent[], kind?: string, more?: object) => Promise<Item>;
  /** Saves as another browser would, without the page noticing. */
  save: (item: Item, files: FileContent[], more?: object) => Promise<Item>;
  /** Makes the account an admin, like an operator does. */
  promote: () => Promise<void>;
  /** An empty collection that everyone can read. */
  publicCollection: (name: string) => Promise<Collection>;
  /** The files of the current version as the server has them, each as its bytes in latin1. */
  files: (item: { id: string }) => Promise<Record<string, string>>;
};

type Fixtures = { visitor: (options?: Parameters<import("@playwright/test").Browser["newContext"]>[0]) => Promise<Page>; person: (name?: string) => Promise<Person> };

export const test = base.extend<Fixtures>({
  visitor: async ({ browser }, use) => {
    const contexts: BrowserContext[] = [];
    const errors: string[] = [];
    await use(async (options) => {
      // Each one has its own address, so nobody uses up the tries of another
      const address = `10.${[...randomBytes(3)].join(".")}`;
      const context = await browser.newContext({ baseURL: ORIGIN, colorScheme: "dark", extraHTTPHeaders: { "x-forwarded-for": address }, ...options });
      contexts.push(context);
      context.on("console", (message) => {
        // Several journeys want to see a page or the API answer 4xx. A missing picture, script or font is an error.
        const wanted = /status of 4\d\d/.test(message.text()) && !/\.\w+$|\/_next\//.test(new URL(message.location().url, ORIGIN).pathname);
        // Only a journey that breaks a connection on purpose sees this one
        const broken = /net::ERR_FAILED/.test(message.text());
        if (["error", "warning"].includes(message.type()) && !wanted && !broken) errors.push(`${message.page()?.url()}: ${message.text()} ${message.location().url}`);
      });
      context.on("weberror", (error) => errors.push(`${error.page()?.url()}: ${error.error().message}`));
      return context.newPage();
    });
    for (const context of contexts) await context.close();
    expect(errors, "errors in the console").toEqual([]);
  },

  person: async ({ visitor }, use) => {
    await use(async (name = "robin") => {
      const email = `${name}-${randomBytes(4).toString("hex")}@example.com`;
      const page = await visitor();
      await page.goto("/signin");
      await page.getByLabel("Email").fill(email);
      await page.getByRole("button", { name: "Send me a sign-in link" }).click();
      await expect(page.getByRole("heading", { name: "Look into your mail" })).toBeVisible();
      await openMail(page, email);
      await expect(page).toHaveURL("/library");
      const headers = await asPage(page);
      const send = async (path: string, more: object) => {
        const answer = await page.request.post(`/api/v2${path}`, { headers, ...more });
        expect(answer.ok(), `${path}: ${await answer.text()}`).toBe(true);
        return answer.json();
      };
      const upload = (meta: object, files: FileContent[]) => ({ multipart: { meta: JSON.stringify(meta), archive: { name: "files.zip", mimeType: "application/zip", buffer: Buffer.from(writeZip(files)) } } });
      const promote = async () => {
        const { account } = await (await page.request.get("/api/v2/me")).json();
        const done = spawnSync(resolve("node_modules/.bin/tsx"), ["src/server/command.ts", "admin", account.id], { encoding: "utf8", env: { ...process.env, DATABASE_OWNER_URL: process.env.SITE_OWNER_URL } });
        expect(done.status, done.stderr).toBe(0);
      };
      const collection = (label: string) => send("/collections", { data: { name: label } });
      return {
        email, page, context: page.context(), collection, promote,
        item: (collectionId, files, kind = "skill", more = {}) => send("/items", upload({ collectionId, kind, ...more }, files)),
        save: async (item, files, more = {}) => (await send(`/items/${item.id}/versions`, upload({ baseVersion: item.version, baseCollectionId: item.collectionId, ...more }, files))).item,
        publicCollection: async (label) => {
          await promote();
          const { account } = await (await page.request.get("/api/v2/me")).json();
          const allowed = await page.request.patch(`/api/v2/admin/users/${account.id}`, { headers, data: { canPublish: true } });
          expect(allowed.ok(), await allowed.text()).toBe(true);
          const made = await collection(label);
          await send(`/collections/${made.id}/publish`, { data: { baseUpdatedAt: made.updatedAt, reviewed: [] } });
          return made;
        },
        files: async ({ id }) => {
          const zip = await (await page.request.get(`/api/v2/items/${id}/archive`, { headers })).body();
          return Object.fromEntries(openZip(zip, Infinity).map((e) => [e.shown, Buffer.from(e.unpack(5_000_000)!).toString("latin1")]));
        },
      };
    });
  },
});

/** No finding that keeps somebody from using the page. */
export async function accessible(page: Page): Promise<void> {
  const { violations } = await new AxeBuilder({ page }).analyze();
  const serious = violations.filter((v) => v.impact === "serious" || v.impact === "critical");
  expect(serious.map((v) => `${v.id}: ${v.nodes.map((n) => `${n.target.join(" ")} ${n.failureSummary}`).join(" | ")}`), page.url()).toEqual([]);
}

/** Puts text at the end of the open file. */
export async function write(page: Page, text: string): Promise<void> {
  const editor = page.locator(".cm-content");
  await editor.click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type(text);
}

/** Somebody else signs in with the browser of `at`. */
export async function signInAs(at: Person, other: Person): Promise<void> {
  await at.context.clearCookies();
  await at.context.addCookies(await other.context.cookies());
}

/** The drafts and the waiting files in this browser, by their keys. */
export const draftKeys = (page: Page): Promise<string[]> => page.evaluate(async () => {
  if (!(await indexedDB.databases()).some((d) => d.name === "lynxprompt-drafts")) return [];
  return new Promise<string[]>((done, failed) => {
    const request = indexedDB.open("lynxprompt-drafts");
    request.onerror = () => failed(request.error);
    request.onsuccess = () => {
      const keys = request.result.transaction("drafts").objectStore("drafts").getAllKeys();
      keys.onsuccess = () => { request.result.close(); done(keys.result.map(String).filter((key) => /^(edit|new) /.test(key))); };
    };
  });
});

/** What the page says while a draft lies in the browser. */
export const KEPT = "A draft is kept in this browser.";
/** Holds the first request that fits until `go`. */
export async function hold(page: Page, address: string | RegExp, method = "POST") {
  let go!: () => void;
  const released = new Promise<void>((done) => (go = done));
  let came!: () => void;
  const arrived = new Promise<void>((done) => (came = done));
  await page.route(address, async (route: Route) => {
    if (route.request().method() !== method) return route.fallback();
    came();
    await released;
    await route.continue();
  });
  return { go, arrived };
}
/** The server does what it was asked, and its answer gets lost. */
export const loseAnswer = (page: Page, address: string | RegExp, method = "POST") => page.route(address, async (route) => {
  if (route.request().method() !== method) return route.fallback();
  await route.fetch();
  await route.abort();
}, { times: 1 });
