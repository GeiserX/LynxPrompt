import { screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Session } from "@/lib/drafts";
import { file, HEAD, item, openEditor } from "./editor-page";

vi.mock("@/components/code-editor", () => ({ CodeEditor: () => null }));
afterEach(() => { vi.unstubAllGlobals(); sessionStorage.clear(); });

it("the choice between two changes of one file says that one of them is left out", async () => {
  await new Session("me", item.id).keep({ baseVersion: 1, files: [file("SKILL.md", `${HEAD}mine`)], note: "" });
  await openEditor([file("SKILL.md", HEAD)], [file("SKILL.md", `${HEAD}theirs`)]);
  expect(screen.getByText(/Choose which side to keep/).textContent).toBe("Nothing is lost and nothing is saved yet. Choose which side to keep for this file. The changes of the other side are not in it then.");
});
