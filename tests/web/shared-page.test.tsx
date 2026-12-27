import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Shared } from "@/components/shared";
import { writeZip } from "../../packages/core/src/zip";

// What a visitor of a read link takes along.

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); window.history.replaceState(null, "", "/"); });

it.each([["Café: tidy notes", "Café-tidy-notes-2.zip"], ["\u3164 ?", "0a-2.zip"]])("the zip of %j has a name that a person knows, or the id when nothing is left of it", async (name, file) => {
  const at = "2026-01-01T00:00:00.000Z";
  const item = { id: "0a", collectionId: "c", kind: "skill", name, description: null, version: 2, size: 1, fileCount: 1, createdAt: at, updatedAt: at, manifest: { files: [{ path: "SKILL.md", size: 1, sha256: "", executable: false }] } };
  const zip = writeZip([{ path: "SKILL.md", data: new TextEncoder().encode("---\nname: a\ndescription: b\n---\n"), executable: false }]);
  const answers: Record<string, () => Response> = {
    "/me": () => Response.json({ readLink: { collectionId: "c", expiresAt: at } }),
    "/collections/c": () => Response.json({ id: "c", name: "Tools", description: null }),
    "/items": () => Response.json({ data: [item], nextCursor: null }),
    "/items/0a/archive": () => new Response(zip as BodyInit, { headers: { "X-Item-Version": "2" } }),
  };
  vi.stubGlobal("fetch", async (address: string) => answers[address.replace("/api/v2", "").split("?")[0]]());
  Object.assign(URL, { createObjectURL: () => "blob:a", revokeObjectURL: () => {} });
  const names: string[] = [];
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) { names.push(this.download); });

  window.history.replaceState(null, "", `/share#lpr_${"a".repeat(64)}`);
  render(<Shared origin="https://prompts.example.com" />);
  fireEvent.click((await screen.findByRole("list")).querySelector("button")!);
  fireEvent.click(await screen.findByRole("button", { name: "Download the zip" }));
  expect(names).toEqual([file]);
});
