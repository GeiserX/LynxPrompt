// @vitest-environment node
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

// The databases of 4.x. Version 5 only reads them, in an import, and these files
// make the ones that its tests read. No 4.x release comes after them, so they
// stay as they are.
const prisma = resolve(process.cwd(), "node_modules/.bin/prisma");
const schemas = ["app", "users", "blog", "support"];

const frozen: Record<string, string> = {
  app: "dd81af2781e270006531fbc4dca159a17809f0287fd139f09460ed962cb21127",
  users: "3b5219421ebd55e6dbc00f76b88f6b4293d4548102791b8acb5c3d330355dfb6",
  blog: "19ffd69873212aa89ec9dd45e35b98b6582b48612b667628da6c9a0084df699b",
  support: "b3edc78629d4a3d48c382afbed40b8c26c8f5147f7b0971475cc88d77dfca134",
};

function fromEmpty(schema: string): string {
  const dir = mkdtempSync(join(tmpdir(), "lp-migrate-diff-"));
  const out = join(dir, "diff.sql");
  try {
    const result = spawnSync(
      prisma,
      ["migrate", "diff", "--config", `prisma/prisma.config-${schema}.ts`, "--from-empty",
        "--to-schema", `prisma/schema-${schema}.prisma`, "--script", "-o", out],
      {
        cwd: process.cwd(),
        encoding: "utf8",
        timeout: 60_000,
        env: { ...process.env, [`DATABASE_URL_${schema.toUpperCase()}`]: "postgresql://m:m@127.0.0.1:1/m" },
      },
    );
    expect(result.status, result.stderr).toBe(0);
    // migrate dev leaves out the CREATE SCHEMA that migrate diff adds.
    return readFileSync(out, "utf8").replace(/^-- CreateSchema\nCREATE SCHEMA IF NOT EXISTS "public";\n\n/, "");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe.each(schemas)("prisma/migrations-%s", (schema) => {
  const dir = `prisma/migrations-${schema}`;
  const migrations = existsSync(dir)
    ? readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort()
    : [];

  it("starts with 0_init", () => {
    expect(migrations[0]).toBe("0_init");
    expect(readFileSync(join(dir, "migration_lock.toml"), "utf8")).toMatch(/provider = "postgresql"/);
  });

  it("0_init is unchanged", () => {
    const sha = createHash("sha256").update(readFileSync(join(dir, "0_init", "migration.sql"))).digest("hex");
    expect(sha).toBe(frozen[schema]);
  });

  it.runIf(migrations.length <= 1)("0_init creates the whole schema", () => {
    expect(readFileSync(join(dir, "0_init", "migration.sql"), "utf8")).toBe(fromEmpty(schema));
  }, 90_000);
});
