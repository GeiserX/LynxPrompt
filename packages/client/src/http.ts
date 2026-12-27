import * as http from "node:http";
import * as https from "node:https";
import { LIMITS } from "../../core/src";
import { detailsText, Problem } from "./problem";
import { isLoopback } from "./server";
import type { Env } from "./settings";
import { commandText, count, holdsAccess, line, visible, type Line } from "./text";

// One command talks to one server. The origin and the token are fixed when
// `Connection` is made, and nothing in an answer can change either.

export type Ask = { method?: string; json?: unknown; form?: FormData; anonymous?: boolean; maxBytes?: number };
export type Answer = { status: number; body: any; bytes: Buffer; headers: http.IncomingHttpHeaders };

const MB = 1_000_000;
const SILENCE_MS = 30_000;
const DEADLINE_MS = 180_000;
/** After that a person wants to know what the command waits for. */
const SLOW_MS = 5_000;
/** The longest wait that a command takes upon itself when the server asks for one. */
const LONGEST_WAIT_S = 90;

const NETWORK: Record<string, string> = {
  ENOTFOUND: "its name was not found", EAI_AGAIN: "its name was not found", ECONNREFUSED: "it refused the connection", ECONNRESET: "the connection was lost",
  ETIMEDOUT: "it did not answer in time", EHOSTUNREACH: "it cannot be reached", ENETUNREACH: "the network cannot be reached", EPIPE: "the connection was lost",
};
const BETWEEN = "A proxy or something else on the way may have answered";
/** The message of these codes names the fields and paths itself. */
const NAMED = new Set(["invalid_request", "path_refused", "junk_files", "edit_refused"]);
/** What an older server says for them, without the reasons or the paths. */
const NAMELESS = /^(Something in the request is wrong: |Some file paths are not allowed\.$|The zip holds files of the operating system or of git\.$|The list of deleted files does not fit\.$)/;
const isCertificate = (code: string) => /CERT|SIGNATURE|SELF_SIGNED|ALTNAME/.test(code);

/** A secret goes into the `Authorization` header and into no address. */
export function noSecretIn(text: string): void {
  if (holdsAccess(text)) throw new Problem("usage", line`This holds the secret of a token or a read link, so it was not sent. Give the address of a read link as it was given to you, in quotes, and as the first argument of lynxp pull.`);
}

export class Connection {
  /** Told once per wait, so nobody thinks that the command hangs. */
  onWait: (seconds: number) => void = () => {};
  /** Told once, when the answers of a command take long together. */
  onSlow: () => void = () => {};
  /** What is left of `SLOW_MS`. Null when the person was told. */
  private patience: number | null = SLOW_MS;
  private agents = new Map<string, http.Agent>();

  constructor(readonly origin: string, private readonly token: string | null, private readonly userAgent: string, private readonly env: Env = process.env) {}

  /** Keeps the token out of a dump of this object. */
  toJSON() { return { origin: this.origin }; }
  /** Whether an account asks. For a read link and without a login nothing is one's own, whatever the server says. */
  get isAccount(): boolean { return this.token !== null && !this.token.startsWith("lpr_"); }

  private agent(url: URL): http.Agent {
    let agent = this.agents.get(url.protocol);
    if (!agent) {
      // This computer is never behind a proxy. `proxyEnv` reads HTTP_PROXY, HTTPS_PROXY and NO_PROXY
      const proxyEnv = isLoopback(url.hostname) ? undefined : this.env;
      agent = new (url.protocol === "https:" ? https : http).Agent({ keepAlive: true, ...(proxyEnv && { proxyEnv }) } as https.AgentOptions);
      this.agents.set(url.protocol, agent);
    }
    return agent;
  }
  /** Idle connections would hold the process open for some seconds. */
  close(): void { this.agents.forEach((agent) => agent.destroy()); }

  /**
   * An answer below 300, or a `Problem`. Waits when the server asks for a short one, `LONGEST_WAIT_S` in all. A request that got
   * that answer did nothing, so sending it again saves nothing twice.
   */
  async ask(path: string, ask: Ask = {}): Promise<Answer> {
    let body: Buffer | undefined;
    let type: string | undefined;
    if (ask.form) {
      const encoded = new Response(ask.form);
      [body, type] = [Buffer.from(await encoded.arrayBuffer()), encoded.headers.get("content-type")!];
    } else if (ask.json !== undefined) [body, type] = [Buffer.from(JSON.stringify(ask.json)), "application/json"];
    for (let waited = 0; ; ) {
      const answer = await this.timed(() => this.once(path, ask, body, type));
      if (answer.status < 300) {
        // No call of the API answers with a web page
        if (/^text\/html\b/.test(answer.headers["content-type"] ?? "")) throw new Problem("answer_refused", line`A web page came back from ${this.origin}. ${BETWEEN}, for example the sign-in page of a network. Open the address in a browser to see it.`, { sent: true });
        return answer;
      }
      if (answer.status === 429) {
        const seconds = Math.max(1, Math.ceil(Number(answer.headers["retry-after"] ?? answer.body?.details?.retryAfterSeconds)) || 1);
        if (waited + seconds > LONGEST_WAIT_S) throw new Problem("rate_limited", line`${this.origin} takes no more requests for ${count(seconds, "second")}${waited ? ` more, after ${count(waited, "second")} of waiting` : ""}. This request did nothing there. Try again after that.`, { retryAfterSeconds: seconds });
        waited += seconds;
        this.onWait(seconds);
        await new Promise((r) => setTimeout(r, seconds * 1000));
        continue;
      }
      throw this.problem(answer);
    }
  }

  private async timed<T>(work: () => Promise<T>): Promise<T> {
    if (this.patience === null) return work();
    const start = Date.now();
    const timer = setTimeout(() => {
      if (this.patience !== null) this.onSlow();
      this.patience = null;
    }, this.patience);
    try {
      return await work();
    } finally {
      clearTimeout(timer);
      const took = Date.now() - start;
      // Quick answers do not count, however many there are: a login asks again and again
      if (this.patience !== null && took > SLOW_MS / 10) this.patience = Math.max(0, this.patience - took);
    }
  }

  private problem({ status, body, headers }: Answer): Problem {
    const code = typeof body?.error === "string" && /^[a-z_]{1,40}$/.test(body.error) ? (body.error as string) : null;
    if (status < 400) return new Problem("redirect", line`${this.origin} answered with a redirect${headers.location ? ` to ${headers.location.slice(0, 200)}` : ""}. This client never follows one, because the token belongs to one server. If the server has moved, run ${commandText("login", { server: "<address>" })}.`);
    if (status === 410 && code !== "login_closed") return new Problem("server_refused", line`${this.origin} no longer has this address. Install the newest version of this client.`);
    if (!code || typeof body.message !== "string") {
      // A page of a proxy in front, which may have given up waiting while the server went on. 520 to 530 are those of Cloudflare
      if ((status >= 502 && status <= 504) || (status >= 520 && status <= 530)) return new Problem("unavailable", line`${this.origin} is not ready (${status}). Try again in a moment.`, { sent: true, status });
      if (status >= 500) return new Problem("not_lynxprompt", line`${this.origin} failed (${status}), and the answer does not come from LynxPrompt. ${BETWEEN}. Try again later, or tell the operator of the server.`, { sent: true, status });
      return new Problem("not_lynxprompt", line`${this.origin} did not answer like LynxPrompt 5 (${status}). Check the address, and that the server has version 5. A server with version 4 needs the client lynxprompt@4.`);
    }
    // A login changes nothing for a read link, nor for a token that the environment names
    if (code === "invalid_credential" && this.token?.startsWith("lpr_")) return new Problem(code, line`This read link of ${this.origin} does not work. It is mistyped or cut off, has expired, or was revoked. If it is the one that you got, ask the person who sent it for a new one.${this.token === this.env.LYNXPROMPT_TOKEN?.trim() ? " It is in LYNXPROMPT_TOKEN, so put the new one there, or remove the variable." : ""}`);
    if (code === "invalid_credential" && this.token === this.env.LYNXPROMPT_TOKEN?.trim()) return new Problem(code, line`${this.origin} does not accept the token in LYNXPROMPT_TOKEN. It is mistyped or cut off, has expired, or was revoked. If it is the one that you copied, make a new one at ${this.origin}/settings and put it into the variable, or remove the variable.`);
    if (code === "invalid_credential") return new Problem(code, line`${this.origin} does not accept the login. It has expired or was revoked. Run ${commandText("login", { server: this.origin })}.`);
    if (code === "sign_in_required") return new Problem(code, line`This needs a login at ${this.origin}. Run ${commandText("login", { server: this.origin })}.`);
    if (code === "internal") return new Problem(code, line`${this.origin} failed. Nothing was saved. Try again later.`);
    const details = typeof body.details === "object" && body.details ? body.details : {};
    const more = NAMED.has(code) && !NAMELESS.test(body.message) ? null : detailsText(code, details);
    return new Problem(code, line`${this.origin}: ${body.message.slice(0, 1000)}${more ? line` ${more}` : ""}`, details);
  }

  private once(path: string, ask: Ask, body: Buffer | undefined, type: string | undefined): Promise<Answer> {
    noSecretIn(path);
    const url = new URL(path, this.origin);
    if (url.origin !== this.origin) throw new Problem("server_refused", line`${path} leads to another server.`);
    const headers: http.OutgoingHttpHeaders = { accept: "application/json, application/zip", "user-agent": this.userAgent };
    if (this.token && !ask.anonymous) headers.authorization = `Bearer ${this.token}`;
    if (body) Object.assign(headers, { "content-type": type, "content-length": body.length });
    const max = ask.maxBytes ?? 8 * MB;

    return new Promise((done, fail) => {
      const stop = (reason: Line, code = "network", details: Record<string, unknown> = {}) => {
        clearTimeout(deadline);
        fail(new Problem(code, reason, details));
        request.destroy();
      };
      // Before that nothing left this machine. `bytesWritten` of a socket counts bytes that still wait, too
      let isConnected = false;
      const broken = (error: NodeJS.ErrnoException) => {
        const why = error.code ?? "";
        if (isCertificate(why)) return stop(line`The certificate of ${this.origin} is not trusted here (${why}). If your company uses its own certificates, set NODE_EXTRA_CA_CERTS to their file.`, "certificate");
        const proxy = this.proxy(url);
        stop(line`Could not reach ${this.origin}: ${NETWORK[why] ?? visible(error.message || why)}${proxy ? `. The environment sets the proxy ${proxy}` : ""}. Check the network and the address.`, "network", { sent: isConnected });
      };
      const request = (url.protocol === "https:" ? https : http).request(url, { method: ask.method ?? "GET", headers, agent: this.agent(url) }, (response) => {
        const parts: Buffer[] = [];
        let size = 0;
        response.on("data", (part: Buffer) => {
          size += part.length;
          if (size > max) return stop(line`${this.origin} sent more than ${max} bytes, so the answer was not used.`, "answer_refused", { sent: true });
          parts.push(part);
        });
        response.on("error", broken);
        response.on("end", () => {
          clearTimeout(deadline);
          if (!response.complete) return stop(line`The answer from ${this.origin} is incomplete.`, "network", { sent: true });
          const bytes = Buffer.concat(parts);
          let value: unknown;
          if (/^application\/json\b/.test(response.headers["content-type"] ?? "")) {
            try {
              value = JSON.parse(bytes.toString("utf8"));
            } catch { /* An answer without a body that anyone can read */ }
          }
          done({ status: response.statusCode ?? 0, body: value, bytes, headers: response.headers });
        });
      });
      const deadline = setTimeout(() => stop(line`${this.origin} took too long to answer.`, "network", { sent: isConnected }), DEADLINE_MS);
      request.setTimeout(SILENCE_MS, () => stop(line`${this.origin} was silent for ${SILENCE_MS / 1000} seconds.`, "network", { sent: isConnected }));
      request.on("error", broken);
      request.on("socket", (socket) => {
        if (!socket.connecting) isConnected = true;
        else socket.once(url.protocol === "https:" ? "secureConnect" : "connect", () => { isConnected = true; });
      });
      request.end(body);
    });
  }

  /** The proxy of the environment for a message, without a name or password in it. */
  private proxy(url: URL): string | null {
    if (isLoopback(url.hostname)) return null;
    const name = url.protocol === "https:" ? "HTTPS_PROXY" : "HTTP_PROXY";
    try {
      return new URL(this.env[name.toLowerCase()] || this.env[name] || "").host;
    } catch {
      return null;
    }
  }
}

export const DOWNLOAD_BYTES = LIMITS.requestBytes;
