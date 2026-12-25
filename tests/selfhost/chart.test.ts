// @vitest-environment node
import { spawn, type ChildProcess } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { fill, tpl, u1, UPLOADS, uploadFolder, using } from "../import/fixture";
import { compose, decide, OLD, Operator, Page, TOKEN, users } from "./operator";

// The commands of docs/kubernetes.md, run as they are written in a cluster of
// kind with the image that IMAGE names. CI only.

vi.setConfig({ testTimeout: 600_000, hookTimeout: 900_000 });

describe.runIf(process.env.IMAGE)("the Helm chart in a cluster", () => {
  const page = new Page("docs/kubernetes.md");
  const guide = new Page("UPGRADING.md");
  const [values] = page.take("Install", 1, "yaml");
  const operator = new Operator();
  const kubectl = (command: string) => operator.do(`kubectl --namespace lynxprompt ${command}`);
  const children: ChildProcess[] = [];

  beforeAll(() => {
    operator.do("kind create cluster --name lynxprompt --wait 180s");
    operator.do(`kind load docker-image --name lynxprompt ${compose.services.lynxprompt.image}`);
  });
  afterAll(() => {
    children.forEach((child) => child.kill());
    operator.try("docker compose --project-name lynxprompt5 --profile instance down --volumes --remove-orphans");
    operator.try("kind delete cluster --name lynxprompt");
  });

  describe(`next to a release of chart 0.x with ${OLD}`, () => {
    beforeAll(async () => {
      operator.do(`helm install lynxprompt lynxprompt --repo https://geiserx.github.io/LynxPrompt --version 0.1.16 --namespace lynxprompt --create-namespace \
        --set ingress.enabled=true --set 'ingress.hosts[0].host=prompts.example.com' --set 'ingress.hosts[0].paths[0].path=/' --set 'ingress.hosts[0].paths[0].pathType=Prefix' --wait --timeout 10m`);
      expect(kubectl("get deployment lynxprompt -o jsonpath='{.spec.template.spec.containers[0].image}'")).toBe(`drumsergio/lynxprompt:${OLD}`);
      const password = kubectl("get secret lynxprompt -o jsonpath='{.data.db-password}' | base64 -d");
      children.push(spawn("kubectl", ["--kubeconfig", `${operator.home}/.kube/config`, "--namespace", "lynxprompt", "port-forward", "service/lynxprompt-postgresql", "5999:5432"], { stdio: "ignore" }));
      const url = `postgresql://lynxprompt:${password}@127.0.0.1:5999/lynxprompt_users`;
      await expect.poll(() => using(url, async () => true).catch(() => false), { timeout: 60_000, interval: 1000 }).toBe(true);
      await using(url, (db) => fill(db, users, true));
      operator.do(`tar -C ${uploadFolder()} -cf - . | kubectl --namespace lynxprompt exec -i deployment/lynxprompt -c lynxprompt -- tar -C /data/uploads -xf -`);
    });

    it("stops `helm upgrade` before anything changes, and names the guide", () => {
      const state = () => kubectl("get deployment,statefulset,service,secret,persistentvolumeclaim -o jsonpath='{range .items[*]}{.kind} {.metadata.name} {.metadata.uid} {.metadata.generation}{\"\\n\"}{end}'");
      const before = state();
      operator.write("new.yaml", values);
      operator.do("helm --namespace lynxprompt get values lynxprompt > old.yaml");
      for (const file of ["old.yaml", "new.yaml"]) {
        const { status, err } = operator.try(`helm upgrade lynxprompt lynxprompt/lynxprompt --namespace lynxprompt --values ${file}`);
        expect([status, err], file).toEqual([1, expect.stringMatching(/Nothing was changed.*UPGRADING\.md/)]);
      }
      expect(state()).toBe(before);
      expect(operator.do("helm --namespace lynxprompt history lynxprompt --output json")).toContain('"revision":1');
    });

    it("comes over with the commands of the page", () => {
      operator.do(...guide.take("1. Prepare the new folder", 1));
      decide(operator);
      operator.set("IMPORT_ACCEPT_LOST", "1");
      operator.do(...page.take("Freeze 4.x and copy it", 2), guide.take("4. Import and compare", 2)[0], ...guide.take("6. Save the exports, and tidy up", 1), ...page.take("Import on your computer", 1));
      expect(Object.keys(UPLOADS).every((path) => operator.do(`ls "copy/uploads/${path}"`))).toBe(true);
      operator.write("values.yaml", values.replace("existingSecret: lynxprompt", "existingSecret: lynxprompt5"));
      operator.do(...page.take("Install version 5 next to 4.x", 2));
      const get = (path: string) => JSON.parse(kubectl(`exec deployment/lynxprompt5 -- wget -q -O - --header 'Authorization: Bearer ${TOKEN}' http://127.0.0.1:3000/api/v2${path}`));
      expect(get("/me").account).toMatchObject({ id: u1, email: "one@example.com" });
      expect(get(`/items/${tpl(1)}`)).toMatchObject({ id: tpl(1) });
    });

    it("leaves 4.x ready for the way back", () => {
      kubectl("apply -f old-ingress.yaml");
      operator.do("helm --namespace lynxprompt uninstall lynxprompt5 --wait");
      kubectl("scale deployment/lynxprompt --replicas=1");
      kubectl("rollout status deployment/lynxprompt --timeout=300s");
      children.splice(0).forEach((child) => child.kill());
      operator.do("kubectl delete namespace lynxprompt --wait --timeout=300s");
    });
  });

  describe("on its own", () => {
    it("starts with the commands of the page", () => {
      const [secret, install, logs] = page.take("Install", 3);
      operator.do(secret);
      operator.write("values.yaml", values);
      operator.do(install, logs);
      operator.do("helm test lynxprompt --namespace lynxprompt");
      expect(kubectl("exec deployment/lynxprompt -- sh -c 'id -u; ! touch /app/x 2>/dev/null && echo closed; grep CapEff /proc/1/status'")).toMatch(/^1001\nclosed\nCapEff:\s+0+\n$/);
    });

    it("does not begin again on a database that is in use, and starts again after it", () => {
      expect(operator.try("helm upgrade lynxprompt lynxprompt/lynxprompt --namespace lynxprompt --values values.yaml --set task=fresh --wait --wait-for-jobs --timeout 60s").status).not.toBe(0);
      expect(kubectl("logs --selector app.kubernetes.io/component=task")).toContain("This database has rows");
      operator.do(...page.take("Update", 1));
    });

    it("backs up, and changes the key", () => {
      const [dump, seal] = page.take("Back up and change the key", 2);
      operator.do(dump);
      expect(operator.do("head -c 5 lynxprompt.dump")).toBe("PGDMP");
      const key = kubectl("get secret lynxprompt -o jsonpath='{.data.DATA_ENCRYPTION_KEY}' | base64 -d");
      kubectl(`patch secret lynxprompt --patch '${JSON.stringify({ stringData: { DATA_ENCRYPTION_KEY: "0123456789abcdef".repeat(4), DATA_ENCRYPTION_KEY_PREVIOUS: key } })}'`);
      operator.do(seal);
      expect(kubectl("logs --selector app.kubernetes.io/component=task")).toContain('"ready": true');
      kubectl(`patch secret lynxprompt --type=json --patch '[{"op":"remove","path":"/data/DATA_ENCRYPTION_KEY_PREVIOUS"}]'`);
      kubectl("rollout restart deployment/lynxprompt");
      kubectl("rollout status deployment/lynxprompt --timeout=300s");
    });

    it("has run every command of the page", () => {
      expect(page.left).toEqual([]);
    });
  });
});
