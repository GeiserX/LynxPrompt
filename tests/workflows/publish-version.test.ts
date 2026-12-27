// @vitest-environment node
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";

// A manual Publish CLI run with no version read cli/package.json, which on main
// names an old release, and moved Homebrew, the AUR and Snap stable back to it.
const script = resolve(process.cwd(), ".github/scripts/publish-version.sh");
const workflow = readFileSync(resolve(process.cwd(), ".github/workflows/publish-cli.yml"), "utf8");
const dirs: string[] = [];

function repoWithTags(tags: string[]): string {
  const dir = mkdtempSync(join(tmpdir(), "publish-version-"));
  dirs.push(dir);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "pipe" });
  git("init", "-q");
  git("-c", "user.name=t", "-c", "user.email=t@example.test", "commit", "-q", "--allow-empty", "-m", "x");
  for (const t of tags) git("tag", t);
  return dir;
}

function resolveVersion(tags: string[], requested?: string) {
  const remote = repoWithTags(tags);
  const run = spawnSync("bash", [script, ...(requested ? [requested] : [])], {
    encoding: "utf8",
    env: { ...process.env, REMOTE: remote },
  });
  return { status: run.status, out: run.stdout.trim() };
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("publish-version.sh", () => {
  const tags = ["v3.0.0", "v3.1.0", "v3.2.0", "v3.10.0-rc1", "v3.3.0-rc.2", "v2.9.9"];

  it("takes the newest release tag when no version is given", () => {
    expect(resolveVersion(tags)).toEqual({ status: 0, out: "version=3.2.0\nlatest=true" });
  });

  it("orders versions numerically", () => {
    expect(resolveVersion(["v3.9.0", "v3.10.0"]).out).toBe("version=3.10.0\nlatest=true");
  });

  it("marks an older release as not the latest", () => {
    expect(resolveVersion(tags, "3.0.0")).toEqual({ status: 0, out: "version=3.0.0\nlatest=false" });
  });

  it("takes a prerelease only by its name, and never as the latest", () => {
    expect(resolveVersion(tags, "3.3.0-rc.2")).toEqual({ status: 0, out: "version=3.3.0-rc.2\nlatest=false" });
    expect(resolveVersion([...tags, "v3.3.0"], "3.3.0").out).toBe("version=3.3.0\nlatest=true");
  });

  it("refuses a version that was never released", () => {
    for (const version of ["3.3.0", "3.3.0-rc.1", "3.10.0-rc1"]) expect(resolveVersion(tags, version).status, version).toBe(1);
  });
});

describe("Publish CLI workflow", () => {
  it("never falls back to cli/package.json for the version", () => {
    expect(workflow).not.toContain("require('./cli/package.json').version");
    expect(workflow).toContain("bash .github/scripts/publish-version.sh");
  });

  it.each(["publish-snap", "publish-aur", "update-homebrew"])(
    "moves %s only for the newest release",
    (name) => {
      const start = workflow.indexOf(`\n  ${name}:\n`);
      const header = workflow.slice(start, workflow.indexOf("\n\n", start));
      expect(header).toMatch(/if: \$\{\{.*needs\.check\.outputs\.latest == 'true'/);
    }
  );

  it("writes an SPDX license into the Homebrew formula", () => {
    expect(workflow).toContain('license "AGPL-3.0-or-later"');
    expect(workflow).not.toContain("SEE LICENSE IN LICENSE");
  });
});

// A prerelease (X.Y.Z-rc.N) comes from the v5 branch, and these two workflows publish
// it, because a dispatch always runs the ones of main. Each expression below is
// evaluated for a prerelease and for a normal release.
describe("a prerelease", () => {
  type Job = { if?: string; steps?: { name: string; if?: string; run?: string; with?: Record<string, string> }[] };
  const jobsOf = (name: string): Record<string, Job> => parse(readFileSync(resolve(process.cwd(), ".github/workflows", name), "utf8")).jobs;
  const { jobs, image } = { jobs: jobsOf("publish-cli.yml"), image: jobsOf("docker-publish.yml") };
  const step = (job: Job, name: string) => job.steps!.find((s) => s.name === name)!;
  // What needs.<job>.outputs holds after the first job of either workflow
  const evaluate = (expression: string, version: string, latest: string, platforms = "all"): unknown => {
    const outputs = { version, latest, platforms };
    const code = expression.replace(/^\$\{\{|\}\}$/g, "").replaceAll("==", "===");
    return new Function("needs", "contains", `return (${code});`)({ check: { outputs }, prepare: { outputs } }, (text: string, part: string) => text.includes(part));
  };
  const started = (version: string, latest: string, platforms?: string) =>
    ["publish-chocolatey", "publish-snap", "publish-aur", "update-homebrew"].filter((name) => evaluate(jobs[name].if!, version, latest, platforms));

  it("reaches no store that people get without asking for it", () => {
    expect(started("5.0.0-rc.1", "false")).toEqual([]);
    expect(started("5.0.0-rc.1", "false", "npm-chocolatey")).toEqual([]);
    expect(started("4.1.1", "true")).toEqual(["publish-chocolatey", "publish-snap", "publish-aur", "update-homebrew"]);
    expect(started("4.1.0", "false")).toEqual(["publish-chocolatey"]);
  });

  it("goes to npm under the tag next", () => {
    const run = step(jobs["publish-npm"], "Publish to npm").run!;
    const published = (version: string, latest: string) => {
      const script = run.replaceAll("${{ needs.check.outputs.latest }}", latest).replaceAll("${{ needs.check.outputs.version }}", version);
      return spawnSync("bash", ["-e", "-c", `npm() { [ "$1" != publish ] || echo "npm $*"; }\n${script}`], { encoding: "utf8" }).stdout.trim();
    };
    expect(published("5.0.0-rc.1", "false")).toBe("npm publish --access public --tag next --loglevel verbose");
    expect(published("4.1.1", "true")).toBe("npm publish --access public --loglevel verbose");
    expect(published("4.1.0", "false")).toBe("npm publish --access public --tag previous --loglevel verbose");
  });

  it("is a prerelease on GitHub too, also when its release does not exist yet", () => {
    const uploads = Object.values(jobs).flatMap((job) => job.steps ?? []).filter((s) => s.with?.tag_name);
    expect(uploads.map((s) => s.name)).toEqual(["Upload binary to GitHub Release", "Upload macOS binaries to GitHub Release"]);
    // An empty input leaves a normal release as it is
    for (const { with: inputs } of uploads) {
      expect([evaluate(inputs!.prerelease, "5.0.0-rc.1", "false"), evaluate(inputs!.prerelease, "4.1.1", "true")]).toEqual(["true", ""]);
    }

    const check = Object.values(jobs).flatMap((job) => job.steps ?? []).find((s) => s.name === "The release holds every binary")!.run!;
    const passes = (version: string, prerelease: boolean) => {
      const assets = ["linux-x64.tar.gz", "linux-arm64.tar.gz", "macos-x64.tar.gz", "macos-arm64.tar.gz", "win-x64.zip"].map((target) => `lynxprompt-${version}-${target}`);
      const gh = `gh() { case "$*" in *isPrerelease*) echo ${prerelease};; *) printf '%s\\n' ${assets.join(" ")};; esac; }`;
      return spawnSync("bash", ["-e", "-c", `${gh}\n${check.replaceAll("${{ github.repository }}", "o/r")}`], { env: { ...process.env, VERSION: version } }).status === 0;
    };
    expect([passes("5.0.0-rc.1", true), passes("5.0.0-rc.1", false), passes("4.1.1", false)]).toEqual([true, false, true]);
  });

  it("gets an image, and production, the pins and the chart do not follow it", () => {
    const check = step(image.prepare, "Validate release version").run!;
    const accepted = (version: string) => spawnSync("bash", ["-e", "-c", check], { env: { ...process.env, VERSION: version, GITHUB_OUTPUT: "/dev/null" } }).status === 0;
    expect(["5.0.0-rc.1", "5.0.0-rc.12", "4.1.1"].filter(accepted)).toHaveLength(3);
    expect(["5.0.0-rc1", "5.0.0-rc.", "5.0.0-beta.1", "5.0", "v5.0.0", "latest", ""].filter(accepted)).toEqual([]);
    const follow = step(image.publish, "Trigger production convergence verification").if!;
    expect([evaluate(follow, "5.0.0-rc.1", ""), evaluate(follow, "4.1.1", "")]).toEqual([false, true]);
  });
});
