// @vitest-environment node
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

describe("Helm chart uploads volume", () => {
  // The chart mounted its uploads PVC at /app/public/uploads, a path the app
  // never writes, so uploads never reached the volume.
  it("mounts the uploads volume where the app writes", () => {
    const deployment = readFileSync(
      resolve(process.cwd(), "charts/lynxprompt/templates/deployment.yaml"),
      "utf8",
    );
    const mount = deployment.match(/- name: uploads\s*\n\s*mountPath:\s*(\S+)/);
    expect(mount, "no uploads volumeMount").not.toBeNull();
    expect(mount![1]).toBe("/data/uploads");
  });
});
