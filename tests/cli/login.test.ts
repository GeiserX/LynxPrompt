// @vitest-environment node
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";

// `lynxp login` opens the sign-in page the server names: only a page of the
// server the CLI is set to, and never through a shell.
const state = vi.hoisted(() => ({ apiUrl: "https://lynxprompt.com", authUrl: "", opened: [] as string[], openFails: false }));
const run = vi.hoisted(() => ({ exec: vi.fn(), execFile: vi.fn() }));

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
const open = vi.hoisted(() => async (url: string) => {
  if (state.openFails) throw new Error("no opener");
  state.opened.push(url);
});
vi.mock("open", () => ({ default: open }));
vi.mock("../../cli/node_modules/open/index.js", () => ({ default: open }));
vi.mock("child_process", () => ({ ...run, default: run }));

const LOGIN = "../../cli/src/commands/login";
let loginCommand: () => Promise<void>;
beforeAll(async () => {
  ({ loginCommand } = await import(/* @vite-ignore */ LOGIN));
});

let printed: string[];
beforeEach(() => {
  Object.assign(state, { apiUrl: "https://lynxprompt.com", opened: [], openFails: false });
  printed = [];
  run.exec.mockReset().mockImplementation((_c: string, cb: (e: null, out: string) => void) => cb(null, ""));
  run.execFile.mockReset().mockImplementation((_c: string, _a: string[], cb: (e: null) => void) => cb(null));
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
    expect(state.opened).toEqual([authUrl]);
  });

  it.each([
    "https://other.example.org/auth/signin",
    "http://lynxprompt.com/auth/signin",
    "https://lynxprompt.com@other.example.org/",
    "file:///Applications/Some.app",
    "vscode://extension/x",
    "not a url",
  ])("does not open %s", async (authUrl) => {
    state.authUrl = authUrl;
    await expect(loginCommand()).rejects.toThrow("exit 1");
    expect(state.opened).toEqual([]);
    expect(run.exec).not.toHaveBeenCalled();
    expect(run.execFile).not.toHaveBeenCalled();
    expect(printed.join("\n")).toContain("lynxp config set-url");
  });

  it("starts the system opener without a shell when the package cannot", async () => {
    state.openFails = true;
    state.authUrl = 'https://lynxprompt.com/auth/signin?cli_session=$(id)"`x`';
    await loginCommand();
    expect(run.exec).not.toHaveBeenCalled();
    expect(run.execFile).toHaveBeenCalledTimes(1);
    expect(run.execFile.mock.calls[0][1]).toContain(new URL(state.authUrl).href);
  });
});
