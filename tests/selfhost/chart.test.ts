// @vitest-environment node
import { spawn, type ChildProcess } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { fill, FULL_BLOG, FULL_SUPPORT, tpl, u1, UPLOADS, using, type Rows } from "../import/fixture";
import { compose, decide, login, modes, nothingLeft, OLD, Operator, Page, TOKEN, until, uploads, users } from "./operator";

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
    nothingLeft();
    operator.do("kind create cluster --name lynxprompt --wait 180s");
    operator.do(`kind load docker-image --name lynxprompt ${compose.services.lynxprompt.image}`);
  });
  afterAll(() => {
    children.forEach((child) => child.kill());
    operator.try('docker compose -f "$HOME/lynxprompt5/compose.yml" -f "$HOME/lynxprompt5/compose.upgrade.yml" --profile instance down --volumes --remove-orphans');
    operator.try("kind delete cluster --name lynxprompt");
  });

  const chart4 = "lynxprompt --repo https://geiserx.github.io/LynxPrompt --version 0.1.16 --namespace lynxprompt";
  const environment = (deployment: string) => kubectl(`exec deployment/${deployment} -- env`);
  const secret = (name: string, key: string) => kubectl(`get secret ${name} -o jsonpath='{.data.${key}}' | base64 -d`);

  describe(`next to a release of chart 0.x with ${OLD}`, () => {
    beforeAll(async () => {
      operator.do(`helm install lynxprompt ${chart4} --create-namespace --set app.enableBlog=true --set app.enableSupportForum=true \
        --set ingress.enabled=true --set 'ingress.hosts[0].host=prompts.example.com' --set 'ingress.hosts[0].paths[0].path=/' --set 'ingress.hosts[0].paths[0].pathType=Prefix' --wait --timeout 10m`);
      expect(kubectl("get deployment lynxprompt -o jsonpath='{.spec.template.spec.containers[0].image}'")).toBe(`drumsergio/lynxprompt:${OLD}`);
      const password = kubectl("get secret lynxprompt -o jsonpath='{.data.db-password}' | base64 -d");
      children.push(spawn("kubectl", ["--kubeconfig", `${operator.home}/.kube/config`, "--namespace", "lynxprompt", "port-forward", "service/lynxprompt-postgresql", "5999:5432"], { stdio: "ignore" }));
      const url = (name: string) => login("lynxprompt", password, `127.0.0.1:5999/lynxprompt_${name}`);
      await until("the port of the old database", () => using(url("users"), async () => true).catch(() => false), 60);
      for (const [name, rows] of Object.entries<Rows>({ users, blog: FULL_BLOG, support: FULL_SUPPORT })) await using(url(name), (db) => fill(db, rows, true));
      operator.do(`tar -C ${uploads()} -cf - . | kubectl --namespace lynxprompt exec -i deployment/lynxprompt -c lynxprompt -- tar -C /data/uploads -xf -`);
    });

    it("stops `helm upgrade` before anything changes, and names the guide", () => {
      // A release whose parts have a name of their own. It need not run
      operator.do(`helm install second ${chart4} --set fullnameOverride=custom`);
      const state = () => kubectl("get deployment,statefulset,service,secret,persistentvolumeclaim --selector app.kubernetes.io/instance=lynxprompt -o jsonpath='{range .items[*]}{.kind} {.metadata.name} {.metadata.uid} {.metadata.generation}{\"\\n\"}{end}'");
      const before = state();
      operator.write("new.yaml", values);
      operator.do("helm --namespace lynxprompt get values lynxprompt > old.yaml");
      for (const [release, more] of [["lynxprompt", "old.yaml"], ["lynxprompt", "new.yaml"], ["lynxprompt", "new.yaml --set fullnameOverride=other"], ["lynxprompt", "new.yaml --dry-run=server"], ["second", "new.yaml"], ["second", "new.yaml --set fullnameOverride=custom"]]) {
        const { status, err } = operator.try(`helm upgrade ${release} lynxprompt/lynxprompt --namespace lynxprompt --values ${more}`);
        expect([status, err], `${release} ${more}`).toEqual([1, expect.stringMatching(/Nothing was changed.*UPGRADING\.md/)]);
      }
      expect(state()).toBe(before);
      expect(operator.do("helm --namespace lynxprompt history lynxprompt --output json")).toContain('"revision":1');
      operator.do("helm --namespace lynxprompt uninstall second");
    });

    it("comes over with the commands of the page", () => {
      operator.do(...guide.take("1. Prepare the new folder", 2));
      decide(operator);
      operator.set("IMPORT_ACCEPT_LOST", "1");
      for (const name of ["IMPORT_BLOG_URL", "IMPORT_SUPPORT_URL"]) operator.set(name, null);
      operator.do(...page.take("Freeze 4.x and copy it", 5));
      modes(operator);
      const said = operator.do(guide.take("3. Import and compare", 2)[0]);
      expect(JSON.parse(said.slice(said.indexOf("{"))).report.rows).toMatchObject({ BlogPost: 2, SupportPost: 1, SupportComment: 2 });
      operator.do(...guide.take("5. Save the exports and clean up", 1), ...page.take("Import on your computer", 1));
      expect(Object.keys(UPLOADS).every((path) => operator.do(`ls "copy/uploads/${path}"`))).toBe(true);
      operator.write("values.yaml", values.replace("existingSecret: lynxprompt", "existingSecret: lynxprompt5"));
      operator.do(...page.take("Install version 5 next to 4.x", 3));
      const get = (path: string) => JSON.parse(kubectl(`exec deployment/lynxprompt5 -- wget -q -O - --header 'Authorization: Bearer ${TOKEN}' http://127.0.0.1:3000/api/v2${path}`));
      expect(get("/me").account.id).toBe(u1);
      expect(get(`/items/${tpl(1)}`)).toMatchObject({ id: tpl(1) });
      expect(environment("lynxprompt5")).not.toContain(operator.get("DB_OWNER_PASSWORD"));
    });

    it("leaves 4.x ready for the way back", () => {
      operator.do(...page.take("Go back to 4.x", 1), ...page.take("Clean up", 1));
      expect(kubectl("get ingress lynxprompt -o jsonpath='{.spec.rules[0].host}'")).toBe("prompts.example.com");
      kubectl("rollout status deployment/lynxprompt --timeout=300s");
      children.splice(0).forEach((child) => child.kill());
      operator.do("kubectl delete namespace lynxprompt --wait --timeout=300s");
    });
  });

  describe("on its own", () => {
    it("starts with the commands of the page", () => {
      const [secrets, key, install, ...logs] = page.take("Install", 5);
      operator.do(secrets);
      expect(operator.do(key)).toMatch(/^(?!0{64})[0-9a-f]{64}\n$/);
      operator.write("values.yaml", values);
      operator.do(install, ...logs);
      operator.do("helm test lynxprompt --namespace lynxprompt");
      expect(kubectl("exec deployment/lynxprompt -- sh -c 'id -u; ! touch /data/x 2>/dev/null && echo closed; grep CapEff /proc/1/status'")).toMatch(/^1001\nclosed\nCapEff:\s+0+\n$/);
      expect(environment("lynxprompt")).toContain(secret("lynxprompt", "DB_PASSWORD"));
      expect(environment("lynxprompt")).not.toContain(secret("lynxprompt", "DB_OWNER_PASSWORD"));
    });

    it("does not begin again on a database that is in use, and starts again after it", () => {
      expect(operator.try("helm upgrade lynxprompt lynxprompt/lynxprompt --namespace lynxprompt --values values.yaml --set task=fresh --wait --wait-for-jobs --timeout 60s").status).not.toBe(0);
      expect(kubectl("logs --selector app.kubernetes.io/component=task")).toContain("This database has rows");
      operator.do(...page.take("Update", 1));
    });

    let oldKey: string;
    const instance = () => kubectl(`exec statefulset/lynxprompt-postgresql -- psql -U lynxprompt -tAc 'SELECT * FROM "Instance"'`);
    let backedUp: string;

    it("backs up, and changes the key", () => {
      backedUp = instance();
      operator.do(...page.take("Back up", 1));
      expect(operator.do("head -c 5 lynxprompt.dump; stat -c ' %a' lynxprompt.dump")).toBe("PGDMP 600\n");
      const [swap, seal] = page.take("Change the key", 2);
      const before = secret("lynxprompt", "DATA_ENCRYPTION_KEY");
      oldKey = before;
      // Two people begin at once. The second has read the old key when the first one puts a new one there
      const early = operator.try(`kubectl() { case "$*" in *" patch "*) (unset -f kubectl\n${swap}\n) </dev/null >&2; command kubectl "$@" ;; *) command kubectl "$@" ;; esac; }\n${swap}\nended=$?; echo "$NEW_KEY"; (exit $ended)`);
      const after = secret("lynxprompt", "DATA_ENCRYPTION_KEY");
      expect(early.status, early.err).not.toBe(0);
      expect(early.out).not.toContain(after);
      expect(after).toMatch(/^(?!0{64})[0-9a-f]{64}$/);
      expect([after === before, secret("lynxprompt", "DATA_ENCRYPTION_KEY_PREVIOUS")]).toEqual([false, before]);
      expect(kubectl("get pods --selector app.kubernetes.io/component=web -o name")).toBe("");
      // A second change before the end of the first would lose the old key
      expect(operator.try(swap).status).not.toBe(0);
      // Another key gets into the Secret while the Job runs. Then the old one stays
      const put = (key: string) => `kubectl --namespace lynxprompt patch secret lynxprompt --patch '{"stringData": {"DATA_ENCRYPTION_KEY": "${key}"}}'`;
      expect(operator.try(`helm() { command helm "$@" && ${put("0".repeat(63) + "1")}; }\n${seal}`).status).not.toBe(0);
      expect(secret("lynxprompt", "DATA_ENCRYPTION_KEY_PREVIOUS")).toBe(before);
      operator.do(put(after), seal);
      expect([secret("lynxprompt", "DATA_ENCRYPTION_KEY"), secret("lynxprompt", "DATA_ENCRYPTION_KEY_PREVIOUS")]).toEqual([after, ""]);
      operator.do("helm test lynxprompt --namespace lynxprompt");
    });

    it("keeps the data when it is removed", () => {
      operator.do("helm uninstall lynxprompt --namespace lynxprompt --wait");
      expect(kubectl("get pvc --selector app.kubernetes.io/instance=lynxprompt -o name")).toMatch(/^persistentvolumeclaim\/\S+\n$/);
    });

    it("comes back from the backup, with nothing but the page, the values, the dump and its key", () => {
      operator.do("kubectl delete namespace lynxprompt --wait --timeout=300s");
      operator.write("key", `${oldKey}\n`);
      const [secrets, restore, start] = page.take("Restore", 3);
      operator.do(secrets, restore);
      expect(instance()).toBe(backedUp);
      operator.do(start);
      expect([secret("lynxprompt", "DATA_ENCRYPTION_KEY"), operator.try("ls key").status === 0]).toEqual([oldKey, false]);
      operator.do("helm test lynxprompt --namespace lynxprompt");
    });

    it("has run every command of the page", () => {
      expect(page.left).toEqual([]);
    });
  });
});
