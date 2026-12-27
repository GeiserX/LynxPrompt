// @vitest-environment node
import { execFile, type spawn } from "node:child_process";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openBrowser } from "../../packages/client/src/login";
import { Settings, settingsFolder } from "../../packages/client/src/settings";
import { json, line } from "../../packages/client/src/text";
import { CLI, endedPid, get, lockName, put } from "./serve";

const windows = process.platform === "win32";
let home: string, env: Record<string, string>;
beforeEach(() => {
  home = fs.realpathSync.native(fs.mkdtempSync(join(tmpdir(), "lynxp-home-")));
  env = { HOME: home, USERPROFILE: home, APPDATA: join(home, "Roaming") };
});
afterEach(() => fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 }));
const oldFile = () => (windows ? "Roaming/lynxprompt-nodejs/Config/config.json" : process.platform === "darwin" ? "Library/Preferences/lynxprompt-nodejs/config.json" : ".config/lynxprompt-nodejs/config.json");

describe("the settings of a person", () => {
  it("lie in the settings folder of the system, or in the one that is named", () => {
    const named = resolve(home, "own");
    expect(settingsFolder({ ...env, LYNXPROMPT_CONFIG_DIR: named })).toBe(named);
    expect(() => settingsFolder({ ...env, LYNXPROMPT_CONFIG_DIR: "own" })).toThrow(/absolute/);
    expect(settingsFolder({ ...env, XDG_CONFIG_HOME: named }, "linux")).toBe(join(named, "lynxprompt"));
    expect(settingsFolder({ ...env, APPDATA: named }, "win32")).toBe(join(named, "lynxprompt"));
    expect(settingsFolder(env, "linux")).toBe(join(home, ".config", "lynxprompt"));
  });

  it("are for nobody else to read", () => {
    if (windows) return;
    const settings = new Settings(env);
    settings.changeLogins((v) => { v.server = "https://lynxprompt.example"; });
    const folder = join(home, ".config", "lynxprompt");
    expect([fs.statSync(folder).mode & 0o777, fs.statSync(join(folder, "logins.json")).mode & 0o777]).toEqual([0o700, 0o600]);
    expect(fs.readdirSync(folder)).toEqual(["logins.json"]);
  });

  it("say what to do when their folder cannot be written", () => {
    if (windows || process.getuid?.() === 0) return;
    const folder = join(home, "own");
    fs.mkdirSync(folder, { mode: 0o500 });
    expect(() => new Settings({ ...env, LYNXPROMPT_CONFIG_DIR: folder }).changeLogins(() => {})).toThrow(/cannot be written \(EACCES\)\. Check who owns the folder .* or set LYNXPROMPT_CONFIG_DIR/);
  });

  it("stay as they are when they cannot be read", () => {
    const settings = new Settings(env);
    settings.changeLogins(() => {});
    const path = join(settingsFolder(env), "logins.json");
    for (const text of ["{", '{"format":2}', '{"format":1,"server":null,"confirmed":[],"logins":{"https://a.example":{}}}']) {
      fs.writeFileSync(path, text);
      expect(() => settings.changeLogins((v) => { v.server = "https://b.example"; })).toThrow(/Nothing was changed/);
      expect(fs.readFileSync(path, "utf8")).toBe(text);
    }
  });

  it("lose nothing when several commands write at once", async () => {
    const script = `import(${JSON.stringify(pathToFileURL(join(dirname(CLI), "client.js")).href)}).then(({ Settings }) => { const s = new Settings(); while (Date.now() < process.argv[2]); for (let i = 0; i < 25; i++) s.changeApprovals((v) => { (v.places[process.argv[1]] ??= {})["i" + i] = {}; }); })`;
    // What a command left that was killed. All of them find it at the same time
    fs.mkdirSync(settingsFolder(env), { recursive: true });
    fs.writeFileSync(join(settingsFolder(env), lockName(await endedPid())), "");
    // All of them are up by then, so they write at the same moment
    const start = String(Date.now() + 1500);
    await Promise.all(["a", "b", "c", "d"].map((name) => promisify(execFile)(process.execPath, ["-e", script, name, start], { env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...env } as unknown as NodeJS.ProcessEnv })));
    const { places } = new Settings(env).approvals();
    expect(Object.fromEntries(Object.entries(places).map(([k, v]) => [k, Object.keys(v).length]))).toEqual({ a: 25, b: 25, c: 25, d: 25 });
    expect(fs.readdirSync(settingsFolder(env))).toEqual(["approvals.json"]);
  }, 30_000);
});

describe("the logins of 4.x", () => {
  const token = (n: number) => `lp_${String(n).repeat(64)}`;
  it("are found, one per server, and the official server has one name", () => {
    put(home, { [oldFile()]: JSON.stringify({
      apiUrl: "https://lynxprompt.geiser.cloud/",
      tokens: { "https://lynxprompt.geiser.cloud": { token: token(1) }, "https://lynxprompt.com": { token: token(2) }, "http://192.168.0.10:3000": { token: token(3) }, "ftp://x": { token: token(4) } },
    }) });
    const { server, logins } = new Settings(env).old();
    expect(server).toBe("https://lynxprompt.com");
    expect([...logins]).toEqual([["https://lynxprompt.com", token(2)], ["http://192.168.0.10:3000", token(3)]]);
  });

  it("are forgotten one by one, and everything else in the file stays", () => {
    put(home, { [oldFile()]: JSON.stringify({ apiUrl: "https://a.example", token: token(1), user: { id: "u" }, tokens: { "https://a.example": { token: token(1) }, "https://b.example": { token: token(2) } }, approvedFiles: ["x"] }) });
    new Settings(env).forget("https://a.example", new Set([token(3)]));
    expect(JSON.parse(get(home, oldFile())).token, "a login that is not the revoked one").toBe(token(1));
    new Settings(env).forget("https://a.example", new Set([token(1)]));
    expect(JSON.parse(get(home, oldFile()))).toEqual({ apiUrl: "https://a.example", tokens: { "https://b.example": { token: token(2) } }, approvedFiles: ["x"] });
  });
});

const hook = vi.hoisted(() => ({ version: "Linux version 6.8.0-generic" }));
vi.mock("node:fs", async (original) => {
  const real = await original<typeof import("node:fs")>();
  // Which system the tests run on is no part of them
  return { ...real, readFileSync: ((path: string, ...rest: []) => (path === "/proc/version" ? hook.version : real.readFileSync(path, ...rest))) as typeof real.readFileSync };
});

describe("the browser", () => {
  const address = "https://lynxprompt.example/signin?cli=a&b=$(x)";
  const started = (platform: NodeJS.Platform, more: Record<string, string> = {}) => {
    const start = vi.fn(() => ({ on: () => {}, unref: () => {} }));
    openBrowser(address, more, platform, start as unknown as typeof spawn);
    return start.mock.calls as unknown as [string, string[], { shell: boolean }][];
  };
  it("starts from the program of the system, with the address as one argument and no shell", () => {
    expect(started("darwin")).toEqual([["/usr/bin/open", [address], expect.objectContaining({ shell: false })]]);
    expect(started("linux", { DISPLAY: ":0" })).toEqual([["xdg-open", [address], expect.objectContaining({ shell: false })]]);
    const [[program, args, options]] = started("win32", { SystemRoot: "/Windows" });
    expect([program.replaceAll("\\", "/"), args, options.shell]).toEqual(["/Windows/System32/rundll32.exe", ["url.dll,FileProtocolHandler", address], false]);
  });
  it("does not start without a screen", () => expect(started("linux")).toEqual([]));
  it("does not start in WSL, where the browser is on the other system", () => {
    hook.version = "Linux version 5.15.0-microsoft-standard-WSL2";
    try {
      expect(started("linux", { DISPLAY: ":0" })).toEqual([]);
    } finally {
      hook.version = "Linux version 6.8.0-generic";
    }
  });
});

describe("text of others", () => {
  it("cannot reach the terminal unchanged", () => {
    expect(line`Item ${"a\u001b]0;x\u0007\nb"}`).toBe("Item a\\u{1b}]0;x\\u{7}\\u{a}b");
  });
  it("stays the same value in JSON, with nothing hidden and nothing that a CI log obeys", () => {
    const value = { name: "::error::x\u202e\u{e0041}##[group]\u001b##vso[task.setvariable]", list: ["a b", "ü"] };
    for (const ci of [true, false]) {
      const text = json(value, ci);
      expect(JSON.parse(text)).toEqual(value);
      expect(text).toMatch(/^[\n\x20-\x7eü]+$/);
      // Also when the writing of a control character stands right before it
      expect(JSON.parse(json({ a: `x\tlp_${"0".repeat(64)}`, b: `x\u0000lpr_${"0".repeat(64)}` }, ci))).toEqual({ a: "x\tlp_…", b: "x\u0000lpr_…" });
      expect(json({ a: [`x lpr_${"0".repeat(64)}`], [`lp_${"0".repeat(64)}`]: 1 }, ci).replace(/\s/g, "")).toBe('{"a":["xlpr_…"],"lp_…":1}');
      if (ci) expect(text).not.toMatch(/::|##[a-z]*\[/);
    }
  });
});
