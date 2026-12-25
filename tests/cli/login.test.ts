// @vitest-environment node
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";

// `lynxp login` opens the sign-in page the server names: only a page of the
// server the CLI is set to, and never through a shell.
const state = vi.hoisted(() => ({ apiUrl: "https://lynxprompt.com", authUrl: "", started: [] as string[][], fails: "" }));
const run = vi.hoisted(() => {
  const never = () => {
    throw new Error("starts a shell");
  };
  return {
    exec: never,
    execFile: never,
    spawn: (command: string, args: string[], options: { shell?: unknown }) => {
      if (options.shell) never();
      state.started.push([command, ...args]);
      const child = {
        on: (event: string, listener: (code: number) => void) => {
          if (event === (state.fails || "exit")) listener(state.fails ? 1 : 0);
          return child;
        },
        unref: () => {},
      };
      return child;
    },
  };
});

vi.mock("../../cli/src/config.js", () => ({
  isAuthenticated: () => false,
  getApiUrl: () => state.apiUrl,
  setToken: () => {},
  setUser: () => {},
}));
vi.mock("../../cli/src/api.js", () => ({
  ApiRequestError: class extends Error {},
  api: {
    initCliSession: async () => ({ session_id: "s1", auth_url: state.authUrl }),
    pollCliSession: async () => ({ status: "completed", token: "lp_x", user: { id: "u", email: "u@example.org", name: null } }),
  },
}));
vi.mock("ora", () => ({
  default: () => {
    const s = { start: () => s, stop: () => s, succeed: () => s, fail: () => s, warn: () => s };
    return s;
  },
}));
// A kernel name with "microsoft" means WSL: these tests can run there
vi.mock("node:os", async (actual) => ({ ...(await actual<typeof import("node:os")>()), release: () => "6.8.0-generic" }));
vi.mock("child_process", () => ({ ...run, default: run }));
vi.mock("node:child_process", () => ({ ...run, default: run }));

const LOGIN = "../../cli/src/commands/login";
let loginCommand: () => Promise<void>;
beforeAll(async () => {
  ({ loginCommand } = await import(/* @vite-ignore */ LOGIN));
});

const platform = process.platform;
const on = (name: string) => Object.defineProperty(process, "platform", { value: name, configurable: true });

let printed: string[];
beforeEach(() => {
  Object.assign(state, { apiUrl: "https://lynxprompt.com", started: [], fails: "" });
  printed = [];
  on("darwin");
  vi.stubGlobal("setTimeout", (f: () => void) => void queueMicrotask(f));
  vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => void printed.push(a.join(" ")));
  vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => void printed.push(a.join(" ")));
  vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
    throw new Error(`exit ${code}`);
  }) as never);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  on(platform);
});

describe("lynxp login", () => {
  it.each([
    ["https://lynxprompt.com", "https://lynxprompt.com/auth/signin?cli_session=s1"],
    ["https://lynxprompt.geiser.cloud", "https://lynxprompt.com/auth/signin?cli_session=s1"],
    ["https://lynxprompt.com/", "https://lynxprompt.geiser.cloud/auth/signin?cli_session=s1"],
    ["http://localhost:3000", "http://localhost:3000/auth/signin?cli_session=s1"],
  ])("set to %s, opens %s", async (apiUrl, authUrl) => {
    Object.assign(state, { apiUrl, authUrl });
    await loginCommand();
    expect(state.started).toEqual([["open", authUrl]]);
  });

  it.each([
    "https://other.example.org/auth/signin",
    "http://lynxprompt.com/auth/signin",
    "https://lynxprompt.com@other.example.org/",
    "https://user:pass@lynxprompt.com/auth/signin",
    "https://user@lynxprompt.com/auth/signin",
    "file:///Applications/Some.app",
    "vscode://extension/x",
    "not a url",
  ])("does not open %s", async (authUrl) => {
    state.authUrl = authUrl;
    await expect(loginCommand()).rejects.toThrow("exit 1");
    expect(state.started).toEqual([]);
    expect(printed.join("\n")).toMatch(/lynxp config set-url|holds a user name/);
  });

  it.each([
    ["darwin", "open"],
    ["linux", "xdg-open"],
    ["win32", "D:\\Windows\\System32\\rundll32.exe"],
  ])("on %s starts %s with the address as one argument", async (name, command) => {
    on(name);
    vi.stubEnv("SystemRoot", "D:\\Windows");
    vi.stubEnv("WSL_DISTRO_NAME", "");
    state.authUrl = "https://lynxprompt.com/auth/signin?cli_session=s1&next=%2Fdocs";
    await loginCommand();
    const [started] = state.started;
    expect([started[0], started.at(-1), state.started.length]).toEqual([command, state.authUrl, 1]);
  });

  it("encodes characters that are more than text to a shell or a terminal", async () => {
    state.authUrl = "https://lynxprompt.com/auth/sign'in;(x)?a=$(id)&b=`x`&c=\"q\"&d='s';e fg\u001b[1m|h\\i#$(j)`k`";
    await loginCommand();
    const url = state.started[0][1];
    expect(url).toMatch(/^https:\/\/lynxprompt\.com\/[\w\-.~:/?#[\]@!&*+,=%]+$/);
    expect(decodeURIComponent(url)).toBe(state.authUrl); // The same page
    expect(printed.join("\n")).toContain(url);
  });

  it("prints the address on WSL without starting anything", async () => {
    on("linux");
    vi.stubEnv("WSL_DISTRO_NAME", "Ubuntu");
    state.authUrl = "https://lynxprompt.com/auth/signin?cli_session=s1";
    await loginCommand();
    expect(state.started).toEqual([]);
    expect(printed.join("\n")).toContain(state.authUrl);
    expect(printed.join("\n")).toContain("open the URL above manually");
  });

  it.each(["error", "exit"])("asks to open the address by hand when the opener ends with %s", async (event) => {
    state.fails = event;
    state.authUrl = "https://lynxprompt.com/auth/signin?cli_session=s1";
    await loginCommand();
    expect(printed.join("\n")).toContain("open the URL above manually");
  });
});
