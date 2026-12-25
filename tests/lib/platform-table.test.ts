import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";

// The web download follows the platform table of packages/shared.
vi.mock("@/lib/feature-flags", () => ({
  APP_NAME: "LynxPrompt",
  APP_URL: "https://lynxprompt.com",
}));

import {
  PLATFORMS,
  COMMANDS,
  getCommandTemplateType,
  platformForBlueprintType,
} from "@/lib/platforms";
import { generateAllFiles } from "@/lib/file-generator";

const RULE_PLATFORMS = PLATFORMS.filter((p) => !p.isCommand);
// Retired platforms: their stored blueprints hold a JSON or YAML config, so
// the types stay in the enum and load as they are, with no platform
const RETIRED_TYPES = ["VOID_CONFIG", "CODY_CONFIG", "CONTINUE_CONFIG", "CONTINUE_PROMPT", "TABNINE_CONFIG"];

const user = { name: "Tester", tier: "free" };
const webConfig = {
  projectName: "Demo",
  projectDescription: "A demo project",
  languages: ["typescript"],
  frameworks: [],
  additionalFeedback: "",
  isPublic: true,
  license: "mit",
  funding: false,
  cicd: [],
  aiBehaviorRules: [],
};
// The platform's own file (Aider also gets the AGENTS.md its config reads)
function web(platform: string) {
  const files = generateAllFiles({ ...webConfig, platform } as never, user);
  return files.find((f) => f.platform === platform) ?? files[0];
}

const isJson = (content: string) => {
  try {
    JSON.parse(content);
    return true;
  } catch {
    return false;
  }
};

describe("the web download", () => {
  it.each(RULE_PLATFORMS.map((p) => [p.id, p.file, p.format]))("%s -> %s (%s)", (id, file, format) => {
    expect(web(id).fileName).toBe(file);
    expect(isJson(web(id).content)).toBe(format === "json");
  });
});

describe("every blueprint type of the database has a home", () => {
  const schema = readFileSync(join(__dirname, "../../prisma/schema-users.prisma"), "utf-8");
  const enumBody = schema.match(/enum TemplateType \{([\s\S]*?)\}/)![1];
  const types = enumBody
    .split("\n")
    .map((l) => l.replace(/\/\/.*/, "").trim())
    .filter(Boolean);
  // Not AI rule files: static files and the catch-all
  const NOT_RULES = new Set([
    "LICENSE", "FUNDING", "GITIGNORE", "README", "CONTRIBUTING", "CODE_OF_CONDUCT", "SECURITY",
    "DOCKERFILE", "DOCKER_COMPOSE", "GITHUB_ACTIONS", "GITLAB_CI", "EDITORCONFIG", "PRETTIER",
    "ESLINT", "PRE_COMMIT", "CUSTOM",
    // Skill folders and MCP configs: not one platform's file (see blueprint-files tests)
    "AGENT_SKILL", "MCP_CONFIG", "AGENT_DEFINITION",
  ]);
  const RETIRED = new Set(RETIRED_TYPES);

  it("parses the enum", () => {
    expect(types).toContain("AGENTS_MD");
    expect(types.length).toBeGreaterThan(40);
  });

  it.each(types.filter((t) => !NOT_RULES.has(t) && !RETIRED.has(t)))("%s maps to a platform and a file", (type) => {
    const platform = platformForBlueprintType(type);
    expect(platform).toBeDefined();
    expect(PLATFORMS.some((p) => p.id === platform)).toBe(true);
  });

  it("every platform's blueprintType is a real enum value", () => {
    for (const p of PLATFORMS) {
      if (p.blueprintType) expect(types).toContain(p.blueprintType);
    }
  });
});

it.each(RETIRED_TYPES)("retired type %s has no platform", (type) => {
  expect(platformForBlueprintType(type)).toBeUndefined();
});

describe("Devin Desktop (formerly Windsurf)", () => {
  // Devin Desktop reads every Markdown file in .devin/rules/; a rule there
  // needs trigger frontmatter to apply to every request
  const ALWAYS_ON = "---\ntrigger: always_on\n---\n";

  it("is generated as an always-on rule in .devin/rules/", () => {
    expect(web("windsurf").fileName).toBe(".devin/rules/project.md");
    expect(web("windsurf").content.startsWith(ALWAYS_ON)).toBe(true);
  });
});

describe("Firebase Studio, Amazon Q and Roo Code are retired", () => {
  // Firebase Studio shuts down 2027-03-22 and reads AGENTS.md as a fallback;
  // Amazon Q Developer was merged into Kiro. Saved drafts and CLI preferences
  // with the old ids generate the file of the tool that replaced them.
  it.each([
    ["firebase", "AGENTS.md"],
    ["amazonq", ".kiro/steering/project.md"],
  ])("%s is gone from the table and generates %s", (id, file) => {
    expect(PLATFORMS.some((p) => p.id === id)).toBe(false);
    expect(web(id).fileName).toBe(file);
  });

  it("stored Firebase Studio and Amazon Q blueprints still load", () => {
    expect(platformForBlueprintType("IDX_CONFIG")).toBe("universal");
    expect(platformForBlueprintType("FIREBASE_RULES")).toBe("universal");
    expect(platformForBlueprintType("AMAZONQ_RULES")).toBe("kiro");
  });

  it("the roocode entry is Zoo Code, which reads the same .roo/ folders", () => {
    const roo = PLATFORMS.find((p) => p.id === "roocode")!;
    expect(roo.name).toMatch(/^Zoo Code/);
    expect(roo.file).toBe(".roo/rules/project.md");
    expect(platformForBlueprintType("ROO_RULES")).toBe("roocode");
    expect(COMMANDS.find((c) => c.id === "roo-command")?.name).toBe("Zoo Code Command");
  });
});

describe("Grok Build and Pi read AGENTS.md", () => {
  it.each(["grok", "pi"])("%s is generated as AGENTS.md and needs no file of its own next to it", (id) => {
    const p = PLATFORMS.find((x) => x.id === id)!;
    expect(p.file).toBe("AGENTS.md");
    expect(p.readsAgentsMd).toBe(true);
    expect(web(id).fileName).toBe("AGENTS.md");
  });
});
