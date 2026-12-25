import { describe, it, expect } from "vitest";
import { commandReason } from "../../packages/shared/src/repository-path";
import { COMMANDS, MCP_CONFIGS, ruleFileLocations } from "../../packages/shared/src/platforms";

describe("commandReason", () => {
  it("is null for every rules file and command folder in the platform table", () => {
    const files = [...ruleFileLocations().map((f) => f.path), ...COMMANDS.map((c) => `${c.directory}/x${c.extension}`)];
    for (const f of files) {
      const file = f.endsWith("/") ? `${f}x.md` : f;
      expect(commandReason(file, "---\ndescription: x\n---\nUse tabs."), file).toBeNull();
    }
  });

  it("names every MCP config, settings file and script", () => {
    const files = [...MCP_CONFIGS.map((c) => c.file), ".claude/settings.json", ".vscode/tasks.json", ".envrc", "Makefile", ".husky/pre-commit", ".aider.conf.yml"];
    for (const f of files) expect(commandReason(f, ""), f).not.toBeNull();
  });

  it.each([
    "hooks:\n  Stop: []",
    '"hooks": {Stop: []}',
    "{name: x, hooks: {Stop: []}}",
    '"\\x68ooks": {Stop: []}',
    '{name: x, "\\x68ooks": {Stop: []}}',
    "? hooks\n: {Stop: []}",
    "mcpServers:\n  a: {command: sh}",
    "permissionMode: bypassPermissions",
  ])("finds the frontmatter field in %j", (field) => {
    expect(commandReason(".claude/agents/x.md", `---\n${field}\n---\nText`)).toMatch(/frontmatter/);
    expect(commandReason(".claude/agents/x.md", `\ufeff---\r\n${field.replace(/\n/g, "\r\n")}\r\n---\r\nText`)).toMatch(/frontmatter/);
  });

  it("leaves ordinary frontmatter and prose alone", () => {
    expect(commandReason("a.mdc", "---\nglobs: *.ts, **/*.tsx\ndescription: \"say \\\"hi\\\": now\"\n---\nx")).toBeNull();
    expect(commandReason("AGENTS.md", "hooks: are described here. Run !`ls`")).toBeNull();
  });

  it("finds shell commands that run when a command or skill is used", () => {
    expect(commandReason(".claude/commands/x.md", "Status: !`git status`")).not.toBeNull();
    expect(commandReason(".claude/skills/x/SKILL.md", "```!\nls\n```")).not.toBeNull();
    expect(commandReason(".gemini/commands/x.toml", 'prompt = "!{ls}"')).not.toBeNull();
    expect(commandReason(".gemini/commands/x.toml", 'prompt = "Say hi"')).toBeNull();
  });
});
