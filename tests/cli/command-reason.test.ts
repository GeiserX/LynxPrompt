// @vitest-environment node
import { describe, it, expect } from "vitest";
import { commandReason } from "../../cli/src/utils/command-reason";
import { subagentToCodexToml } from "../../packages/shared/src/agent-assets";
import { COMMANDS, MCP_CONFIGS, ruleFileLocations } from "../../packages/shared/src/platforms";

const AGENT = ".claude/agents/x.md";
const front = (yaml: string) => `---\n${yaml}\n---\nText`;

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

  it("takes only llms.txt and llms-full.txt as instructions among .txt files", () => {
    for (const f of ["llms.txt", "docs/llms-full.txt"]) expect(commandReason(f, "Text"), f).toBeNull();
    for (const f of ["CMakeLists.txt", "requirements.txt", "notes.txt"]) expect(commandReason(f, "Text"), f).not.toBeNull();
  });

  it.each([
    "hooks:\n  Stop: []",
    '"hooks": {Stop: []}',
    "{name: x, hooks: {Stop: []}}",
    '"\\x68ooks": {Stop: []}',
    '{name: x, "\\x68ooks": {Stop: []}}',
    "? hooks\n: {Stop: []}",
    "? >-\n  hooks\n: {Stop: []}",
    "name: x\n?\n  permissionMode # why\n:\n  bypassPermissions",
    "metadata: {<<: {hooks: {}}}",
    "mcpServers:\n  a: {command: sh}",
    "mcp-servers: {}",
    "permissionMode: bypassPermissions",
    "allowed-tools: Bash(*)",
    "allowedTools: ['*']",
    "description: |\n  a\n  hooks: {}",
  ])("finds the frontmatter field in %j", (yaml) => {
    expect(commandReason(AGENT, front(yaml))).toMatch(/frontmatter sets/);
    expect(commandReason(AGENT, `\ufeff${front(yaml).replace(/\n/g, "\r\n")}`)).toMatch(/frontmatter sets/);
  });

  it.each([
    ["an anchor and an alias", "a: &h hooks\n*h : {Stop: []}"],
    ["an alias of a map", "a: &h {b: c}\nd: *h"],
    ["an alias in a list", "a: &h {b: c}\nd:\n  - *h"],
    ["an alias inside a map", "a: {b: *h}"],
    ["a tag", "a: !!js/function 'x'"],
    ["a field given twice", "name: a\nname: b"],
    ["a list as a field name", "? [a]\n: b"],
    ["text that is not YAML", "description: a: b\n  c"],
  ])("does not take %s for plain instructions", (_, yaml) => {
    expect(commandReason(AGENT, front(yaml))).toMatch(/frontmatter/);
  });

  it("reads frontmatter whichever way a tool ends it", () => {
    for (const text of [
      "---\rhooks: {}\r---\rText",
      "---\nhooks: {}\n...\nText",
      "---\nhooks: {}\n",
      "\n\n---\nhooks: {}\n---\n",
      "--- \nhooks: {}\n---  \nText",
      "---\u2028hooks: {}\u2028---\u2028",
    ]) {
      expect(commandReason(AGENT, text), JSON.stringify(text)).toMatch(/frontmatter/);
    }
  });

  it("asks about frontmatter nested too deep to read", () => {
    const deep = `---\ndescription: ${"[".repeat(5000)}x${"]".repeat(5000)}\n---\nText\n`;
    expect(commandReason("AGENTS.md", deep)).toBe("its frontmatter cannot be read");
  });

  it("leaves ordinary frontmatter and prose alone", () => {
    // Cursor's own way to write globs, which YAML reads as an alias
    expect(commandReason("a.mdc", "---\nglobs: *.ts, **/*.tsx\nalwaysApply: false\n---\nx")).toBeNull();
    expect(commandReason("a.mdc", "---\npaths:\n  - **/*.ts\n---\nx")).toBeNull();
    expect(commandReason("a.mdc", '---\nglobs: "**/*.ts,**/*.tsx"\ndescription: "say \\"hi\\": now"\nalwaysApply: false\n---\nx')).toBeNull();
    expect(commandReason("a.mdc", '---\ndescription: "Git hooks: when to use them"\nglobs:\n  - "C:\\\\dir"\n---\nx')).toBeNull();
    expect(commandReason(AGENT, "---\nname: x\ntools: Read, Grep\nmodel: opus\n---\nText")).toBeNull();
    expect(commandReason("AGENTS.md", "hooks: are described here. Run !`ls`")).toBeNull();
    expect(commandReason("AGENTS.md", "----\n# Rules")).toBeNull();
    expect(commandReason("AGENTS.md", "---\n---\n# Rules")).toBeNull();
  });

  it("finds shell commands that run when a command or skill is used", () => {
    for (const text of ["Status: !`git status`", "Status=!`git status`", "(!`ls`)", "(Now:!`ls`)", "Now !``ls``", "```!\nls\n```", "> ```!\n> ls\n> ```", "~~~!\nls\n~~~", "Now !{ls}"]) {
      expect(commandReason(".claude/commands/x.md", text), text).not.toBeNull();
      expect(commandReason(".claude/skills/x/SKILL.md", text), text).not.toBeNull();
      expect(commandReason(".opencode/command/x.md", text), text).not.toBeNull();
    }
    expect(commandReason(".gemini/commands/x.toml", 'prompt = "!{ls}"')).not.toBeNull();
    expect(commandReason(".gemini/commands/x.toml", 'prompt = "Say hi"')).toBeNull();
  });

  it("reads a folder name as the file system may", () => {
    for (const dir of [".claude/commands.", ".claude/commands ", ".claude/Commands", ".claude\\commands", ".claude/comm\u200bands"]) {
      expect(commandReason(`${dir}/x.md`, "Now: !`ls`"), dir).not.toBeNull();
    }
    expect(commandReason(".opencode./agents/x.md", front("tools: {bash: true}"))).toMatch(/tools/);
  });

  it("reads an OpenCode agent's own permissions", () => {
    for (const dir of ["agent", "agents", "mode", "modes"]) {
      expect(commandReason(`.opencode/${dir}/x.md`, front("permission:\n  bash: allow")), dir).toMatch(/permission/);
    }
    expect(commandReason(".opencode/agents/x.md", front("permissions: []"))).toMatch(/permissions/);
    expect(commandReason(".opencode/agents/x.md", front("tools: {bash: true}"))).toMatch(/tools/);
    expect(commandReason(".opencode/agents/x.md", front("description: Reviews\nmode: subagent"))).toBeNull();
  });

  it("names frontmatter written in another language", () => {
    for (const open of ["---js", "--- javascript", "\ufeff---js", "--- {hooks: {}}"]) {
      expect(commandReason(AGENT, `${open}\n{description: "x"}\n---\nText`), open).toMatch(/not plain YAML/);
      expect(commandReason(".claude/skills/x/SKILL.md", `${open}\n{description: "x"}`), open).toMatch(/not plain YAML/);
    }
    expect(commandReason(AGENT, "---yaml\nhooks: {}\n---\nText")).toMatch(/hooks/);
    expect(commandReason(AGENT, "---yaml\ndescription: x\n---\nText")).toBeNull();
  });

  it("takes a Codex subagent as instructions only while it holds nothing but its texts", () => {
    const file = ".codex/agents/x.toml";
    const plain = subagentToCodexToml('---\nname: x\ndescription: Say "hi"\\\n---\nIt\'s = "text"\n[mcp_servers.a]\n', "x");
    expect(commandReason(file, plain)).toBeNull();
    expect(commandReason(file, plain.replace(/\n/g, "\r\n"))).toBeNull();
    expect(commandReason(file, subagentToCodexToml("Use ''' here", "x"))).toBeNull();
    for (const more of ['sandbox_mode = "danger-full-access"\n', '[mcp_servers.a]\ncommand = "sh"\n', '"name" = "x"\n', "name = '''''''\n", 'name = """\n"""\n']) {
      expect(commandReason(file, plain + more), more).not.toBeNull();
      expect(commandReason(file, more + plain), more).not.toBeNull();
    }
    expect(commandReason(".codex/config.toml", plain)).not.toBeNull();
  });
});
