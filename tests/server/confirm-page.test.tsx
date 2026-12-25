// @vitest-environment node
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextRequest } from "next/server";
import { expect, it, vi } from "vitest";
import RootLayout from "@/app/layout";
import { proxy } from "@/proxy";

// The page of a mail link as the proxy and the root layout make it together,
// on a server that has analytics.

const seen = vi.hoisted(() => {
  Object.assign(process.env, { UMAMI_SCRIPT_URL: "https://numbers.example.com/script.js", NEXT_PUBLIC_UMAMI_WEBSITE_ID: "site" });
  return { headers: new Headers() };
});
vi.mock("next/headers", () => ({ headers: async () => seen.headers }));
vi.mock("next/font/google", () => ({ Inter: () => ({ variable: "a" }), JetBrains_Mono: () => ({ variable: "b" }) }));
vi.mock("next/script", () => ({ default: ({ src }: { src: string }) => createElement("script", { src }) }));

/** The scripts with an address on this page. A client may send any header along. */
async function scripts(path: string, sent = {}): Promise<string[]> {
  const answer = proxy(new NextRequest(`http://localhost:3000${path}`, { headers: sent }));
  const forwarded = "x-middleware-request-";
  seen.headers = new Headers([...answer.headers].filter(([name]) => name.startsWith(forwarded)).map(([name, value]): [string, string] => [name.slice(forwarded.length), value]));
  const html = renderToStaticMarkup(await RootLayout({ children: "the page" }));
  expect(html).toContain("the page");
  return [...html.matchAll(/<script[^>]* src="([^"]+)"/g)].map((m) => m[1]);
}

it("has no script of another server on the page of a mail link", async () => {
  expect(await scripts("/signin/confirm?token=t&email=a", { "x-own-only": "0" })).toEqual([]);
  expect(await scripts("/blueprints/abc", { "x-own-only": "1" })).toEqual(["https://numbers.example.com/script.js"]);
});
