# LynxPrompt CLI

Generate AI IDE configuration files from your terminal.

<p align="center">
  <img src="https://raw.githubusercontent.com/GeiserX/LynxPrompt/main/docs/images/demo.gif" alt="LynxPrompt CLI Demo" width="900">
</p>

## Installation

```bash
# npm (cross-platform)
npm install -g lynxprompt

# Homebrew (macOS)
brew install GeiserX/lynxprompt/lynxprompt

# Chocolatey (Windows)
choco install lynxprompt

# Snap (Linux)
snap install lynxprompt

# Or use with npx
npx lynxprompt
```

The CLI is available as both `lynxprompt` and the short alias `lynxp`.

## Quick Start

```bash
# Generate an AI config file (recommended for most users)
lynxp wizard

# Quick generation with defaults (creates AGENTS.md)
lynxp wizard -y

# Generate for Cursor specifically
lynxp wizard -f cursor

# Login to sync with LynxPrompt cloud
lynxp login

# Download a blueprint from marketplace
lynxp pull bp_abc123

# Check config status
lynxp status
```

## Commands

### Wizard (`lynxp wizard`) ⭐ Recommended

Interactive wizard for generating AI IDE configurations:

```bash
# Interactive mode
lynxp wizard

# Quick mode with defaults (generates AGENTS.md)
lynxp wizard -y

# Same, and replace files that already exist (without --force they are kept)
lynxp wizard -y --force

# Generate for specific format
lynxp wizard -f cursor        # .cursor/rules/
lynxp wizard -f agents        # AGENTS.md (universal)
lynxp wizard -f copilot       # .github/copilot-instructions.md

# Generate for several tools: the rules go in AGENTS.md once. Tools that
# read it (Cursor, Codex, Devin Desktop, Cline, Junie...) get no file of
# their own, Copilot gets a full copy
lynxp wizard -f agents,cursor,copilot

# CLAUDE.md and GEMINI.md import AGENTS.md (@AGENTS.md), and Aider gets
# a .aider.conf.yml that loads it; --no-pointers writes full copies instead
lynxp wizard -f claude,gemini-cli,aider

# Non-interactive with all options
lynxp wizard \
  --name "my-api" \
  --description "REST API for user management" \
  --stack typescript,express \
  --format cursor \
  --persona backend \
  --boundaries conservative \
  --yes
```

### Check (`lynxp check`)

Validate AI configuration files for CI/CD pipelines:

```bash
# Interactive validation
lynxp check

# CI mode (exit code 0=pass, 1=fail)
lynxp check --ci

# The result as JSON: { valid, files, errors, warnings }
lynxp check --json
```

Besides empty files, placeholders and secrets, `check` fails on hidden Unicode: zero-width characters, bidi controls and tag characters that an agent reads as instructions but a reviewer cannot see. Each error names the line, column and code point. Emoji joiners, joiners inside Persian or Indic words and a byte order mark at the start of the file are not reported.

### Status (`lynxp status`)

Show current AI configuration and tracked blueprints:

```bash
lynxp status
```

### Pull (`lynxp pull`)

Download and track a blueprint from the marketplace:

```bash
# Download and track
lynxp pull bp_abc123

# Several blueprints and hierarchies in one go
lynxp pull bp_abc123 bp_def456 ha_xyz789

# Push local file to cloud
lynxp push

# Preview content first
lynxp pull bp_abc123 --preview

# Don't track for future syncs
lynxp pull bp_abc123 --no-track

# Fill [[VARIABLES]] as you download (others get their [[NAME|default]])
lynxp pull bp_abc123 --vars PROJECT_NAME=acme,TEAM=Platform
```

A file pulled with `--vars` stays tracked: `lynxp sync` refills cloud updates
with the same values, and `lynxp push` refuses to send your values over the
blueprint's variables unless you pass `--force`.

Pull writes only inside the output folder, and never into a `.git` folder or
`.github/workflows`. A file that can run commands is named and written only after you say yes:
an MCP config, a tool's settings file, or a skill, command or subagent that runs shell commands
or sets hooks, MCP servers or permissions (`allowed-tools` too). Pull asks once, before it writes
anything, and the question covers the copies it makes for other tools. It also asks when it cannot
read a file's frontmatter for certain. `--yes` does not cover that question: in a script, pass
`--allow-commands`. Pull also warns about hidden Unicode characters in the content.

### Link / Unlink

Connect local files to cloud blueprints:

```bash
# Link existing file to blueprint
lynxp link AGENTS.md bp_abc123

# List all tracked blueprints
lynxp link --list

# Disconnect from cloud
lynxp unlink AGENTS.md
```

### Diff

Show changes between local and cloud:

```bash
# Compare with cloud blueprint
lynxp diff bp_abc123

# Compare local rules with exports
lynxp diff --local
```

### Sync

Bring every tracked file and its cloud blueprint together in one step:

```bash
lynxp sync              # all tracked files
lynxp sync AGENTS.md    # one file
lynxp sync --dry-run    # show what would happen, change nothing
```

For each file, sync compares the local file and the cloud with the version
you last pulled or pushed:

- only the cloud changed: the file is updated from the cloud
- only the file changed: your changes are pushed (marketplace blueprints are read-only, so they stay local)
- both changed: the cloud version is written to `<file>.remote` and your file is left alone.
  Merge what you need into the file, delete `<file>.remote`, and run `lynxp sync` again.
  Until then sync and push leave that file alone.

`.lynxprompt/blueprints.yml` comes with the repository, so sync asks once per file before it
pushes the file to your blueprint, and before a blueprint you do not own replaces the file. It
does not ask about a link you made on this computer with `pull`, `push`, `link` or the wizard.
Without a terminal, pass `--yes`. It does not cover a push to a public blueprint: use
`lynxp push <file> --force` for that. Updates to a file that can run
commands need a yes or `--allow-commands`, as in `lynxp pull`.

Sync exits with code 1 when a file has a conflict or could not be synced.

### Push (`lynxp push`)

Upload a local configuration file to LynxPrompt cloud:

```bash
# Push current AGENTS.md (auto-detected)
lynxp push

# Push a specific file
lynxp push .cursor/rules/project.mdc

# Push with options
lynxp push AGENTS.md \
  --name "My Project Rules" \
  --description "AI config for my project" \
  --visibility PUBLIC \
  --tags "nextjs,typescript,react"

# Non-interactive mode
lynxp push -y --name "My Config"

# Make a blueprint that already exists private
lynxp push AGENTS.md --visibility PRIVATE
```

For a blueprint that already exists, push changes only the details you give as options. With
`--all`, they apply to every file, except `--name`, which names the hierarchy. If you cancel a
question, nothing is sent.

Push asks before it replaces a blueprint through a link that came with the project and that you
have not used on this computer. Without a terminal, `--yes` answers for a private or team
blueprint. A public one needs `--force`, which also skips the check for newer changes in the cloud.

`lynxp push --all` skips links and names them. `lynxp push <file>` asks before it reads a link that
leads outside the project or to a file that holds no instructions; without a terminal it refuses.

### Agent Skills, subagents and MCP servers

A skill's `SKILL.md` in any agent's skills folder (`.agents/skills/`, `.claude/skills/`,
`.github/skills/`, `.cursor/skills/`, `.kiro/skills/` and the rest), a subagent in any
agents folder (`.claude/agents/`, `.agents/agents/`, `.github/agents/*.agent.md`,
`.codex/agents/*.toml`, `.cursor/agents/` and the rest) and an MCP config (in any of the
files below) push and pull like any rules file, and keep their path.

`lynxp pull` also writes the copies every agent reads: a skill to `.agents/skills/<name>/`
and `.claude/skills/<name>/`, a subagent to `.claude/agents/` and `.agents/agents/`. When the
project already has `.kiro`, `.firebender`, `.github/agents` or `.codex`, those tools get a
copy too. The `.claude` copy keeps every field you wrote; the others keep only the fields
every agent accepts, plus `disable-model-invocation` and `user-invocable`, so a skill you
start by hand stays that way. A copy you already have with different content is kept, with a
warning, unless you pass `--yes`. After `lynxp push` or `lynxp sync`, the copies already in
the project are rewritten from the pushed file, and `lynxp push --all` pushes each skill or
subagent once. A skill in another tool's own folder (`.github/skills`, `.cursor/skills`...)
is not one of those copies, so it is pushed on its own. A subagent stored as Codex TOML or
Kiro JSON is pulled and downloaded only to its own path.

A blueprint holds only the `SKILL.md`. When a skill has other files (scripts, references),
`lynxp push` names them and stops; `--only-skill-md` pushes the `SKILL.md` without them.
`lynxp push --all` leaves that skill out, pushes the rest and exits with code 1.

A skill name is 1 to 64 lowercase letters, digits and hyphens, and equals its folder name.

MCP configs are read from and written to each tool's own file:

| Tool | File | Servers under |
|------|------|---------------|
| Claude Code (also Copilot CLI, VS Code) | `.mcp.json` | `mcpServers` |
| Cursor | `.cursor/mcp.json` | `mcpServers` |
| VS Code (Copilot) | `.vscode/mcp.json` | `servers` |
| Kiro | `.kiro/settings/mcp.json` | `mcpServers` |
| GitHub Copilot CLI | `.github/mcp.json` | `mcpServers` |
| Google Antigravity | `.agents/mcp_config.json` | `mcpServers` (`serverUrl`) |
| Devin | `.devin/mcp_config.json` | `mcpServers` |
| JetBrains Junie | `.junie/mcp/mcp.json` | `mcpServers` |
| Factory | `.factory/mcp.json` | `mcpServers` |
| Trae | `.trae/mcp.json` | `mcpServers` |
| Zoo Code | `.roo/mcp.json` | `mcpServers` |
| Kimi Code | `.kimi-code/mcp.json` | `mcpServers` |
| Pi | `.pi/mcp.json` | `mcpServers` |
| Warp | `.warp/.mcp.json` | `mcpServers` |
| Gemini CLI | `.gemini/settings.json` * | `mcpServers` (`httpUrl`) |
| Qwen Code | `.qwen/settings.json` * | `mcpServers` (`httpUrl`) |
| Augment Code | `.augment/settings.json` * | `mcpServers` |
| Firebender | `firebender.json` * | `mcpServers` |
| Zed | `.zed/settings.json` * | `context_servers` |
| Amp | `.amp/settings.json` * | `amp.mcpServers` |
| OpenCode | `opencode.json` * | `mcp` |
| Kilo Code | `kilo.jsonc` * | `mcp` |
| OpenAI Codex | `.codex/config.toml` * | `[mcp_servers.<name>]` |
| Mistral Vibe | `.vibe/config.toml` * | `[[mcp_servers]]` |

\* A settings file: `convert`, `pull` and `sync` change only its MCP servers
and keep every other setting (and the comments of `kilo.jsonc`), and `push`
sends only its MCP servers. `opencode.json` and `firebender.json` are still
pushed whole, as before. Antigravity, Codex and Vibe take streamable HTTP
only, so SSE servers are left out of their files.

```bash
lynxp push .claude/skills/release-notes/SKILL.md
lynxp push .claude/skills/pdf-tools/SKILL.md --only-skill-md   # without its scripts
lynxp push .claude/agents/reviewer.md
lynxp push .mcp.json
lynxp push .gemini/settings.json     # only its mcpServers

# One copy for another tool
lynxp convert .claude/agents/reviewer.md codex-agent      # .codex/agents/reviewer.toml
lynxp convert .agents/skills/release-notes/SKILL.md kiro-skill

# The same MCP servers in another tool's file
lynxp convert .mcp.json vscode-mcp    # .vscode/mcp.json, "servers" key
lynxp convert .mcp.json codex-mcp     # [mcp_servers.*] in .codex/config.toml
lynxp convert cursor-mcp              # from the first MCP config found
```

### Search (`lynxp search`)

Search public blueprints in the marketplace:

```bash
lynxp search "nextjs typescript"
lynxp search react --limit 10
lynxp search react --json
```

### List (`lynxp list`)

List your own blueprints:

```bash
lynxp list
lynxp list --visibility PUBLIC
lynxp list --json
```

### Authentication

```bash
# Login (opens browser for OAuth)
lynxp login

# Show current user (--json for scripts)
lynxp whoami

# Logout
lynxp logout
```

### Advanced: Multi-Format Generation

For power users who want to generate configs for multiple AI editors at once:

```bash
# Generate for multiple formats at once
lynxp wizard -f agents,cursor,copilot,windsurf

# A full copy in every tool's own file instead of one AGENTS.md
lynxp wizard -f agents,cursor,copilot,windsurf --no-pointers
```

## Blueprint Tracking

When you pull a blueprint, LynxPrompt tracks it in `.lynxprompt/blueprints.yml`:

- **Marketplace blueprints** - Read-only, can pull updates but changes won't sync back
- **Team blueprints** - Full sync, push and pull changes with your team
- **Private blueprints** - Your own, full control

```bash
# See all tracked blueprints
lynxp status

# Or
lynxp link --list
```

## Environment Variables

| Variable | Description |
|----------|-------------|
| `LYNXPROMPT_TOKEN` | API token for CI/CD (skips browser auth) |
| `LYNXPROMPT_API_URL` | Custom API URL (for development or a self-hosted server) |

## CI/CD Integration

```yaml
# GitHub Actions example
- name: Validate AI config
  run: npx lynxprompt check --ci
```

## Documentation

Full documentation: https://lynxprompt.com/docs/cli

## License

See the main LynxPrompt repository for license information.
