import { fireEvent, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { file, HEAD, openEditor } from "./editor-page";

vi.mock("@/components/code-editor", () => ({ CodeEditor: ({ value }: { value: string }) => <pre data-testid="text">{value}</pre> }));
afterEach(() => { vi.unstubAllGlobals(); sessionStorage.clear(); });

// The browser says nothing about the folder of an uploaded file
it("an upload replaces the file in its folder, and says when that is not clear", async () => {
  await openEditor([
    file("SKILL.md", HEAD), file("scripts/timeline.py", "old", true),
    file("a/same.md", "a"), file("b/same.md", "b"),
    file("top.md", "old"), file("a/top.md", "a"),
  ]);
  const list = ["timeline.py", "same.md", "top.md", "fresh.md"].map((name) => Object.assign(new File([`new ${name}`], name), { arrayBuffer: async () => new TextEncoder().encode(`new ${name}`).buffer }));
  fireEvent.change(screen.getByTestId("upload"), { target: { files: list } });
  await screen.findByText("4 files loaded");
  expect(screen.getByText(/^Added/).textContent).toBe("Added same.md, fresh.md.");
  expect(screen.getByText(/^Replaced/).textContent).toBe("Replaced scripts/timeline.py, top.md.");
  expect(screen.getByText(/more than one folder/).textContent).toBe("same.md is at the top now, because more than one folder has a file with this name. These did not change: a/same.md, b/same.md.");
  // The replaced file is open. It keeps its mark
  expect(screen.getByTestId("text").textContent).toBe("new timeline.py");
  expect(screen.getByLabelText<HTMLInputElement>("Executable").checked).toBe(true);
  expect(screen.getAllByRole("button", { name: /timeline\.py/ })).toHaveLength(1);
});
