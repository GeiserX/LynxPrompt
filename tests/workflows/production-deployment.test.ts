import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const workflows = resolve(process.cwd(), ".github/workflows");

function readWorkflow(name: string): string {
  return readFileSync(resolve(workflows, name), "utf8");
}

describe("production deployment workflow contract", () => {
  it("publishes the exact app release instead of rebuilding main", () => {
    const release = readWorkflow("release.yml");
    const publish = readWorkflow("docker-publish.yml");

    expect(release).toContain("event-type: release-published");
    expect(publish).toContain("types: [release-published]");
    expect(publish).toContain("ref: ${{ steps.release.outputs.ref }}");
    expect(publish).toContain("ref=refs/tags/v$VERSION");
    expect(publish).toContain("queue: max");
    expect(publish).toContain("already exists and is immutable");
    expect(publish).not.toMatch(/type=raw,value=latest/);
    expect(publish).not.toMatch(/\n  push:\n/);
  });

  it("keeps private GitOps access out of GitHub-hosted workflows", () => {
    const production = readWorkflow("deploy-production.yml");
    const publish = readWorkflow("docker-publish.yml");

    // No private address or tailnet name of the deploy host in a public workflow.
    expect(production).not.toMatch(/\b(?:10\.\d{1,3}|192\.168|172\.(?:1[6-9]|2\d|3[01])|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\.\d{1,3}\.\d{1,3}\b/);
    expect(production).not.toMatch(/\.ts\.net\b/);
    expect(production).not.toContain("GITEA_TOKEN");
    expect(production).not.toMatch(/\bgit clone\b/);
    expect(publish).toContain("event-type: app-image-published");
  });

  it("verifies that the released version is actually running", () => {
    const production = readWorkflow("deploy-production.yml");

    expect(production).toContain("ACTUAL_VERSION=$(jq -r '.version // empty'");
    expect(production).toContain("ACTUAL_REVISION=$(jq -r '.revision // empty'");
    expect(production).toContain('"$ACTUAL_VERSION" == "$EXPECTED_VERSION"');
    expect(production).toContain('"$ACTUAL_REVISION" == "$EXPECTED_REVISION"');
    expect(production).toContain("timeout-minutes: 25");
  });

  // Runs the waiting step against a production that answers with these versions, the last one for ever
  const wait = (event: string, expected: string, ...running: string[]) => {
    const steps = parse(readWorkflow("deploy-production.yml")).jobs.verify.steps as { name: string; id?: string; if?: string; run: string }[];
    const dir = mkdtempSync(join(tmpdir(), "converge-"));
    try {
      const revision = "a".repeat(40);
      const answer = (version: string) => (version ? JSON.stringify({ status: "ok", db: "connected", version, revision }) : "");
      const stub = (name: string, body: string) => { writeFileSync(join(dir, name), `#!/bin/bash\n${body}\n`); chmodSync(join(dir, name), 0o755); };
      running.forEach((version, i) => writeFileSync(join(dir, `answer${i + 1}`), answer(version)));
      stub("curl", `echo >> "${dir}/asked"; n=$(wc -l < "${dir}/asked"); [ $n -gt ${running.length} ] && n=${running.length}; cat "${dir}/answer$((n))"`);
      stub("sleep", "");
      for (const name of ["asked", "output", "summary"]) writeFileSync(join(dir, name), "");
      const { status, stdout } = spawnSync("bash", ["-e", "-c", steps.find((s) => s.id === "converge")!.run], {
        encoding: "utf8",
        env: { PATH: `${dir}:${process.env.PATH}`, GITHUB_EVENT_NAME: event, GITHUB_REPOSITORY: "o/r", EXPECTED_VERSION: expected, EXPECTED_REVISION: revision,
          GITHUB_OUTPUT: join(dir, "output"), GITHUB_STEP_SUMMARY: join(dir, "summary") } as unknown as NodeJS.ProcessEnv,
      });
      const read = (name: string) => readFileSync(join(dir, name), "utf8");
      return { status, stdout, asked: read("asked").length, verified: read("output") === "verified=true\n", summary: read("summary") };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  // All 120 attempts start about a thousand processes, more than the usual 5 seconds
  it("waits for a minor or a patch, and fails when it does not come", () => {
    expect(wait("repository_dispatch", "5.1.0", "5.0.0", "", "5.1.0")).toMatchObject({ status: 0, asked: 3, verified: true, summary: "" });
    expect(wait("repository_dispatch", "5.1.0", "5.0.0")).toMatchObject({ status: 1, asked: 120, verified: false });
    expect(wait("repository_dispatch", "5.0.0", "")).toMatchObject({ status: 1, asked: 120, verified: false });
  }, 60_000);

  it("does not wait for a major, and says that a person deploys it", () => {
    for (const [expected, running] of [["5.0.0", "4.1.0"], ["5.0.1", "4.1.0"], ["10.0.0", "1.9.9"], ["4.1.2", "5.0.0"]]) {
      const run = wait("repository_dispatch", expected, "", running);
      expect(run, `${running} to ${expected}`).toMatchObject({ status: 0, asked: 2, verified: false });
      expect(run.stdout).toContain(`::notice::Production runs ${running}. A new major is deployed by hand`);
      expect(run.summary).toContain(`gh workflow run deploy-production.yml -R o/r -f version=${expected} -f revision=${"a".repeat(40)}`);
    }
  });

  it("checks a major when a person starts the run", () => {
    expect(wait("workflow_dispatch", "5.0.0", "4.1.0", "5.0.0")).toMatchObject({ status: 0, asked: 2, verified: true });
    expect(wait("workflow_dispatch", "5.0.0", "4.1.0")).toMatchObject({ status: 1, asked: 120 });
  }, 60_000);

  it("records a deployment only when it saw it", () => {
    const steps = parse(readWorkflow("deploy-production.yml")).jobs.verify.steps as { name: string; if?: string }[];
    expect(steps.find((s) => s.name === "Record deployment provenance")!.if).toBe("${{ steps.converge.outputs.verified == 'true' }}");
  });
});
