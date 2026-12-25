import chalk from "chalk";
import type { Ora } from "ora";
import { createSpinner } from "../utils/spinner.js";
import fs from "fs";
import path from "path";
import prompts from "prompts";
import { api, ApiRequestError, type Blueprint } from "../api.js";
import { isAuthenticated, isFileApproved, getApiUrl } from "../config.js";
import {
  findBlueprintByFile,
  trackBlueprint,
  updateChecksum,
  loadBlueprints,
  toTrackedPath,
  conflictFilePath,
  type TrackedBlueprint,
} from "../utils/blueprint-tracker.js";
import { chooseRepositoryRoot, repositoryRootKeys } from "../utils/repo-identity.js";
import { approveLink, mayReadLink, mayReplaceBlueprint } from "../utils/write-consent.js";
import { safeText } from "../utils/terminal.js";
import { withSensitiveDataAck, type SensitiveMatchInfo } from "../utils/sensitive-ack.js";
import { blueprintContentOf, matchConfigFile, isAssetCopyOf, keepOneCopy, otherSkillFiles, resolveInRoot, writeAssetCopies } from "../utils/blueprint-files.js";
import { inferCommandType, isAgentsMdPointer, ruleFileLocations } from "../../../packages/shared/src/platforms.js";

interface PushOptions {
  name?: string;
  description?: string;
  visibility?: string;
  tags?: string;
  yes?: boolean;
  force?: boolean;
  all?: boolean;
  allowSensitive?: boolean;
  onlySkillMd?: boolean;
}

interface HierarchyInfo {
  repositoryPath: string | null;
  hierarchyId: string | null;
  parentId: string | null;
  repositoryRoot: string; // Used to create/find hierarchy
}

interface DiscoveredFile {
  path: string;       // Relative path from cwd
  absolutePath: string;
  isRoot: boolean;    // Is this the root AGENTS.md?
  type?: string;      // Blueprint type (set by scanForAllConfigFiles)
  label?: string;     // Human-readable label
}

/**
 * Directories to always exclude from scanning.
 */
const EXCLUDED_DIRS = new Set([
  "node_modules", ".git", "dist", "build", ".next", "__pycache__",
  "venv", ".venv", "target", "vendor", "out", ".output", ".nuxt",
  "coverage", ".cache", "tmp", ".lynxprompt",
  ".worktrees", // git worktrees hold copies of the same config files
]);

/** Repository paths sent to the server and tracked locally always use "/". */
function toPosix(p: string): string {
  return p.split(path.sep).join("/");
}

/** Web page of a blueprint on the server the CLI talks to (self-hosted or not). */
function blueprintUrl(id: string): string {
  return `${getApiUrl().replace(/\/+$/, "")}/templates/${id.replace("bp_", "")}`;
}

const VISIBILITIES = ["PRIVATE", "TEAM", "PUBLIC"];

const parseTags = (tags: string): string[] => tags.split(",").map((t) => t.trim()).filter(Boolean);

/**
 * The details given as options. An update sends only these, so what the user did
 * not name stays as it is on the server. --name is left out: with --all it names
 * the hierarchy.
 */
function givenDetails(options: PushOptions) {
  return {
    ...(options.description !== undefined ? { description: options.description } : {}),
    ...(options.visibility ? { visibility: options.visibility as Blueprint["visibility"] } : {}),
    ...(options.tags !== undefined ? { tags: parseTags(options.tags) } : {}),
  };
}

/** Ask a list of questions. Null when one is cancelled, so no push runs on half the answers. */
async function askAll(questions: prompts.PromptObject[]): Promise<prompts.Answers<string> | null> {
  let cancelled = false;
  const answers = await prompts(questions, {
    onCancel: () => {
      cancelled = true;
      return false;
    },
  });
  return cancelled ? null : answers;
}

/**
 * Whether `file` can be pushed as it is. A skill with more files than its
 * SKILL.md needs --only-skill-md: the blueprint would arrive without them.
 */
function mayPushSkill(cwd: string, file: string, options: PushOptions): boolean {
  const relative = toTrackedPath(cwd, path.resolve(file));
  const others = otherSkillFiles(cwd, relative);
  if (others.length === 0) return true;
  console.log(
    options.onlySkillMd
      ? chalk.gray(`${safeText(relative)}: only the SKILL.md is sent, without:`)
      : chalk.yellow(`⚠ Not pushed: ${safeText(relative)} has other files with it, and a blueprint holds only the SKILL.md:`)
  );
  for (const other of others.slice(0, 10)) console.log(chalk.gray(`   ${safeText(other)}`));
  if (others.length > 10) console.log(chalk.gray("   and more"));
  if (!options.onlySkillMd) console.log(chalk.gray("   Use --only-skill-md to push the SKILL.md without them."));
  return options.onlySkillMd === true;
}

/** Whether the blueprint the project's own list names for a file may be replaced (see mayReplaceBlueprint). */
async function mayPushTracked(cwd: string, tracked: TrackedBlueprint, options: PushOptions): Promise<boolean> {
  const target = resolveInRoot(cwd, tracked.file);
  if (!target) return false;
  if (options.force || isFileApproved(tracked.id, target.realPath)) return true;
  const { blueprint } = await api.getBlueprint(tracked.id);
  return mayReplaceBlueprint(target, { ...blueprint, id: tracked.id }, options);
}

/**
 * The same question for a blueprint found on the server by the file's path: the
 * user named a file, not that blueprint, and --visibility could publish it.
 */
async function mayPushMatch(
  cwd: string,
  file: string,
  match: { id: string; name: string; visibility: string },
  options: PushOptions
): Promise<boolean> {
  const absolute = path.resolve(cwd, file);
  const target = resolveInRoot(cwd, toTrackedPath(cwd, file)) ?? { file, path: absolute, realPath: fs.realpathSync(absolute) };
  return mayReplaceBlueprint(target, match, options);
}

/** A scan takes files of the project only: a link can name any file on the computer. */
function skipLink(entry: fs.Dirent, relativePath: string): boolean {
  if (!entry.isSymbolicLink()) return false;
  console.log(chalk.yellow(`⚠ Skipped ${safeText(relativePath)}: it is a link. Push the file it names instead.`));
  return true;
}

function pushCancelled(): void {
  console.log(chalk.yellow("Push cancelled."));
}

/**
 * Scan for AGENTS.md files only (used when pushing a single AGENTS.md).
 */
function scanForAgentFiles(cwd: string, maxDepth: number = 5): DiscoveredFile[] {
  const results: DiscoveredFile[] = [];

  function scan(dir: string, depth: number) {
    if (depth > maxDepth) return;
    try {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (EXCLUDED_DIRS.has(entry.name)) continue;
          scan(fullPath, depth + 1);
        } else if (entry.name === "AGENTS.md") {
          const relativePath = toPosix(path.relative(cwd, fullPath));
          if (skipLink(entry, relativePath)) continue;
          results.push({
            path: relativePath,
            absolutePath: fullPath,
            isRoot: relativePath === "AGENTS.md",
            type: "AGENTS_MD",
            label: "AGENTS.md",
          });
        }
      }
    } catch {
      // Ignore directories we can't read
    }
  }

  scan(cwd, 0);
  results.sort((a, b) => {
    if (a.isRoot && !b.isRoot) return -1;
    if (!a.isRoot && b.isRoot) return 1;
    return a.path.localeCompare(b.path);
  });
  return results;
}

/**
 * Scan for ALL AI config files recursively (--all mode).
 * Mirrors the GitHub Action's detector.ts patterns.
 */
function scanForAllConfigFiles(cwd: string, maxDepth: number = 5): DiscoveredFile[] {
  const results: DiscoveredFile[] = [];
  const MAX_FILE_SIZE = 1024 * 1024; // 1MB

  function scan(dir: string, depth: number) {
    if (depth > maxDepth) return;
    try {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (EXCLUDED_DIRS.has(entry.name)) continue;
          scan(fullPath, depth + 1);
        } else {
          const relativePath = toPosix(path.relative(cwd, fullPath));
          const configMatch = matchConfigFile(relativePath);
          if (configMatch) {
            if (skipLink(entry, relativePath)) continue;
            // Skip files that are too large or empty
            try {
              const stat = fs.statSync(fullPath);
              if (stat.size === 0 || stat.size > MAX_FILE_SIZE) continue;
              const text = fs.readFileSync(fullPath, "utf-8");
              // A CLAUDE.md or GEMINI.md that only imports AGENTS.md has no rules of its own
              if (isAgentsMdPointer(text)) continue;
              // A settings file without MCP servers has nothing to push
              if (blueprintContentOf(relativePath, text) === null) continue;
            } catch {
              continue;
            }
            results.push({
              path: relativePath,
              absolutePath: fullPath,
              isRoot: relativePath === "AGENTS.md",
              type: configMatch.type,
              label: configMatch.label,
            });
          }
        }
      }
    } catch {
      // Ignore directories we can't read
    }
  }

  scan(cwd, 0);
  results.sort((a, b) => {
    if (a.isRoot && !b.isRoot) return -1;
    if (!a.isRoot && b.isRoot) return 1;
    return a.path.localeCompare(b.path);
  });
  return results;
}

/**
 * Detect hierarchy info for a file being pushed
 * Creates or gets a hierarchy for the repository
 */
async function detectHierarchyInfo(cwd: string, file: string): Promise<HierarchyInfo> {
  const repositoryRoot = await createRepositoryRoot(cwd);
  const result: HierarchyInfo = {
    repositoryPath: null,
    hierarchyId: null,
    parentId: null,
    repositoryRoot,
  };

  try {
    const relativePath = path.relative(cwd, path.resolve(file));
    
    // Check if file is in a subdirectory (potential monorepo child)
    if (relativePath.includes(path.sep) && !relativePath.startsWith("..")) {
      result.repositoryPath = toPosix(relativePath);
      
      // Check if there's an AGENTS.md at the root that was already pushed
      const rootAgentsMd = path.join(cwd, "AGENTS.md");
      if (fs.existsSync(rootAgentsMd) && path.resolve(file) !== rootAgentsMd) {
        const blueprints = await loadBlueprints(cwd);
        const parentBlueprint = blueprints.blueprints.find(
          b => toTrackedPath(cwd, b.file) === "AGENTS.md"
        );
        if (parentBlueprint) {
          result.parentId = parentBlueprint.id;
        }
      }
    } else if (relativePath === "AGENTS.md" || relativePath === path.basename(file)) {
      // Root-level file
      result.repositoryPath = relativePath;
    }
  } catch {
    // Silently fail - hierarchy detection is optional
  }

  return result;
}

/**
 * Ensure a hierarchy exists for the repository and return its ID
 */
async function ensureHierarchy(_cwd: string, repositoryRoot: string, name: string): Promise<string | null> {
  try {
    // Try to create or get existing hierarchy
    const response = await api.createHierarchy({
      name,
      repository_root: repositoryRoot,
    });
    return response.hierarchy.id;
  } catch (error) {
    // If it fails, hierarchy feature might not be available
    console.log(chalk.gray("   Note: Hierarchy creation skipped"));
    return null;
  }
}

/**
 * Create a stable repository root identifier from a path
 */
/**
 * Search user's existing blueprints for one with the same repository_path in the same hierarchy.
 * Used to deduplicate: if .lynxprompt/ tracking is deleted, we can still find the existing blueprint.
 * Without a hierarchy there is no match: "AGENTS.md" alone would pick another repo's blueprint.
 * Pass `known` to reuse one listing for many files.
 */
async function findExistingBlueprintOnServer(
  repositoryPath: string | null,
  hierarchyId: string | null,
  known?: Blueprint[]
): Promise<{ id: string; name: string; visibility: string } | null> {
  if (!repositoryPath || !hierarchyId) return null;

  let blueprints = known;
  if (!blueprints) {
    try {
      blueprints = await api.listAllBlueprints();
    } catch {
      return null; // If listing fails, fall through to create new
    }
  }

  const match = blueprints.find(
    (bp) => bp.repository_path === repositoryPath && bp.hierarchy_id === hierarchyId
  );
  return match ? { id: match.id, name: match.name, visibility: match.visibility } : null;
}

/**
 * The repository's hierarchy key (see utils/repo-identity.ts). A hierarchy an older
 * lynxp created under the raw remote's hash is kept when none exists under the new key.
 */
async function createRepositoryRoot(rootPath: string): Promise<string> {
  const keys = repositoryRootKeys(rootPath);
  if (!keys.legacyKey) return keys.key;
  try {
    return chooseRepositoryRoot(keys, (await api.listAllHierarchies()).map((h) => h.repository_root));
  } catch {
    return keys.key;
  }
}

export async function pushCommand(
  fileArg: string | undefined,
  options: PushOptions
): Promise<void> {
  const cwd = process.cwd();

  // Check authentication
  if (!isAuthenticated()) {
    console.log(chalk.yellow("You need to be logged in to push blueprints."));
    console.log(chalk.gray("Run 'lynxp login' to authenticate."));
    process.exit(1);
  }

  if (options.visibility) {
    options.visibility = options.visibility.toUpperCase();
    if (!VISIBILITIES.includes(options.visibility)) {
      console.log(chalk.red(`Unknown visibility: ${options.visibility}. Use PRIVATE, TEAM or PUBLIC.`));
      process.exit(1);
    }
  }

  // --all mode: scan for ALL config files recursively
  if (options.all) {
    const tracked = new Set((await loadBlueprints(cwd)).blueprints.map((b) => toTrackedPath(cwd, b.file)));
    const { kept, dropped } = keepOneCopy(scanForAllConfigFiles(cwd), (p) => tracked.has(p));
    const discoveredFiles = kept.filter((f) => mayPushSkill(cwd, f.absolutePath, options));
    // The other files are still pushed, but a script must see that not all were
    if (discoveredFiles.length < kept.length) process.exitCode = 1;
    if (kept.length > 0 && discoveredFiles.length === 0) process.exit(1);
    if (discoveredFiles.length === 0) {
      console.log(chalk.yellow("No AI configuration files found."));
      console.log(chalk.gray("Run from a directory containing AGENTS.md, CLAUDE.md, .cursor/rules/, etc."));
      process.exit(1);
    }

    // Group by type for display
    console.log(chalk.cyan(`\n📁 Found ${discoveredFiles.length} AI config files:\n`));
    const byType = new Map<string, DiscoveredFile[]>();
    for (const f of discoveredFiles) {
      const key = f.label || "Unknown";
      if (!byType.has(key)) byType.set(key, []);
      byType.get(key)!.push(f);
    }
    for (const [label, files] of byType) {
      console.log(chalk.white(`  ${label} (${files.length}):`));
      for (const f of files) {
        console.log(chalk.gray(`    ${f.path}`));
      }
    }
    for (const f of dropped) {
      console.log(chalk.gray(`  ${f.path}: copy of a skill or subagent listed above, kept in step with it`));
    }
    console.log();

    if (!options.yes) {
      const { confirm } = await prompts({
        type: "confirm",
        name: "confirm",
        message: `Push all ${discoveredFiles.length} files as a hierarchy?`,
        initial: true,
      });
      if (!confirm) {
        console.log(chalk.yellow("Push cancelled."));
        return;
      }
    }

    await pushHierarchy(cwd, discoveredFiles, options);
    return;
  }

  // Find the file to push
  const file = fileArg || findDefaultFile();
  if (!file) {
    console.log(chalk.red("No AI configuration file found."));
    console.log(
      chalk.gray("Specify a file or run in a directory with AGENTS.md, CLAUDE.md, etc.")
    );
    console.log(chalk.gray("Or use 'lynxp push --all' to scan recursively for all config files."));
    process.exit(1);
  }

  if (!fs.existsSync(file)) {
    console.log(chalk.red(`File not found: ${file}`));
    process.exit(1);
  }

  if (!(await mayReadLink(cwd, file))) {
    console.log(chalk.yellow(`⚠ Not pushed: ${safeText(file)}`));
    process.exit(1);
  }

  // Of a settings file (.gemini/settings.json, .codex/config.toml...) only the MCP servers
  let part: string | null;
  try {
    part = blueprintContentOf(file, fs.readFileSync(file, "utf-8"));
  } catch (error) {
    console.log(chalk.red(`Could not read ${file}: ${error instanceof Error ? error.message : "unreadable"}`));
    process.exit(1);
  }
  if (part === null) {
    console.log(chalk.red(`No MCP servers in ${file}`));
    process.exit(1);
  }
  const content = part;
  const filename = path.basename(file);

  if (isAgentsMdPointer(content) && !options.force) {
    console.log(chalk.yellow(`⚠ Not pushed: ${file} only imports AGENTS.md (@AGENTS.md). Push AGENTS.md instead.`));
    process.exit(1);
  }

  if (!mayPushSkill(cwd, file, options)) process.exit(1);

  // Check if file is already linked to a blueprint
  const linked = await findBlueprintByFile(cwd, file);

  if (linked) {
    const refusal = refusePush(cwd, linked, options);
    if (refusal) {
      console.log(chalk.yellow(`⚠ Not pushed: ${refusal}`));
      process.exit(1);
    }
    let allowed = false;
    try {
      allowed = await mayPushTracked(cwd, linked, options);
    } catch (error) {
      handleError(error);
    }
    if (!allowed) {
      console.log(chalk.yellow(`⚠ Not pushed: ${file}`));
      process.exit(1);
    }
    // Update existing blueprint
    await updateBlueprint(cwd, file, linked.id, content, options, linked.checksum);
  } else {
    const sibling = await trackedCopyOf(cwd, file);
    if (sibling) {
      console.log(chalk.yellow(`⚠ Not pushed: ${file} is a copy of ${sibling}, which is linked to a blueprint.`));
      console.log(chalk.gray(`   Edit and push ${sibling}; its copies are refreshed on push.`));
      process.exit(1);
    }
    // Create new blueprint or link to existing. A file named on the command line is
    // pushed alone; only a bare 'lynxp push' offers to push every AGENTS.md as a hierarchy.
    await createOrLinkBlueprint(cwd, file, filename, content, options, fileArg !== undefined);
  }
}

/** The tracked skill or subagent `file` is a LynxPrompt-written copy of, or null. */
async function trackedCopyOf(cwd: string, file: string): Promise<string | null> {
  const relative = toTrackedPath(cwd, path.resolve(file));
  const match = (await loadBlueprints(cwd)).blueprints.find((b) =>
    isAssetCopyOf(relative, toTrackedPath(cwd, b.file))
  );
  return match ? toTrackedPath(cwd, match.file) : null;
}

/** After a push, refresh the copies of a skill or subagent already in the project. */
async function refreshCopies(cwd: string, file: string, content: string): Promise<void> {
  const { written, kept } = await writeAssetCopies(cwd, toTrackedPath(cwd, path.resolve(file)), content, { onlyExisting: true });
  for (const copy of written) console.log(chalk.gray(`   ↳ refreshed ${copy}`));
  for (const copy of kept) {
    console.log(chalk.yellow(`   ↳ kept ${copy}: it differs and can hold fields ${file} lacks (tools, model), so it was not replaced`));
  }
}

/**
 * Why a tracked file must not be pushed without --force, or null. A file
 * filled by `pull --vars` holds the user's values where the blueprint has
 * [[VARIABLES]]; a file with a <file>.remote beside it has a sync conflict
 * nobody resolved yet.
 */
function refusePush(cwd: string, tracked: TrackedBlueprint, options: PushOptions): string | null {
  if (options.force) return null;
  if (fs.existsSync(conflictFilePath(cwd, tracked.file))) {
    return `${tracked.file} has an unresolved sync conflict. Merge ${tracked.file}.remote into it and delete ${tracked.file}.remote first, or use --force.`;
  }
  if (tracked.variables) {
    return `${tracked.file} was pulled with --vars, so pushing it would replace the blueprint's variables with your values. Use --force to push it anyway.`;
  }
  return null;
}

async function updateBlueprint(
  cwd: string,
  file: string,
  blueprintId: string,
  content: string,
  options: PushOptions,
  expectedChecksum?: string
): Promise<void> {
  console.log(chalk.cyan(`\n📤 Updating blueprint ${chalk.bold(blueprintId)}...`));
  console.log(chalk.gray(`   File: ${file}`));

  const spinner = createSpinner("Pushing changes...").start();

  try {
    const updateData: Parameters<typeof api.updateBlueprint>[1] = {
      content,
      ...(options.name ? { name: options.name } : {}),
      ...givenDetails(options),
    };
    
    // Include expected checksum for optimistic locking (unless force)
    if (expectedChecksum && !options.force) {
      updateData.expected_checksum = expectedChecksum;
    }

    const result = await withSensitiveDataAck(
      (acknowledged) =>
        api.updateBlueprint(
          blueprintId,
          acknowledged ? { ...updateData, sensitive_data_acknowledged: true } : updateData
        ),
      confirmSensitive(options, spinner)
    );
    spinner.succeed("Blueprint updated!");

    // Update local tracking with new checksum
    await updateChecksum(cwd, file, content, options.visibility);
    approveLink(cwd, file, blueprintId);
    await refreshCopies(cwd, file, content);

    console.log();
    console.log(chalk.green(`✅ Successfully updated ${chalk.bold(result.blueprint.name)}`));
    console.log(chalk.gray(`   ID: ${blueprintId}`));
    if (result.blueprint.visibility) {
      console.log(chalk.gray(`   Visibility: ${result.blueprint.visibility}`));
    }
    if (result.blueprint.content_checksum) {
      console.log(chalk.gray(`   Checksum: ${result.blueprint.content_checksum}`));
    }
    console.log(chalk.gray(`   View: ${blueprintUrl(blueprintId)}`));
  } catch (error) {
    spinner.fail("Failed to update blueprint");
    
    // Handle optimistic locking conflict
    if (error instanceof ApiRequestError && error.statusCode === 409) {
      console.log();
      console.log(chalk.yellow("⚠ Conflict: The blueprint has been modified since you last pulled it."));
      console.log(chalk.gray("  Someone else may have pushed changes."));
      console.log();
      console.log(chalk.gray("Options:"));
      console.log(chalk.gray("  1. Run 'lynxp pull " + blueprintId + "' to get the latest version"));
      console.log(chalk.gray("  2. Run 'lynxp push --force' to overwrite remote changes"));
      process.exit(1);
    }
    
    handleError(error);
  }
}

async function createOrLinkBlueprint(
  cwd: string,
  file: string,
  filename: string,
  content: string,
  options: PushOptions,
  explicitFile: boolean = false
): Promise<void> {
  // Check if pushing AGENTS.md and scan for more AGENTS.md files
  const isAgentsMd = filename === "AGENTS.md";
  
  if (isAgentsMd && !explicitFile) {
    const discoveredFiles = scanForAgentFiles(cwd);
    
    // If we found multiple AGENTS.md files, offer to create hierarchy
    if (discoveredFiles.length > 1) {
      console.log();
      console.log(chalk.cyan(`📁 Found ${discoveredFiles.length} AGENTS.md files:`));
      console.log();
      for (const f of discoveredFiles) {
        const icon = f.isRoot ? "📄" : "  └─";
        console.log(chalk.gray(`   ${icon} ${f.path}`));
      }
      console.log();
      
      let shouldCreateHierarchy = options.yes; // Auto-create if -y flag
      
      if (!options.yes) {
        const answer = await askAll([{
          type: "confirm",
          name: "createHierarchy",
          message: `Create a hierarchy with all ${discoveredFiles.length} AGENTS.md files?`,
          initial: true,
        }]);
        if (!answer) return pushCancelled();
        shouldCreateHierarchy = answer.createHierarchy;
      } else {
        console.log(chalk.cyan(`Auto-creating hierarchy with ${discoveredFiles.length} files...`));
      }
      
      if (shouldCreateHierarchy) {
        await pushHierarchy(cwd, discoveredFiles, options);
        return;
      }
      
      console.log(chalk.gray("Proceeding with single file push..."));
    }
  }

  // Infer the blueprint type from the file path
  const inferredType = inferBlueprintType(file);
  // A command file from any tool's command folder (some are saved as CUSTOM)
  const command = inferCommandType(file);
  
  console.log(chalk.cyan("\n📤 Push new blueprint"));
  console.log(chalk.gray(`   File: ${file}`));
  if (command) {
    console.log(chalk.magenta(`   Type: ${command.name}`));
  } else {
    console.log(chalk.gray(`   Type: ${inferredType.replace(/_/g, " ")}`));
  }

  // Ask for details if not provided
  let name = options.name;
  let description = options.description;
  let visibility = options.visibility || "PRIVATE";
  let tags = options.tags ? parseTags(options.tags) : [];

  if (!options.yes) {
    const responses = await askAll([
      {
        type: name ? null : "text",
        name: "name",
        message: "Blueprint name:",
        initial: filename.replace(/\.(md|mdc|json|yml|yaml)$/, ""),
        validate: (v) => v.length > 0 || "Name is required",
      },
      {
        type: description ? null : "text",
        name: "description",
        message: "Description:",
        initial: "",
      },
      {
        // An explicit -v/--visibility is not asked again
        type: options.visibility ? null : "select",
        name: "visibility",
        message: "Visibility:",
        choices: [
          { title: "Private (only you)", value: "PRIVATE" },
          { title: "Team (your team members)", value: "TEAM" },
          { title: "Public (visible to everyone)", value: "PUBLIC" },
        ],
        initial: 0,
      },
      {
        type: options.tags ? null : "text",
        name: "tags",
        message: "Tags (comma-separated):",
        initial: "",
      },
    ]);

    if (!responses || (!responses.name && !name)) return pushCancelled();

    name = name || responses.name;
    description = description || responses.description || "";
    visibility = responses.visibility || visibility;
    tags = responses.tags ? parseTags(responses.tags) : tags;
  }

  if (!name) {
    name = filename.replace(/\.(md|mdc|json|yml|yaml)$/, "");
  }

  // Detect hierarchy info for monorepo support
  const hierarchyInfo = await detectHierarchyInfo(cwd, file);
  
  // If we have hierarchy info, ensure a hierarchy exists
  let hierarchyId: string | null = null;
  if (hierarchyInfo.repositoryPath) {
    hierarchyId = await ensureHierarchy(cwd, hierarchyInfo.repositoryRoot, path.basename(cwd));
  }
  
  // Dedup check: look for an existing blueprint on the server with the same repository_path
  const existingBlueprint = await findExistingBlueprintOnServer(
    hierarchyInfo.repositoryPath,
    hierarchyId
  );

  if (existingBlueprint) {
    console.log(chalk.cyan(`\nℹ Linked to existing blueprint "${existingBlueprint.name}" (${existingBlueprint.id}).`));
    console.log(chalk.gray("   Pushing as an update. Only details given as options (--visibility, --tags...) change."));
    if (!(await mayPushMatch(cwd, file, existingBlueprint, options))) {
      console.log(chalk.yellow(`⚠ Not pushed: ${file}`));
      process.exit(1);
    }

    // Exits when the server refuses the upload. The link is recorded after it:
    // a tracked checksum says the cloud took this content, and sync relies on it.
    await updateBlueprint(cwd, file, existingBlueprint.id, content, options);
    await trackBlueprint(cwd, {
      id: existingBlueprint.id,
      name: options.name || existingBlueprint.name,
      file,
      content,
      source: "private",
      hierarchyId: hierarchyId || undefined,
      repositoryPath: hierarchyInfo.repositoryPath || undefined,
    });
    return;
  }

  const spinner = createSpinner("Creating blueprint...").start();

  try {
    const createData = {
      name,
      description: description || "",
      content,
      visibility: visibility as "PRIVATE" | "TEAM" | "PUBLIC",
      tags,
      type: inferredType, // Include the inferred type (AGENTS_MD, CURSOR_COMMAND, etc.)
      // Include hierarchy info if detected
      hierarchy_id: hierarchyId,
      parent_id: hierarchyInfo.parentId,
      repository_path: hierarchyInfo.repositoryPath,
    };
    const result = await withSensitiveDataAck(
      (acknowledged) =>
        api.createBlueprint(acknowledged ? { ...createData, sensitive_data_acknowledged: true } : createData),
      confirmSensitive(options, spinner)
    );

    spinner.succeed("Blueprint created!");

    // Track the blueprint locally
    await trackBlueprint(cwd, {
      id: result.blueprint.id,
      name: result.blueprint.name,
      file,
      content,
      source: "private",
      hierarchyId: hierarchyId || undefined,
      repositoryPath: hierarchyInfo.repositoryPath || undefined,
    });
    approveLink(cwd, file, result.blueprint.id);

    await refreshCopies(cwd, file, content);

    console.log();
    const typeDesc = command ? command.name : "Blueprint";
    console.log(chalk.green(`✅ Created ${typeDesc} ${chalk.bold(result.blueprint.name)}`));
    console.log(chalk.gray(`   ID: ${result.blueprint.id}`));
    console.log(chalk.gray(`   Type: ${inferredType}`));
    console.log(chalk.gray(`   Visibility: ${visibility}`));
    if (hierarchyInfo.repositoryPath) {
      console.log(chalk.gray(`   Path: ${hierarchyInfo.repositoryPath}`));
    }
    if (result.blueprint.hierarchy_id) {
      console.log(chalk.gray(`   Hierarchy: ${result.blueprint.hierarchy_id}`));
    }
    if (hierarchyInfo.parentId) {
      console.log(chalk.cyan(`   ↳ Linked to parent blueprint: ${hierarchyInfo.parentId}`));
    }
    if (visibility === "PUBLIC") {
      console.log(chalk.gray(`   View: ${blueprintUrl(result.blueprint.id)}`));
    }
    console.log();
    console.log(chalk.cyan("The file is now linked. Future 'lynxp push' will update this blueprint."));
  } catch (error) {
    spinner.fail("Failed to create blueprint");
    handleError(error);
  }
}

/**
 * Push multiple files as a hierarchy.
 * Handles both AGENTS.md-only and --all (mixed types) modes.
 * Deduplicates: updates tracked/existing blueprints, creates new ones.
 */
async function pushHierarchy(
  cwd: string,
  files: DiscoveredFile[],
  options: PushOptions
): Promise<void> {
  // Get hierarchy name
  let hierarchyName = options.name || path.basename(cwd);
  let visibility = options.visibility || "PRIVATE";

  if (!options.yes) {
    const responses = await askAll([
      {
        type: "text",
        name: "name",
        message: "Hierarchy name:",
        initial: hierarchyName,
        validate: (v) => v.length > 0 || "Name is required",
      },
      {
        type: options.visibility ? null : "select",
        name: "visibility",
        message: "Visibility for new blueprints:",
        choices: [
          { title: "Private (only you)", value: "PRIVATE" },
          { title: "Team (your team members)", value: "TEAM" },
          { title: "Public (visible to everyone)", value: "PUBLIC" },
        ],
        initial: 0,
      },
    ]);

    if (!responses?.name) return pushCancelled();

    hierarchyName = responses.name;
    visibility = responses.visibility || visibility;
  }

  console.log();
  console.log(chalk.cyan(`📁 Syncing hierarchy "${hierarchyName}" with ${files.length} files...`));
  console.log();

  // Create repository root identifier
  const repositoryRoot = await createRepositoryRoot(cwd);

  // Create or get existing hierarchy
  let hierarchyId: string;
  try {
    const hierarchyResponse = await api.createHierarchy({
      name: hierarchyName,
      repository_root: repositoryRoot,
    });
    hierarchyId = hierarchyResponse.hierarchy.id;
    console.log(chalk.green(`✓ Hierarchy: ${hierarchyId}`));
  } catch (error) {
    console.log(chalk.red("Failed to create hierarchy"));
    handleError(error);
    return;
  }

  // One listing of the user's blueprints serves every file's dedup check
  let serverBlueprints: Blueprint[] = [];
  try {
    serverBlueprints = await api.listAllBlueprints();
  } catch {
    // If listing fails, files are created rather than re-linked
  }

  // Process each file
  let rootBlueprintId: string | null = null;
  let createCount = 0;
  let updateCount = 0;
  let failCount = 0;

  for (const file of files) {
    const spinner = createSpinner(`Processing ${file.path}...`).start();

    try {
      const content = blueprintContentOf(file.path, fs.readFileSync(file.absolutePath, "utf-8"));
      if (content === null) {
        spinner.warn(`${file.path} → skipped: no MCP servers`);
        continue;
      }

      // 1. Check if already tracked locally → update
      const tracked = await findBlueprintByFile(cwd, file.path);
      if (tracked) {
        const refusal = refusePush(cwd, tracked, options);
        if (refusal) {
          spinner.warn(`${file.path} → skipped: ${refusal}`);
          continue;
        }
        spinner.stop(); // It can ask
        if (!(await mayPushTracked(cwd, tracked, options))) {
          spinner.warn(`${file.path} → skipped: ${tracked.id} was not replaced`);
          process.exitCode = 1;
          continue;
        }
        spinner.start();
        const updateData: Parameters<typeof api.updateBlueprint>[1] = { content, ...givenDetails(options) };
        if (tracked.checksum && !options.force) {
          updateData.expected_checksum = tracked.checksum;
        }
        await withSensitiveDataAck(
          (acknowledged) =>
            api.updateBlueprint(
              tracked.id,
              acknowledged ? { ...updateData, sensitive_data_acknowledged: true } : updateData
            ),
          confirmSensitive(options, spinner)
        );
        await updateChecksum(cwd, file.path, content, options.visibility);
        approveLink(cwd, file.path, tracked.id);
        await refreshCopies(cwd, file.path, content);

        if (file.isRoot) rootBlueprintId = tracked.id;
        spinner.succeed(`${file.path} → updated (${tracked.id})`);
        updateCount++;
        continue;
      }

      // 2. Check if exists on server with same repository_path → re-link & update
      const existing = await findExistingBlueprintOnServer(file.path, hierarchyId, serverBlueprints);
      if (existing) {
        spinner.stop(); // It can ask
        if (!(await mayPushMatch(cwd, file.path, existing, options))) {
          spinner.warn(`${file.path} → skipped: ${existing.id} was not replaced`);
          process.exitCode = 1;
          continue;
        }
        spinner.start();
        const updateData = { content, ...givenDetails(options) };
        await withSensitiveDataAck(
          (acknowledged) =>
            api.updateBlueprint(
              existing.id,
              acknowledged ? { ...updateData, sensitive_data_acknowledged: true } : updateData
            ),
          confirmSensitive(options, spinner)
        );
        await trackBlueprint(cwd, {
          id: existing.id,
          name: existing.name,
          file: file.path,
          content,
          source: "private",
          hierarchyId,
          hierarchyName,
          repositoryPath: file.path,
        });
        approveLink(cwd, file.path, existing.id);
        await refreshCopies(cwd, file.path, content);

        if (file.isRoot) rootBlueprintId = existing.id;
        spinner.succeed(`${file.path} → linked & updated (${existing.id})`);
        updateCount++;
        continue;
      }

      // 3. Create new blueprint
      const blueprintName = file.isRoot
        ? hierarchyName
        : path.basename(file.path) === "AGENTS.md"
          ? path.dirname(file.path).replace(/[/\\]/g, " / ")
          : file.path.replace(/\\/g, "/");

      // Only AGENTS.md children get parent_id
      const parentId = (!file.isRoot && file.type === "AGENTS_MD" && rootBlueprintId)
        ? rootBlueprintId
        : null;

      const createData = {
        name: blueprintName,
        description: options.description ?? "",
        content,
        visibility: visibility as "PRIVATE" | "TEAM" | "PUBLIC",
        tags: parseTags(options.tags ?? ""),
        type: file.type || inferBlueprintType(file.path),
        hierarchy_id: hierarchyId,
        parent_id: parentId,
        repository_path: file.path,
      };
      const result = await withSensitiveDataAck(
        (acknowledged) =>
          api.createBlueprint(acknowledged ? { ...createData, sensitive_data_acknowledged: true } : createData),
        confirmSensitive(options, spinner)
      );

      if (file.isRoot) rootBlueprintId = result.blueprint.id;

      await trackBlueprint(cwd, {
        id: result.blueprint.id,
        name: blueprintName,
        file: file.path,
        content,
        source: "private",
        hierarchyId,
        hierarchyName,
        repositoryPath: file.path,
      });
      approveLink(cwd, file.path, result.blueprint.id);
      await refreshCopies(cwd, file.path, content);

      spinner.succeed(`${file.path} → created (${result.blueprint.id})`);
      createCount++;
    } catch (error) {
      spinner.fail(`${file.path} failed`);
      if (error instanceof ApiRequestError) {
        console.log(chalk.red(`   Error: ${error.message}`));
      }
      failCount++;
    }
  }

  console.log();
  if (failCount > 0) {
    // Non-zero exit so a CI job running 'lynxp push --all' does not pass on failed pushes
    process.exitCode = 1;
    console.log(chalk.yellow(`⚠ Hierarchy sync finished with ${failCount} failure(s)`));
  } else {
    console.log(chalk.green(`✅ Hierarchy sync complete!`));
  }
  console.log(chalk.gray(`   Hierarchy: ${hierarchyId}`));
  console.log(chalk.gray(`   Name: ${hierarchyName}`));
  const parts = [];
  if (createCount > 0) parts.push(`${createCount} created`);
  if (updateCount > 0) parts.push(`${updateCount} updated`);
  if (failCount > 0) parts.push(`${failCount} failed`);
  console.log(chalk.gray(`   Results: ${parts.join(", ")}`));
  console.log();
  console.log(chalk.cyan("Tips:"));
  console.log(chalk.gray(`  • Run 'lynxp status' to see all tracked blueprints`));
  console.log(chalk.gray(`  • Run 'lynxp push --all' again to sync changes`));
  console.log();
}

/**
 * The rules file a bare `lynxp push` pushes: AGENTS.md, then CLAUDE.md, then
 * any other tool's file from the platform table. A file that only imports
 * AGENTS.md is skipped.
 */
function findDefaultFile(): string | null {
  const candidates = [
    "AGENTS.md",
    "CLAUDE.md",
    ...ruleFileLocations().map((l) => l.path).filter((p) => !p.endsWith("/")),
  ];

  for (const candidate of candidates) {
    try {
      if (fs.statSync(candidate).isFile() && !isAgentsMdPointer(fs.readFileSync(candidate, "utf-8"))) {
        return candidate;
      }
    } catch {
      // Not there
    }
  }

  return null;
}

/**
 * Infer blueprint type from file path.
 * Uses the known config file patterns (blueprint-files.ts), falls back to heuristics.
 */
function inferBlueprintType(filePath: string): string {
  const configMatch = matchConfigFile(filePath);
  if (configMatch) return configMatch.type;

  // Fallback for explicit single-file push of unknown files
  if (filePath.endsWith(".md") || filePath.endsWith(".mdc")) return "AGENTS_MD";
  return "CUSTOM";
}

/**
 * Ask whether to push content the server flagged as possible secrets (any
 * PUBLIC blueprint, and MCP server configs at every visibility).
 * --allow-sensitive says yes up front; with -y or no terminal the answer is
 * no, so a script never pushes a secret by accident.
 */
function confirmSensitive(options: PushOptions, spinner?: Ora) {
  return async (matches: SensitiveMatchInfo[]): Promise<boolean> => {
    spinner?.stop();
    console.log(chalk.yellow("\n⚠ This blueprint may contain secrets:"));
    for (const m of matches) {
      console.log(chalk.gray(`   line ${m.line}: ${m.type}${m.snippet ? ` (${m.snippet})` : ""}`));
    }

    let publish = false;
    if (options.allowSensitive) {
      console.log(chalk.gray("   Pushing anyway (--allow-sensitive)."));
      publish = true;
    } else if (!options.yes && process.stdin.isTTY) {
      const answer = await prompts({
        type: "confirm",
        name: "publish",
        message: "Push it anyway?",
        initial: false,
      });
      publish = answer.publish === true;
    }

    if (publish) {
      spinner?.start();
    } else {
      console.log(
        chalk.gray("   Remove them, or run again with --allow-sensitive to push anyway.")
      );
    }
    return publish;
  };
}

function handleError(error: unknown): void {
  if (error instanceof ApiRequestError) {
    console.error(chalk.red(`Error: ${error.message}`));
    if (error.statusCode === 401) {
      console.error(chalk.gray("Your session may have expired. Run 'lynxp login' to re-authenticate."));
    } else if (error.statusCode === 403) {
      console.error(chalk.gray("You don't have permission to modify this blueprint."));
    } else if (error.statusCode === 404) {
      console.error(chalk.gray("Blueprint not found. It may have been deleted."));
    }
  } else {
    console.error(chalk.red("An unexpected error occurred."));
  }
  process.exit(1);
}
