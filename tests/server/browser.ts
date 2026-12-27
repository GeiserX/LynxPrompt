import { ORIGIN } from "./world";

const plain = (html: string) => html.replace(/&(amp|quot|lt|gt|#x27);/g, (_, name) => ({ amp: "&", quot: '"', lt: "<", gt: ">", "#x27": "'" })[name as string]!);

/** Where the only form of a page goes, and what it sends. */
export function formOf(html: string): { action: string; fields: Record<string, string> } {
  const [form] = /<form.*<\/form>/s.exec(html) ?? [""];
  const of = (tag: string, name: string) => plain(new RegExp(` ${name}="([^"]*)"`).exec(tag)?.[1] ?? "");
  const fields = Object.fromEntries((form.match(/<input[^>]*>/g) ?? []).map((tag) => [of(tag, "name"), of(tag, "value")]));
  return { action: `${ORIGIN}${of(form, "action")}`, fields };
}

/** One browser: it keeps cookies and follows only the steps of Auth.js itself. */
export class Browser {
  jar = new Map<string, string>();
  constructor(private readonly server: string, readonly address = "192.0.2.10") {}
  async go(url: string, form?: Record<string, string>, origin = ORIGIN, more: Record<string, string> = {}): Promise<{ status: number; to: string; body: any }> {
    const response = await fetch(url.replace(ORIGIN, this.server), {
      method: form ? "POST" : "GET", redirect: "manual", body: form && new URLSearchParams(form),
      headers: { cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join("; "), "x-forwarded-for": this.address, ...(form ? { origin } : {}), ...more },
    });
    for (const line of response.headers.getSetCookie()) {
      const [pair, ...more] = line.split("; ");
      const at = pair.indexOf("=");
      if (!pair.slice(at + 1) || more.includes("Max-Age=0")) this.jar.delete(pair.slice(0, at));
      else this.jar.set(pair.slice(0, at), pair.slice(at + 1));
    }
    const text = await response.text();
    const body = text.startsWith("{") ? JSON.parse(text) : text;
    const next = response.headers.get("location") ?? body.url;
    const to = next ? new URL(next, ORIGIN).toString() : "";
    if (/\/api\/auth\/(error|verify-request|signin\?)/.test(to)) return this.go(to);
    return { status: response.status, to, body };
  }
  async start(provider: string, more: Record<string, string> = {}) {
    const { body } = await this.go(`${ORIGIN}/api/auth/csrf`);
    return this.go(`${ORIGIN}/api/auth/signin/${provider}`, { csrfToken: body.csrfToken, json: "true", callbackUrl: `${ORIGIN}/library`, ...more });
  }
  get session() {
    return { cookie: this.jar.get("next-auth.session-token") };
  }
}
