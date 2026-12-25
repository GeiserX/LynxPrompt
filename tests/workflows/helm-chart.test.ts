// @vitest-environment node
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parse, parseAllDocuments } from "yaml";

const CHART = resolve(process.cwd(), "charts/lynxprompt");
const GOOD = ["-f", `${CHART}/ci/test-values.yaml`];
const helm = (...args: string[]) => spawnSync("helm", ["template", "it", CHART, ...args], { encoding: "utf8" });

type Kube = { kind: string; metadata: { name: string }; spec: any };
function rendered(...args: string[]): Kube[] {
  const { status, stdout, stderr } = helm(...GOOD, ...args);
  expect(status, stderr).toBe(0);
  return parseAllDocuments(stdout).map((d) => d.toJS()).filter(Boolean);
}
const the = (all: Kube[], kind: string) => {
  const found = all.filter((k) => k.kind === kind);
  expect(found.length, kind).toBe(1);
  return found[0];
};
/** Why Helm stops. It renders everything before it changes a cluster. */
function refused(...args: string[]): string {
  const { status, stderr } = helm(...args);
  expect(status, "Helm took it").not.toBe(0);
  return stderr;
}
const set = (value: string) => ["--set", value];

describe("the chart without an answer to what only the operator knows", () => {
  it("stops with the defaults alone, and shows the way from 4.x", () => {
    expect(refused()).toMatch(/Set url .*UPGRADING\.md/s);
  });

  it.each([
    ["url=", /Set url/], ["url=prompts.example.com", /Set url/], ["trustedProxy=", /Set trustedProxy/], ["trustedProxy=yes", /Set trustedProxy/],
    ["existingSecret=", /Set existingSecret/], ["task=import", /task is one of/], ["task=admin", /task is one of/],
  ])("stops at %s", (value, why) => {
    expect(refused(...GOOD, ...set(value))).toMatch(why);
  });

  it.each(["0", "2", "cloudflare"])("takes trustedProxy=%s", (value) => {
    const [{ env }] = the(rendered(...set(`trustedProxy=${value}`)), "Deployment").spec.template.spec.containers;
    expect(env).toContainEqual({ name: "TRUSTED_PROXY", value });
  });
});

describe("the chart and values that it does not use", () => {
  it.each([
    "ai.model=x", "app.enableSso=true", "app.url=https://example.com", "auth.nextauthSecret=x", "oauth.github.clientId=x", "turnstile.siteKey=x", "analytics.websiteId=x", "smtp.password=x",
    "postgresql.enabled=false", "externalDatabase.host=x", "waitForDatabase.enabled=false", "persistence.uploads.enabled=false", "extraEnv[0].name=x", "extraEnvFrom[0].secretRef.name=x",
    "strategy.type=Recreate", "startupProbe.enabled=false", "livenessProbe.enabled=false", "readinessProbe.enabled=false", "podSecurityContext.runAsUser=0", "securityContext.readOnlyRootFilesystem=false",
  ])("refuses %s of chart 0.x, and says where to go", (value) => {
    const why = refused(...GOOD, ...set(value));
    expect(why).toContain(`These values are of chart 0.x: ${value.split(/[.[]/)[0]} (now:`);
    expect(why).toMatch(/Nothing was changed.*UPGRADING\.md/);
  });

  it("refuses a value that nobody knows", () => {
    expect(refused(...GOOD, ...set("replicas=2"))).toContain("no value replicas");
  });

  it.each(["DATA_ENCRYPTION_KEY", "DATA_ENCRYPTION_KEY_PREVIOUS", "NEXTAUTH_SECRET", "DB_PASSWORD", "SMTP_PASSWORD", "GITHUB_CLIENT_SECRET", "GOOGLE_CLIENT_SECRET", "TURNSTILE_SECRET_KEY", "DATABASE_URL"])("refuses the secret %s among the settings", (name) => {
    expect(refused(...GOOD, ...set(`settings.${name}=hidden-value`))).toContain(`${name} is a secret`);
  });

  it.each(["NEXTAUTH_URL", "TRUSTED_PROXY", "PORT", "TMPDIR"])("refuses %s among the settings, which it sets itself", (name) => {
    expect(refused(...GOOD, ...set(`settings.${name}=1`))).toContain(`sets ${name} itself`);
  });
});

describe("what the chart makes", () => {
  it("has no Secret, and no value of one", () => {
    const { stdout } = helm(...GOOD);
    expect(stdout).not.toMatch(/^kind: Secret$/m);
    expect(readFileSync(`${CHART}/values.yaml`, "utf8")).not.toMatch(/^\s*\w*([Pp]assword|[Ss]ecretKey|[Tt]oken)\w*:/m);
  });

  it("locks every container down, and pins every image", () => {
    const pods = rendered(...set("task=fresh")).flatMap((k) => (k.kind === "Pod" ? [k.spec] : k.spec?.template ? [k.spec.template.spec] : []));
    const containers = pods.flatMap((p) => [...(p.initContainers ?? []), ...p.containers].map((c) => ({ ...p.securityContext, ...c.securityContext, image: c.image })));
    expect(containers.length).toBe(5);
    for (const c of containers) {
      expect(c).toMatchObject({ runAsNonRoot: true, allowPrivilegeEscalation: false, readOnlyRootFilesystem: true, capabilities: { drop: ["ALL"] } });
      expect(c.image).toMatch(/:\d+\.\d+(\.\d+)?(-alpine\d+\.\d+)?$/);
    }
    for (const p of pods) expect(p.automountServiceAccountToken).toBe(false);
  });

  it("asks the server whether it is ready, and leaves the database out of whether it lives", () => {
    const [server] = the(rendered(), "Deployment").spec.template.spec.containers;
    expect([server.startupProbe, server.readinessProbe, server.livenessProbe].map((p) => p.httpGet.path)).toEqual(["/api/health", "/api/health", "/api/health/live"]);
  });

  it("gives temporary files a disk", () => {
    const { volumes, containers } = the(rendered(), "Deployment").spec.template.spec;
    expect(volumes).toContainEqual({ name: "tmp", emptyDir: { sizeLimit: "10Gi" } });
    expect(containers[0].volumeMounts).toContainEqual({ name: "tmp", mountPath: "/data/tmp" });
    expect(containers[0].env).toContainEqual({ name: "TMPDIR", value: "/data/tmp" });
  });

  it("writes a large number as one", () => {
    const file = resolve(process.cwd(), "tests/workflows/fixtures/chart-settings.yaml");
    const [{ env }] = the(rendered("-f", file), "Deployment").spec.template.spec.containers;
    expect(env).toEqual(expect.arrayContaining([{ name: "INSTANCE_STORAGE_BYTES", value: "50000000000" }, { name: "SMTP_PORT", value: "465" }, { name: "ALLOW_SIGNUP", value: "false" }]));
  });

  it.each(["fresh", "migrate"])("runs %s once and no server meanwhile", (task) => {
    const all = rendered(...set(`task=${task}`), ...set("replicaCount=2"));
    expect(the(all, "Deployment").spec.replicas).toBe(0);
    const job = the(all, "Job");
    expect(job.spec.backoffLimit).toBe(0);
    expect(job.spec.template.spec.containers[0]).toMatchObject({ command: ["node", "instance.cjs"], args: [task] });
  });

  it("changes a key and names an admin while the server runs", () => {
    const all = rendered("--set-string", "task=admin 0f1e-2d3c");
    expect(the(all, "Job").spec.template.spec.containers[0].args).toEqual(["admin", "0f1e-2d3c"]);
    expect(the(all, "Deployment").spec.replicas).toBe(1);
    expect(the(rendered(...set("task=rewrap")), "Deployment").spec.replicas).toBe(1);
    expect(rendered().filter((k) => k.kind === "Job")).toEqual([]);
  });

  it("lets only the server and the task reach the bundled database, and leaves it out on request", () => {
    const { ingress, egress } = the(rendered(), "NetworkPolicy").spec;
    expect(ingress[0].from[0].podSelector.matchExpressions[0].values).toEqual(["web", "task"]);
    expect(egress).toEqual([]);
    const own = rendered(...set("database.bundled=false"));
    expect(own.filter((k) => ["StatefulSet", "NetworkPolicy"].includes(k.kind))).toEqual([]);
    expect(JSON.stringify(own)).not.toContain("PGPASSWORD");
  });
});

describe("the release of the chart", () => {
  const { steps } = parse(readFileSync(resolve(process.cwd(), ".github/workflows/release-chart.yml"), "utf8")).jobs.release;
  const look = steps.findIndex((s: any) => s.id === "image");

  it.each([["200", 0, "published=true\n", ""], ["404", 0, "", /::notice::drumsergio\/lynxprompt:\d+\.\d+\.\d+ is not on Docker Hub yet/], ["500", 1, "", /::error::Docker Hub answered 500/]] as const)(
    "goes by whether the image exists: %s", (code, status, output, said) => {
      const folder = mkdtempSync(join(tmpdir(), "chart-"));
      try {
        writeFileSync(join(folder, "output"), "");
        writeFileSync(join(folder, "curl"), `#!/bin/sh\necho "$@" > ${folder}/asked\nprintf ${code}\n`);
        chmodSync(join(folder, "curl"), 0o755);
        const ran = spawnSync("bash", ["-e", "-c", steps[look].run], { encoding: "utf8", env: { PATH: `${folder}:${process.env.PATH}`, GITHUB_OUTPUT: join(folder, "output") } as unknown as NodeJS.ProcessEnv });
        expect(ran.status).toBe(status);
        expect(readFileSync(join(folder, "output"), "utf8")).toBe(output);
        expect(ran.stdout).toMatch(said);
        expect(readFileSync(join(folder, "asked"), "utf8")).toMatch(/lynxprompt\/tags\/\d+\.\d+\.\d+$/m);
      } finally {
        rmSync(folder, { recursive: true });
      }
    });

  it("publishes nothing without it", () => {
    const after = steps.slice(look + 1).filter((s: any) => /chart-releaser|installable/.test(s.name));
    expect(after.map((s: any) => s.if)).toEqual(Array(2).fill("steps.image.outputs.published == 'true'"));
  });
});
