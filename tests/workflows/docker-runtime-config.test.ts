// @vitest-environment node
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = process.cwd();
const read = (file: string) => readFileSync(resolve(root, file), "utf8");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) return entry === "generated" ? [] : sourceFiles(full);
    return /\.(ts|tsx)$/.test(entry) ? [full] : [];
  });
}

// Next inlines `process.env.NEXT_PUBLIC_*` into the server bundles at build
// time. The published image was built with lynxprompt.com's Turnstile key and
// Umami ID, so every self-hosted container served those instead of its own.
describe("runtime-only public config", () => {
  const keys = ["NEXT_PUBLIC_TURNSTILE_SITE_KEY", "NEXT_PUBLIC_UMAMI_WEBSITE_ID"];

  it.each(keys)("no source reads process.env.%s, which Next inlines", (key) => {
    const offenders = sourceFiles(resolve(root, "src")).filter((file) =>
      readFileSync(file, "utf8").includes(`process.env.${key}`),
    );
    expect(offenders).toEqual([]);
  });

  it.each(["Dockerfile", ".github/workflows/docker-publish.yml"])(
    "%s passes no NEXT_PUBLIC_* value into the build",
    (file) => {
      expect(read(file)).not.toMatch(/(ARG|ENV|build-arg|^\s+)\s*NEXT_PUBLIC_\w+[=\s]/m);
    },
  );

  // A prerendered page keeps the build's APP_URL in its canonical and
  // Open Graph URLs, and the build's feature flags.
  it("renders the root layout per request", () => {
    expect(read("src/app/layout.tsx")).toMatch(/^export const dynamic = "force-dynamic";$/m);
  });
});

// The design of version 5: the image holds the server and the commands of the operator. The server never runs them.
describe("Dockerfile", () => {
  const dockerfile = read("Dockerfile");

  const image = dockerfile.slice(dockerfile.indexOf(" AS production")).replace(/^#.*\n/gm, "");

  it("puts the commands into the image, and no Prisma command line or package", () => {
    expect(image.match(/^COPY .*$/gm)!.filter((line) => /prisma|node_modules|entrypoint|instance/.test(line))).toEqual([
      "COPY --from=builder /app/.next/instance.cjs ./",
      "COPY --from=builder /app/prisma/migrations ./prisma/migrations",
    ]);
    expect(image.replace(/^RUN rm -rf .*$/m, "")).not.toMatch(/npm|npx|apk|ENTRYPOINT|--chown/);
    expect(image).toMatch(/^CMD \["node", "server\.js"\]$/m);
  });

  it("starts from one exact base image", () => {
    expect(dockerfile.match(/^FROM (?!base|tools|deps|builder)\S+/gm)).toEqual([expect.stringMatching(/^FROM node:\d+\.\d+\.\d+-alpine\d+\.\d+@sha256:[0-9a-f]{64}$/)]);
  });

  it("gives temporary files and exports a place that the user of the server may write", () => {
    const made = image.search(/^RUN mkdir -p \/data\/tmp \/data\/export && chown -R nextjs:nodejs \/data$/m);
    expect(made).toBeGreaterThan(-1);
    expect(image.search(/^USER nextjs$/m)).toBeGreaterThan(made);
    expect(image).toMatch(/^ENV TMPDIR=\/data\/tmp$/m);
  });

  it("builds with the types checked, and with no value of one installation", () => {
    expect(dockerfile).not.toMatch(/TURBOPACK=|TSC_COMPILE_ON_ERROR|APP_URL/);
  });
});

// A dynamic fs path makes Turbopack trace the whole project (docs, cli,
// charts, tests) into the standalone output. The blog upload directory is a
// runtime volume, so these reads are marked to be ignored by the tracer.
describe("blog upload routes", () => {
  it.each([
    ["src/app/api/upload/blog/route.ts", ["existsSync("]],
    ["src/app/api/uploads/blog/[filename]/route.ts", ["existsSync(", "stat(", "readFile("]],
  ])("%s keeps its runtime paths out of the build trace", (file, calls) => {
    const source = read(file);
    for (const call of calls) {
      expect(source, call).toContain(`${call}/*turbopackIgnore: true*/`);
    }
  });
});
