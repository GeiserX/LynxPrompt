import { describe, it, expect } from "vitest";
import { publicRepositoryPath } from "@/lib/repository-path";

// What a reader who is not the owner sees of a blueprint's repository path:
// never the owner's folders, always enough of the tool's path for `lynxp pull`
// and the web download to put the file where its tool reads it

describe("publicRepositoryPath", () => {
  it("drops the owner's folders and keeps the tool's path", () => {
    expect(publicRepositoryPath("clients/acme-secret/CRUSH.md")).toBe("CRUSH.md");
    expect(publicRepositoryPath("clients/acme-secret/.gemini/commands/deploy.toml")).toBe(".gemini/commands/deploy.toml");
    expect(publicRepositoryPath("clients/acme-secret/.junie/AGENTS.md")).toBe(".junie/AGENTS.md");
    expect(publicRepositoryPath("clients/acme-secret/.cursor/rules/sub/style.mdc")).toBe(".cursor/rules/sub/style.mdc");
    expect(publicRepositoryPath("clients\\acme-secret\\.tabnine\\guidelines\\project.md")).toBe(".tabnine/guidelines/project.md");
    expect(publicRepositoryPath("clients/acme-secret/.warp/.mcp.json")).toBe(".warp/.mcp.json");
    expect(publicRepositoryPath("clients/acme-secret/.codex/agents/reviewer.toml")).toBe(".codex/agents/reviewer.toml");
  });

  it("gives two rules in different subfolders different paths", () => {
    expect(publicRepositoryPath("a/.cursor/rules/frontend/style.mdc")).not.toBe(publicRepositoryPath("a/.cursor/rules/backend/style.mdc"));
  });

  it("hides a path no tool reads", () => {
    expect(publicRepositoryPath("clients/acme-secret/notes.md")).toBeNull();
    expect(publicRepositoryPath("clients/acme-secret/.gemini/commands/readme.txt")).toBeNull();
    expect(publicRepositoryPath(null)).toBeNull();
  });
});
