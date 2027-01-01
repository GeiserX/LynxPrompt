// @vitest-environment node
import { execFile, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { parse, parseAllDocuments } from "yaml";

// The first start of Helm on a busy runner can take longer than the 5 seconds of Vitest
vi.setConfig({ testTimeout: 60_000 });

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
    expect(refused(...GOOD, ...set("database.enabled=false"))).toContain("no value database.enabled");
  });

  it.each(["DATA_ENCRYPTION_KEY", "DATA_ENCRYPTION_KEY_PREVIOUS", "NEXTAUTH_SECRET", "DB_PASSWORD", "SMTP_PASSWORD", "GITHUB_CLIENT_SECRET", "GOOGLE_CLIENT_SECRET", "TURNSTILE_SECRET_KEY", "DB_OWNER_PASSWORD", "DATABASE_URL", "DATABASE_OWNER_URL", "IMPORT_USERS_URL"])("refuses the secret %s among the settings", (name) => {
    expect(refused(...GOOD, ...set(`settings.${name}=hidden-value`))).toContain(`${name} is a secret`);
  });

  it.each(["NEXTAUTH_URL", "TRUSTED_PROXY", "PORT", "TMPDIR", "PGPASSWORD", "NODE_OPTIONS", "NODE_TLS_REJECT_UNAUTHORIZED"])("refuses %s among the settings, which it sets itself", (name) => {
    expect(refused(...GOOD, ...set(`settings.${name}=1`))).toContain(`sets ${name} itself`);
  });
});

describe("the chart and a release that is there already", () => {
  type Deployment = { release: string; chart: string };
  /** An upgrade of the release `it`, rendered against a cluster that has these Deployments. It answers only what Helm asks. */
  async function upgrade(deployments: Deployment[] | "forbidden", ...values: string[]) {
    const items = deployments === "forbidden" ? [] : deployments.map(({ release, chart }, i) => ({ apiVersion: "apps/v1", kind: "Deployment", metadata: { name: `d${i}`, namespace: "default", labels: { "helm.sh/chart": chart }, annotations: { "meta.helm.sh/release-name": release } } }));
    const asked: string[] = [];
    const server = createServer((request, response) => {
      const path = request.url!.split("?")[0];
      asked.push(path);
      const list = path === "/apis/apps/v1/namespaces/default/deployments";
      const answers: Record<string, unknown> = {
        "/version": { major: "1", minor: "34", gitVersion: "v1.34.0" },
        "/api": { kind: "APIVersions", versions: ["v1"] },
        "/api/v1": { kind: "APIResourceList", groupVersion: "v1", resources: [] },
        "/apis": { kind: "APIGroupList", apiVersion: "v1", groups: [{ name: "apps", versions: [{ groupVersion: "apps/v1", version: "v1" }], preferredVersion: { groupVersion: "apps/v1", version: "v1" } }] },
        "/apis/apps/v1": { kind: "APIResourceList", apiVersion: "v1", groupVersion: "apps/v1", resources: [{ name: "deployments", singularName: "deployment", namespaced: true, kind: "Deployment", verbs: ["get", "list"] }] },
        "/apis/apps/v1/namespaces/default/deployments": { kind: "DeploymentList", apiVersion: "apps/v1", metadata: { resourceVersion: "1" }, items },
      };
      const code = list && deployments === "forbidden" ? 403 : answers[path] ? 200 : 404;
      response.writeHead(code, { "content-type": "application/json" });
      response.end(JSON.stringify(code === 200 ? answers[path] : { kind: "Status", apiVersion: "v1", status: "Failure", reason: code === 403 ? "Forbidden" : "NotFound", message: code === 403 ? "deployments.apps is forbidden" : "not found", code }));
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const home = mkdtempSync(join(tmpdir(), "cluster-"));
    try {
      const { port } = server.address() as AddressInfo;
      const cluster = ["--kube-apiserver", `http://127.0.0.1:${port}`, "--dry-run=server", "--is-upgrade", "--namespace", "default"];
      const env = { PATH: process.env.PATH, HOME: home, KUBECONFIG: join(home, "none") } as unknown as NodeJS.ProcessEnv;
      const ran = await new Promise<{ ok: boolean; stderr: string }>((done) => execFile("helm", ["template", "it", CHART, ...GOOD, ...values.flatMap(set), ...cluster], { env, maxBuffer: 1 << 26 }, (error, _, stderr) => done({ ok: !error, stderr })));
      expect(asked).toContain("/apis/apps/v1/namespaces/default/deployments");
      return ran;
    } finally {
      server.close();
      rmSync(home, { recursive: true });
    }
  }
  const five = { release: "it", chart: "lynxprompt-1.0.0" };

  it.each<[string, Deployment[]]>([
    ["nothing", []],
    ["chart 0.x", [{ release: "it", chart: "lynxprompt-0.1.16" }]],
    ["version 5 in another release only", [{ release: "it", chart: "lynxprompt-0.1.16" }, { release: "other", chart: "lynxprompt-1.0.0" }]],
    ["another chart", [{ release: "it", chart: "postgresql-16.0.0" }]],
  ])("does not replace a release of which the cluster shows %s, whatever the names are", async (_, deployments) => {
    for (const values of [[], ["fullnameOverride=other"]]) {
      const { ok, stderr } = await upgrade(deployments, ...values);
      expect([ok, stderr]).toEqual([false, expect.stringMatching(/shows no LynxPrompt 5 in the release it, .*Nothing was changed.*UPGRADING\.md.*4\.x never had this release name: run helm uninstall/)]);
    }
  });

  it("goes on with a release of version 5, also under another name", async () => {
    // Helm has rendered it all, and asks for more of the cluster than this one has
    for (const values of [[], ["fullnameOverride=other"]]) expect((await upgrade([{ release: "other", chart: "lynxprompt-0.1.16" }, five], ...values)).stderr).toMatch(/^Error: unable to build kubernetes objects from release manifest/);
  });

  it("does not go on when it may not look", async () => {
    expect(await upgrade("forbidden")).toEqual({ ok: false, stderr: expect.stringContaining("forbidden") });
  });

  it("renders without a cluster, where nothing can be replaced", () => {
    expect(helm(...GOOD, "--is-upgrade")).toMatchObject({ status: 0 });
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
      expect(c).toMatchObject({ runAsNonRoot: true, allowPrivilegeEscalation: false, readOnlyRootFilesystem: true, capabilities: { drop: ["ALL"] }, seccompProfile: { type: "RuntimeDefault" } });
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

  it("writes a number as it stands in the file", () => {
    const file = resolve(process.cwd(), "tests/workflows/fixtures/chart-settings.yaml");
    const [{ env }] = the(rendered("-f", file), "Deployment").spec.template.spec.containers;
    expect(env).toEqual(expect.arrayContaining([{ name: "INSTANCE_STORAGE_BYTES", value: "50000000000" }, { name: "SMTP_PORT", value: "465" }, { name: "TERMS_VERSION", value: "1.1" }, { name: "PRIVACY_VERSION", value: "1.2" }, { name: "ALLOW_SIGNUP", value: "false" }]));
  });

  it.each(["1.1", "1.2", "5", "1000000", "12345678.5"])("keeps the number %s", (number) => {
    for (const how of ["--set", "--set-json"]) {
      const [{ env }] = the(rendered(how, `settings.TERMS_VERSION=${number}`), "Deployment").spec.template.spec.containers;
      expect(env, how).toContainEqual({ name: "TERMS_VERSION", value: number });
    }
  });

  it("limits what a drain of a node may take, by the number that the operator set", () => {
    const budget = (...values: string[]) => {
      const { selector, ...limit } = the(rendered(...["enabled=true", ...values].flatMap((v) => set(`podDisruptionBudget.${v}`))), "PodDisruptionBudget").spec;
      expect(selector.matchLabels).toBeTruthy();
      return limit;
    };
    expect(budget()).toEqual({ minAvailable: 1 });
    for (const minAvailable of [0, 2]) expect(budget(`minAvailable=${minAvailable}`)).toEqual({ minAvailable });
    expect(budget("maxUnavailable=")).toEqual({ minAvailable: 1 });
    for (const maxUnavailable of [0, 1, "50%"]) expect(budget(`maxUnavailable=${maxUnavailable}`)).toEqual({ maxUnavailable });
  });

  it("gives every pod the login of the registry", () => {
    const pods = rendered(...set("task=fresh"), ...set("imagePullSecrets[0].name=registry")).flatMap((k) => (k.kind === "Pod" ? [[k.kind, k.spec]] : k.spec?.template ? [[k.kind, k.spec.template.spec]] : []));
    expect(pods.map(([kind]) => kind).sort()).toEqual(["Deployment", "Job", "Pod", "StatefulSet"]);
    for (const [kind, pod] of pods) expect(pod.imagePullSecrets, kind).toEqual([{ name: "registry" }]);
  });

  it.each(["fresh", "migrate", "rewrap"])("runs %s once and no server meanwhile", (task) => {
    const all = rendered(...set(`task=${task}`), ...set("replicaCount=2"));
    expect(the(all, "Deployment").spec.replicas).toBe(0);
    const job = the(all, "Job");
    expect(job.spec).toMatchObject({ backoffLimit: 0, ttlSecondsAfterFinished: 3600 });
    expect(job.spec.template.spec.containers[0]).toMatchObject({ command: ["node", "instance.cjs"], args: [task] });
  });

  it("names an admin while the server runs", () => {
    const all = rendered("--set-string", "task=admin 0f1e-2d3c");
    expect(the(all, "Job").spec.template.spec.containers[0].args).toEqual(["admin", "0f1e-2d3c"]);
    expect(the(all, "Deployment").spec.replicas).toBe(1);
    expect(rendered().filter((k) => k.kind === "Job")).toEqual([]);
  });

  it.each([true, false])("gives the login of the owner to the task, and not to the server, with bundled=%s", (bundled) => {
    const all = rendered(...set("task=migrate"), ...set(`database.bundled=${bundled}`));
    const env = (kind: string) => Object.fromEntries(the(all, kind).spec.template.spec.containers[0].env.map((e: any) => [e.name, e.value ?? e.valueFrom.secretKeyRef.key]));
    // The Secret has both logins, and an empty value here wins over it
    expect(env("Deployment")).toMatchObject({ DATABASE_OWNER_URL: "", DB_OWNER_PASSWORD: "" });
    expect(env("Job")).not.toHaveProperty("DB_OWNER_PASSWORD");
    if (!bundled) return expect(env("Job")).not.toHaveProperty("DATABASE_OWNER_URL"); // from the Secret
    expect(env("Deployment")).toMatchObject({ DATABASE_URL: "postgresql://lynxprompt_server@it-lynxprompt-postgresql:5432/lynxprompt", PGPASSWORD: "DB_PASSWORD" });
    expect(env("Job")).toMatchObject({ DATABASE_OWNER_URL: "postgresql://lynxprompt@it-lynxprompt-postgresql:5432/lynxprompt", PGPASSWORD: "DB_OWNER_PASSWORD", DB_PASSWORD: "DB_PASSWORD" });
    const [database] = the(all, "StatefulSet").spec.template.spec.containers;
    expect(database.env.find((e: any) => e.name === "POSTGRES_PASSWORD").valueFrom.secretKeyRef.key).toBe("DB_OWNER_PASSWORD");
  });

  /** The variables of a container, as Kubernetes makes them: the whole Secret first, and then `env`, line by line. */
  const received = (container: any, secret: Record<string, string>): Record<string, string> => ({
    ...(container.envFrom ? secret : {}),
    ...Object.fromEntries((container.env ?? []).map((e: any) => [e.name, e.valueFrom ? secret[e.valueFrom.secretKeyRef.key] : e.value])),
  });

  it.each(["fresh", "migrate", "rewrap", "admin 0f1e-2d3c", ""].flatMap((task) => [true, false].map((bundled) => [task, bundled] as const)))(
    "gives the password of the owner to no container but the database and the task: task=%j, bundled=%s", (task, bundled) => {
      // A Secret may hold more than its kind of database needs
      const [owner, server] = [randomUUID(), randomUUID()];
      const secret = { DB_OWNER_PASSWORD: owner, DATABASE_OWNER_URL: `address with ${owner}`, DB_PASSWORD: server, DATABASE_URL: `address with ${server}` };
      const containers = rendered("--set-string", `task=${task}`, ...set(`database.bundled=${bundled}`)).flatMap((k) => {
        const pod = k.kind === "Pod" ? k.spec : k.spec?.template?.spec;
        return pod ? [...(pod.initContainers ?? []), ...pod.containers].map((c: any) => ({ kind: k.kind, env: received(c, secret), whole: JSON.stringify(c) })) : [];
      });
      expect(containers.map((c) => c.kind)).toContain("Deployment");
      const holding = containers.filter((c) => JSON.stringify(c.env).includes(owner)).map((c) => c.kind);
      expect([...new Set(holding)].sort()).toEqual([...(task ? ["Job"] : []), ...(bundled ? ["StatefulSet"] : [])]);
      // Nor does the server get the Secret in another way, such as a file
      for (const c of containers.filter((c) => c.kind === "Deployment")) expect(c.whole).not.toMatch(/"key":"(DB_OWNER_PASSWORD|DATABASE_OWNER_URL)"/);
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
  const { check, release } = parse(readFileSync(resolve(process.cwd(), ".github/workflows/release-chart.yml"), "utf8")).jobs;
  const { steps } = check;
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

  it.each([['"5.0.0"', '"5.0.1"'], ['"5.0"', '"5.0"'], ['"latest"', '"latest"'], ['""', '""']])("stops when appVersion %s and image.tag %s are not one release", (app, tag) => {
    const folder = mkdtempSync(join(tmpdir(), "chart-"));
    try {
      mkdirSync(join(folder, "charts/lynxprompt"), { recursive: true });
      for (const [file, from, to] of [["Chart.yaml", /^appVersion: .*$/m, `appVersion: ${app}`], ["values.yaml", /^  tag: .*$/m, `  tag: ${tag}`]] as const) {
        writeFileSync(join(folder, "charts/lynxprompt", file), readFileSync(`${CHART}/${file}`, "utf8").replace(from, to));
      }
      writeFileSync(join(folder, "curl"), "#!/bin/sh\nprintf 200\n");
      chmodSync(join(folder, "curl"), 0o755);
      const ran = spawnSync("bash", ["-e", "-c", steps[look].run], { cwd: folder, encoding: "utf8", env: { PATH: `${folder}:${process.env.PATH}`, GITHUB_OUTPUT: join(folder, "output") } as unknown as NodeJS.ProcessEnv });
      expect([ran.status, ran.stdout]).toEqual([1, expect.stringContaining("have to be the same release")]);
    } finally {
      rmSync(folder, { recursive: true });
    }
  });

  it("publishes nothing without it, nor before the chart is linted and tested", () => {
    expect(check.outputs.published).toBe("${{ steps.image.outputs.published }}");
    expect([release.needs, release.if]).toEqual(["check", "needs.check.outputs.published == 'true'"]);
    const runs = steps.map((s: any) => s.run ?? "").join("\n");
    expect(runs).toContain("ct lint --config .github/ct.yaml --all");
    expect(runs).toContain("npx vitest run tests/workflows/helm-chart.test.ts");
    expect(check.permissions).toEqual({ contents: "read" });
  });
});
