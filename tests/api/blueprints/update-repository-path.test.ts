import { describe, it, expect, vi, beforeEach } from "vitest";

const mockFindUnique = vi.fn();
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
    userTemplate: { findUnique: mockFindUnique, update: mockUpdate },
    userTemplateVersion: { create: vi.fn().mockResolvedValue({}) },
  },
}));

async function update(body: Record<string, unknown>) {
  const { PUT } = await import("@/app/api/blueprints/[id]/route");
  return PUT(
    new Request("https://lynxprompt.com/api/blueprints/bp_tpl_1", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id: "bp_tpl_1" }) }
  );
}

function written() {
  expect(mockUpdate).toHaveBeenCalledTimes(1);
  return mockUpdate.mock.calls[0][0].data;
}

// The wizard overwrites a Cloud Sync blueprint with the file it just made;
// `lynxp pull` then writes the blueprint to its stored repository path.
describe("PUT /api/blueprints/[id] repository path", () => {
  beforeEach(() => {
    mockFindUnique.mockReset();
    mockUpdate.mockReset();
    mockFindUnique.mockResolvedValue({
      userId: "user_1",
      currentVersion: 1,
      content: "# Old\n\nOld instructions for the project.",
      isPublic: false,
      teamId: null,
    });
    mockUpdate.mockImplementation(async ({ data }) => ({ id: "tpl_1", ...data }));
  });

  it("stores the path of the file the wizard overwrote it with", async () => {
    const response = await update({
      content: "# Gemini\n\nNew instructions for the project.",
      type: "GEMINI_MD",
      repositoryPath: "GEMINI.md",
    });
    expect(response.status).toBe(200);
    expect(written().repositoryPath).toBe("GEMINI.md");
  });

  it.each(["../outside/AGENTS.md", ".github/workflows/ci.yml", 7])("answers 400 to %j and saves nothing", async (repositoryPath) => {
    const response = await update({ name: "Renamed blueprint", repositoryPath });
    expect(response.status).toBe(400);
    expect((await response.json()).error).toMatch(/^Repository path must be a relative path/);
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it("still clears the path", async () => {
    expect((await update({ repositoryPath: "" })).status).toBe(200);
    expect(written().repositoryPath).toBeNull();
  });

  it("does not let a path stored under older rules block an edit that leaves it alone", async () => {
    const repositoryPath = ".github/workflows/old.md";
    mockFindUnique.mockResolvedValue({
      userId: "user_1", currentVersion: 1, content: "# Old\n\nOld instructions.", isPublic: false, teamId: null, repositoryPath,
    });
    expect((await update({ name: "Renamed blueprint", repositoryPath })).status).toBe(200);
    expect(written().name).toBe("Renamed blueprint");
    expect(written()).not.toHaveProperty("repositoryPath");
    expect(mockFindUnique.mock.calls[0][0].select.repositoryPath).toBe(true);
  });

  it("leaves the stored path alone when the edit does not send one", async () => {
    await update({ name: "Renamed blueprint" });
    expect(written()).not.toHaveProperty("repositoryPath");
  });
});
