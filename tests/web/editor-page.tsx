import "fake-indexeddb/auto";
import { render, screen } from "@testing-library/react";
import { vi } from "vitest";
import { Editor } from "@/components/editor";
import { writeZip } from "../../packages/core/src/zip";
import type { ItemDetail } from "@/lib/types";
import type { FileContent } from "../../packages/core/src/paths";

// The editor of one item with a server that a test can change. Mock `code-editor`
// in the test: the real one needs a browser.

export const file = (path: string, text: string, executable = false): FileContent => ({ path, data: new TextEncoder().encode(text), executable });
export const HEAD = "---\nname: notes\ndescription: d\n---\n";
const at = "2026-01-01T00:00:00.000Z";
export const item: ItemDetail = { id: "i", collectionId: "c", kind: "skill", name: "notes", description: "d", version: 1, size: 1, fileCount: 1, createdAt: at, updatedAt: at, manifest: { files: [] } };

/** `newer` are the files that somebody else saved as version 2 meanwhile. */
export async function openEditor(files: FileContent[], newer?: FileContent[], more: Partial<ItemDetail> = {}) {
  const own = { ...item, ...more };
  const server = { gone: false, down: false };
  const zip = (some: FileContent[]) => Uint8Array.from(writeZip(some));
  const place = { assign: vi.fn(), reload: vi.fn(), pathname: "/c/c/i/edit", search: "", origin: "http://localhost:3000", href: "http://localhost:3000/c/c/i/edit" };
  vi.stubGlobal("location", place);
  vi.stubGlobal("fetch", async (address: string) => {
    if (server.down) throw new TypeError("no network");
    if (server.gone) return Response.json({ error: "not_found" }, { status: 404 });
    if (address.includes("/versions/1/archive")) return new Response(zip(files));
    return address.includes("/archive") ? new Response(zip(newer ?? files), { headers: { "X-Item-Version": newer ? "2" : "1" } }) : Response.json(own);
  });
  render(<Editor item={own} accountId="me" />);
  await screen.findByLabelText(/^What did you change/);
  return { server, place };
}
