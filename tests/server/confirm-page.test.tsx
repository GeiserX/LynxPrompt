// @vitest-environment node
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextRequest } from "next/server";
import { expect, it, vi } from "vitest";
import RootLayout from "@/app/layout";
import { Shell } from "@/components/shell";
import { proxy } from "@/proxy";

// The page of a mail link as the proxy, the root layout and the frame of the
// pages make it together, on a server that has analytics.

const seen = vi.hoisted(() => {
  Object.assign(process.env, { UMAMI_SCRIPT_URL: "https://numbers.example.com/script.js", NEXT_PUBLIC_UMAMI_WEBSITE_ID: "site" });
  return { headers: new Headers() };
});
vi.mock("next/headers", () => ({ headers: async () => seen.headers, cookies: async () => new Map() }));
vi.mock("next/font/google", () => ({ IBM_Plex_Sans: () => ({ variable: "a" }), IBM_Plex_Mono: () => ({ variable: "b" }) }));
vi.mock("@/components/controls", async (real) => ({ ...(await real<object>()), Visit: ({ endpoint }: { endpoint: string }) => createElement("i", { title: endpoint }) }));
vi.mock("@/server/web", () => ({ visitor: async () => ({ rt: { site: { name: "Lynx" }, origin: "http://localhost:3000" }, me: null }) }));

/** The scripts of this page, and where it counts the visit. A client may send any header along. The frame is always the one of a page that is counted. */
async function asks(path: string, sent = {}): Promise<{ scripts: string[]; counter: string[] }> {
  const answer = proxy(new NextRequest(`http://localhost:3000${path}`, { headers: sent }));
  const forwarded = "x-middleware-request-";
  seen.headers = new Headers([...answer.headers].filter(([name]) => name.startsWith(forwarded)).map(([name, value]): [string, string] => [name.slice(forwarded.length), value]));
  const frame = await Shell({ title: "Page", open: { path: "/public", description: "" }, children: "the page" });
  const html = renderToStaticMarkup(await RootLayout({ children: createElement("div", null, frame) }));
  expect(html).toContain("the page");
  const all = (pattern: RegExp) => [...html.matchAll(pattern)].map((m) => m[1]);
  return { scripts: all(/<script[^>]* src="([^"]+)"/g), counter: all(/<i title="([^"]+)"/g) };
}

it("runs no script of another server, and does not count the page of a mail link", async () => {
  expect(await asks("/signin/confirm?token=t&email=a", { "x-own-only": "0" })).toEqual({ scripts: [], counter: [] });
  expect(await asks("/public", { "x-own-only": "1" })).toEqual({ scripts: [], counter: ["https://numbers.example.com/api/send"] });
});
