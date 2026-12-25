import { Command } from "commander";
import chalk from "chalk";
import { loginCommand } from "./commands/login.js";
import { logoutCommand } from "./commands/logout.js";
import { whoamiCommand } from "./commands/whoami.js";
import { listCommand } from "./commands/list.js";
import { pullCommand } from "./commands/pull.js";
import { pushCommand } from "./commands/push.js";
import { wizardCommand } from "./commands/wizard.js";
import { searchCommand } from "./commands/search.js";
import { statusCommand } from "./commands/status.js";
import { checkCommand } from "./commands/check.js";
import { diffCommand } from "./commands/diff.js";
import { syncCommand } from "./commands/sync.js";
import { linkCommand, unlinkCommand } from "./commands/link.js";
import { analyzeCommand } from "./commands/analyze.js";
import { convertCommand } from "./commands/convert.js";
import { mergeCommand } from "./commands/merge.js";
import { importCommand } from "./commands/import.js";
import { hierarchiesCommand } from "./commands/hierarchies.js";
import { configCommand } from "./commands/config.js";

// CLI version injected at build time via tsup.config.ts define option
const CLI_VERSION = process.env.CLI_VERSION || "0.0.0";

const program = new Command();

program
  .name("lynxprompt")
  .description("CLI for LynxPrompt - Generate AI IDE configuration files")
  .version(CLI_VERSION);

// ============================================
// Primary Commands (most users need these)
// ============================================

// Wizard - the main command for most users
program
  .command("wizard")
  .description("Generate AI IDE configuration (recommended for most users)")
  .option("-n, --name <name>", "Project name")
  .option("-d, --description <description>", "Project description")
  .option("-s, --stack <stack>", "Tech stack (comma-separated)")
  .option("-f, --format <format>", "Output format: agents, cursor, or comma-separated for multiple")
  .option("-p, --platforms <platforms>", "Alias for --format (deprecated)")
  .option("--persona <persona>", "AI persona (fullstack, backend, frontend, devops, data, security)")
  .option("--boundaries <level>", "Boundary preset (conservative, standard, permissive)")
  .option("-y, --yes", "Skip prompts, use defaults (generates AGENTS.md)")
  .option("--force", "Replace files that already exist")
  // New arguments
  .option("-o, --output <dir>", "Output directory (default: current directory)")
  .option("--repo-url <url>", "Analyze remote repository URL (GitHub/GitLab supported)")
  .option("--blueprint", "Generate with [[VARIABLE|default]] placeholders for templates")
  .option("--license <type>", "License type (mit, apache-2.0, gpl-3.0, etc.)")
  .option("--ci-cd <platform>", "CI/CD platform (github_actions, gitlab_ci, jenkins, etc.)")
  .option("--project-type <type>", "Project type (work, leisure, opensource, learning)")
  .option("--detect-only", "Only detect project info, don't generate files")
  .option("--load-draft <name>", "Load a saved wizard draft")
  .option("--save-draft <name>", "Save wizard state as a draft (auto-saves at end)")
  .option("--vars <values>", "Fill variables: VAR1=value1,VAR2=value2")
  .option("--no-pointers", "Give every picked tool its own full rules file instead of one shared AGENTS.md")
  .action(wizardCommand);

// Check - validation for CI/CD
program
  .command("check")
  .description("Validate AI configuration files (for CI/CD)")
  .option("--ci", "CI mode - exit codes only (0=pass, 1=fail)")
  .option("-j, --json", "Output as JSON (for scripting)")
  .action(checkCommand);

// Analyze - standalone project analyzer
program
  .command("analyze")
  .description("Analyze project configuration without generating files")
  .option("-r, --remote <url>", "Analyze a remote repository (GitHub/GitLab)")
  .option("-j, --json", "Output as JSON (for scripting)")
  .action(analyzeCommand);

// Convert - format conversion
program
  .command("convert <source> [target]")
  .description("Convert AI config between formats (e.g., AGENTS.md → cursor); with one argument it is the target")
  .option("-o, --output <file>", "Output filename")
  .option("-f, --force", "Overwrite existing output file")
  .action(convertCommand);

// Merge - combine multiple configs
program
  .command("merge <files...>")
  .description("Merge multiple AI configuration files into one")
  .option("-o, --output <file>", "Output filename (default: merged.md)")
  .option("-s, --strategy <type>", "Merge strategy: concat, sections, smart (default: smart)")
  .option("-f, --force", "Overwrite existing output file")
  .option("-i, --interactive", "Review and select sections to include")
  .action(mergeCommand);

// Import - scan for existing AGENTS.md files (monorepo support)
program
  .command("import [path]")
  .description("Scan and import AGENTS.md files from a repository")
  .option("--dry-run", "Preview what would be imported without changes")
  .option("--no-recursive", "Don't scan subdirectories")
  .option("--depth <n>", "Max directory depth to scan", "10")
  .option("--pattern <file>", "Custom config filename to look for")
  .option("-v, --verbose", "Show detailed section information")
  .option("-j, --json", "Output as JSON")
  .action(importCommand);

// Status - show what's configured
program
  .command("status")
  .description("Show current AI configuration and tracked blueprints")
  .action(statusCommand);

// ============================================
// Blueprint Commands (marketplace integration)
// ============================================

program
  .command("pull <ids...>")
  .description("Download blueprints (bp_xxx) or entire hierarchies (ha_xxx), one or several")
  .option("-o, --output <path>", "Output directory", ".")
  .option("-y, --yes", "Overwrite existing files without prompting")
  .option("--allow-commands", "Write files that can run commands (MCP configs, hooks, tool settings) without asking")
  .option("--preview", "Preview content without downloading")
  .option("--no-track", "Don't track the blueprint for future syncs")
  .option("--vars <values>", "Fill [[VARIABLES]]: VAR1=value1,VAR2=value2 (others get their defaults)")
  .action(pullCommand);

program
  .command("search <query>")
  .description("Search public blueprints in the marketplace")
  .option("-l, --limit <number>", "Number of results", "20")
  .option("-j, --json", "Output as JSON (for scripting)")
  .action(searchCommand);

program
  .command("list")
  .description("List your blueprints")
  .option("-l, --limit <number>", "Number of results", "20")
  .option("-v, --visibility <visibility>", "Filter: PRIVATE, TEAM, PUBLIC, or all")
  .option("-j, --json", "Output as JSON (for scripting)")
  .action(listCommand);

program
  .command("push [file]")
  .description("Push local file to LynxPrompt cloud as a blueprint")
  .option("-a, --all", "Scan recursively and push ALL AI config files (40+ types)")
  .option("-n, --name <name>", "Blueprint name")
  .option("-d, --description <desc>", "Blueprint description")
  .option("-v, --visibility <vis>", "Visibility: PRIVATE, TEAM, or PUBLIC (default: PRIVATE)")
  .option("-t, --tags <tags>", "Tags (comma-separated)")
  .option("-y, --yes", "Skip prompts (a public blueprint only this project links to still needs --force)")
  .option("-f, --force", "Force push (overwrite remote changes, also through a link you did not make)")
  .option("--allow-sensitive", "Push public content or MCP configs even if they look like they hold secrets")
  .option("--only-skill-md", "Push a skill's SKILL.md without the other files in its folder")
  .action(pushCommand);

program
  .command("hierarchies")
  .description("List your blueprint hierarchies (monorepo groupings)")
  .option("-l, --limit <number>", "Number of results", "50")
  .option("-j, --json", "Output as JSON")
  .action(hierarchiesCommand);

// Link/Unlink - connect local files to cloud blueprints
program
  .command("link [file] [blueprint-id]")
  .description("Link a local file to a cloud blueprint for tracking")
  .option("--list", "List all tracked blueprints")
  .action(linkCommand);

program
  .command("unlink [file]")
  .description("Disconnect a local file from its cloud blueprint")
  .action(unlinkCommand);

// Diff - compare local with remote
program
  .command("diff [file-or-id]")
  .description("Compare tracked files with their cloud blueprints")
  .option("--local", "Compare .lynxprompt/rules/ with exported files")
  .action(diffCommand);

// Sync - three-way: local file, tracked base, cloud
program
  .command("sync [file]")
  .description("Pull cloud changes and push local ones for tracked files; conflicts go to <file>.remote")
  .option("--dry-run", "Show what would change without writing or pushing")
  .option("-y, --yes", "Trust the links in this project: push to private and team blueprints, and update from blueprints you do not own, without asking")
  .option("--allow-commands", "Update files that can run commands (MCP configs, hooks, tool settings) without asking")
  .action(syncCommand);

// ============================================
// Auth Commands
// ============================================

program
  .command("login")
  .description("Authenticate with LynxPrompt (opens browser)")
  .action(loginCommand);

program
  .command("logout")
  .description("Log out and remove stored credentials")
  .action(logoutCommand);

program
  .command("whoami")
  .description("Show current authenticated user")
  .option("-j, --json", "Output as JSON (for scripting)")
  .action(whoamiCommand);

program
  .command("config [action] [value]")
  .description("View or change CLI settings (set-url, reset-url, path)")
  .action(configCommand);

// ============================================
// Help formatting
// ============================================

program.addHelpText(
  "beforeAll",
  `
${chalk.cyan("🐱 LynxPrompt CLI")} ${chalk.gray("(also available as: lynxp)")}
${chalk.gray("Generate AI IDE configuration files from your terminal")}
`
);

program.addHelpText(
  "after",
  `
${chalk.cyan("Quick Start:")}
  ${chalk.white("$ lynxp wizard")}                ${chalk.gray("Generate config interactively")}
  ${chalk.white("$ lynxp wizard -y")}             ${chalk.gray("Generate AGENTS.md with defaults")}
  ${chalk.white("$ lynxp wizard -f cursor")}      ${chalk.gray("Generate .cursor/rules/")}
  ${chalk.white("$ lynxp wizard --blueprint")}    ${chalk.gray("Generate with [[VAR|default]] placeholders")}

${chalk.cyan("Analysis & Tools:")}
  ${chalk.white("$ lynxp analyze")}               ${chalk.gray("Analyze project tech stack")}
  ${chalk.white("$ lynxp analyze -r <url>")}      ${chalk.gray("Analyze remote repository")}
  ${chalk.white("$ lynxp import")}                ${chalk.gray("Scan repo for AGENTS.md files")}
  ${chalk.white("$ lynxp import --dry-run")}      ${chalk.gray("Preview monorepo hierarchy")}
  ${chalk.white("$ lynxp convert AGENTS.md cursor")} ${chalk.gray("Convert to Cursor format")}
  ${chalk.white("$ lynxp merge a.md b.md -o out.md")} ${chalk.gray("Merge multiple configs")}

${chalk.cyan("Marketplace:")}
  ${chalk.white("$ lynxp search nextjs")}         ${chalk.gray("Search blueprints")}
  ${chalk.white("$ lynxp pull bp_abc123")}        ${chalk.gray("Download and track a blueprint")}
  ${chalk.white("$ lynxp pull ha_xyz789")}        ${chalk.gray("Download entire hierarchy")}
  ${chalk.white("$ lynxp pull bp_a bp_b")}        ${chalk.gray("Download several at once")}
  ${chalk.white("$ lynxp push")}                  ${chalk.gray("Push local file to cloud")}
  ${chalk.white("$ lynxp push --all")}             ${chalk.gray("Push ALL config files recursively")}
  ${chalk.white("$ lynxp hierarchies")}           ${chalk.gray("List your hierarchies")}
  ${chalk.white("$ lynxp link --list")}           ${chalk.gray("Show tracked blueprints")}

${chalk.cyan("Blueprint Tracking:")}
  ${chalk.white("$ lynxp link AGENTS.md bp_xyz")} ${chalk.gray("Link existing file to blueprint")}
  ${chalk.white("$ lynxp unlink AGENTS.md")}      ${chalk.gray("Disconnect from cloud")}
  ${chalk.white("$ lynxp diff bp_abc123")}        ${chalk.gray("Show changes vs cloud version")}
  ${chalk.white("$ lynxp sync")}                  ${chalk.gray("Pull cloud changes, push local ones")}
  ${chalk.white("$ lynxp pull bp_x --vars A=1")}  ${chalk.gray("Download with [[A]] filled in")}

${chalk.cyan("CI/CD:")}
  ${chalk.white("$ lynxp check --ci")}            ${chalk.gray("Validate config (exit code)")}
  ${chalk.white("$ lynxp check --json")}          ${chalk.gray("Validation result as JSON")}

${chalk.cyan("Configuration:")}
  ${chalk.white("$ lynxp config")}                 ${chalk.gray("Show current settings")}
  ${chalk.white("$ lynxp config set-url <url>")}   ${chalk.gray("Point CLI to a self-hosted instance")}
  ${chalk.white("$ lynxp config reset-url")}       ${chalk.gray("Reset to https://lynxprompt.com")}
  ${chalk.white("$ lynxp config path")}            ${chalk.gray("Show config file location")}

${chalk.gray("Docs: https://lynxprompt.com/docs/cli")}
`
);

program.parse();
