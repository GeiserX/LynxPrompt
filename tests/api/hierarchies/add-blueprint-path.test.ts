import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockUpdate = vi.fn();

// Passkeys are not under test here: every session counts as verified.
vi.mock("@/lib/passkey-session", () => ({
  getPasskeyStatus: vi.fn().mockResolvedValue({ required: false, verified: true }),
}));
vi.mock("next-auth", () => ({
  getServerSession: vi.fn().mockResolvedValue({ user: { id: "user_1" } }),
}));
vi.mock("@/lib/auth", () => ({ authOptions: {} }));
vi.mock("@/lib/db-users", () => ({
  prismaUsers: {
    hierarchy: { findUnique: async () => ({ userId: "user_1", name: "repo" }) },
    userTemplate: { findUnique: async () => ({ userId: "user_1", hierarchyId: null, name: "root" }), update: mockUpdate },
  },
}));

async function add(repositoryPath: string) {
  const { POST } = await import("@/app/api/hierarchies/[id]/blueprints/route");
  return POST(
    new NextRequest("https://lynxprompt.com/api/hierarchies/ha_h1/blueprints", {
      method: "POST",
      body: JSON.stringify({ blueprintId: "bp_tpl_1", repositoryPath }),
    }),
    { params: Promise.resolve({ id: "ha_h1" }) }
  );
}

describe("POST /api/hierarchies/[id]/blueprints repository path", () => {
  beforeEach(() => {
    mockUpdate.mockReset().mockImplementation(async ({ data }) => ({ id: "tpl_1", name: "root", type: "AGENTS_MD", ...data }));
  });

  it("stores a relative path with / separators", async () => {
    expect((await add("packages\\core\\AGENTS.md")).status).toBe(200);
    expect(mockUpdate.mock.calls[0][0].data.repositoryPath).toBe("packages/core/AGENTS.md");
  });

  it("refuses a path that leaves the repository", async () => {
    expect((await add("a\\..\\..\\AGENTS.md")).status).toBe(400);
    expect(mockUpdate).not.toHaveBeenCalled();
  });
});
