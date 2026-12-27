import "fake-indexeddb/auto";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import ConfirmPage from "@/app/signin/confirm/page";
import SignIn from "@/app/signin/page";
import { forgetDrafts, Session } from "@/lib/drafts";

// A sign-in takes the drafts of other accounts out of the browser. The page of the mail link says so before it, and so does the sign-in page, because GitHub and Google lead straight in.

vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => new Map() }));
vi.mock("@/server/web", () => ({ visitor: async () => ({ rt: { site: { name: "Lynx" }, origin: "https://prompts.example.com", signIn: { github: {}, google: {} } }, who: {}, me: null }), one: () => undefined, shown: (work: unknown) => work }));
vi.mock("@/server/admin", () => ({ signupIsOpen: async () => true }));
vi.mock("@/server/lists", () => ({}));
vi.mock("@/server/cli-logins", () => ({}));
beforeEach(async () => { await new Promise((done) => { indexedDB.deleteDatabase("lynxprompt-drafts").onsuccess = done; }); sessionStorage.clear(); });
afterEach(cleanup);

const open = async () => render(await ConfirmPage({ searchParams: Promise.resolve({ token: "t", email: "bob@example.com" }) }));
const keep = (item: string) => new Session("ann", item).keep({ note: "Secret words" });

it.each([
  [1, "1 unsaved draft is kept in this browser", "If another account wrote it, this sign-in deletes it. To keep it, sign in as that account and save it first."],
  [2, "2 unsaved drafts are kept in this browser", "This sign-in deletes those that another account wrote. To keep them, sign in as that account and save them first."],
])("says before the button what becomes of %i", async (drafts, title, text) => {
  for (let i = 0; i < drafts; i++) expect(await keep(`item${i}`)).toBe("kept");
  await open();
  const notice = (await screen.findByText(title)).closest(".notice")!;
  expect(notice.textContent).toBe(title + text);
  expect(notice.compareDocumentPosition(screen.getByRole("button", { name: "Sign in" })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(document.body.textContent).not.toMatch(/ann|item0|Secret/);
});

it("says it on the sign-in page too, before the buttons of GitHub and Google", async () => {
  expect(await keep("item")).toBe("kept");
  const page = await SignIn({ searchParams: Promise.resolve({}) });
  render(<>{page.props.children}</>);
  const notice = (await screen.findByText("1 unsaved draft is kept in this browser")).closest(".notice")!;
  for (const name of ["Continue with GitHub", "Continue with Google"]) expect(notice.compareDocumentPosition(screen.getByRole("button", { name })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

it("says nothing when there is none", async () => {
  await keep("item");
  await forgetDrafts("ann");
  const count = vi.spyOn(IDBObjectStore.prototype, "count");
  await open();
  await waitFor(() => expect(count).toHaveBeenCalled());
  await new Promise((done) => setTimeout(done, 50));
  expect(screen.queryByText(/unsaved draft/)).toBeNull();
});
