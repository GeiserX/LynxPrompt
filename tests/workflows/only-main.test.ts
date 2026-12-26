// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import YAML from "yaml";

// Everything that people install comes from main. A workflow that is started by
// hand on another branch, or by a push to one, publishes nothing.
const folder = resolve(process.cwd(), ".github/workflows");
type Job = { if?: string; needs?: string | string[]; steps?: { run?: string }[] };
type Workflow = { on: Record<string, { branches?: string[]; types?: string[] } | null>; jobs: Record<string, Job> };
const read = (name: string): Workflow => YAML.parse(readFileSync(resolve(folder, name), "utf8"));

const ONLY_MAIN = "github.ref == 'refs/heads/main'";
// Each can be started by hand on any branch, so it checks for main itself.
const PUBLISHES = ["docker-publish.yml", "publish-cli.yml", "selfhost-pins.yml", "release-chart.yml", "dockerhub-description.yml"];
const OWN_CHECK = ["release.yml", "docs.yml"];
const PUBLISHES_NOTHING = ["ci.yml", "cli-tests.yml", "deploy-production.yml", "chart-lint.yml", "stale.yml"];
const CALLED = ["aur.yml", "snap.yml"];

describe("a branch other than main", () => {
  it("puts every workflow in one of the groups below", () => {
    expect([...PUBLISHES, ...OWN_CHECK, ...PUBLISHES_NOTHING, ...CALLED].sort()).toEqual(readdirSync(folder).filter((f) => /\.ya?ml$/.test(f)).sort());
  });

  it("starts no workflow by a push", () => {
    for (const name of readdirSync(folder)) {
      const { push } = read(name).on;
      if (push !== undefined) expect(push?.branches?.length && push.branches.every((b) => b === "main"), name).toBe(true);
    }
  });

  it.each(PUBLISHES)("%s runs every job behind a check for main", (name) => {
    const { jobs } = read(name);
    const needs = (job: Job) => [job.needs ?? []].flat();
    for (const [id, job] of Object.entries(jobs)) {
      if (needs(job).length === 0) expect(job.if, `${name} ${id}`).toBe(ONLY_MAIN);
      // `always()` would run a job although the guarded one was skipped.
      else if (job.if?.includes("always()")) expect(job.if, `${name} ${id}`).toMatch(/needs\.\w+\.result == 'success'/);
    }
  });

  it("release.yml refuses all but a dry run, and docs.yml deploys only from main", () => {
    expect(JSON.stringify(read("release.yml").jobs)).toContain('if [[ \\"$DRY_RUN\\" != true && \\"$GITHUB_REF\\" != refs/heads/main ]]');
    expect(read("docs.yml").jobs.deploy.if).toContain(ONLY_MAIN);
  });

  it("aur.yml and snap.yml publish only when a release calls them", () => {
    for (const name of CALLED) {
      expect(Object.keys(read(name).on).sort(), name).toEqual(["pull_request", "workflow_call"]);
    }
  });
});
