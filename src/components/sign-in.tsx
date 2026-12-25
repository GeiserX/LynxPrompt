"use client";

import { useEffect, useId, useRef, useState } from "react";
import { LIMITS } from "../../packages/core/src/limits";
import { api } from "@/lib/api";
import { startSignIn } from "@/lib/auth-client";
import { count } from "@/lib/format";
import { visible } from "@/lib/hidden";
import { Form, useWork } from "./controls";
import { Notice } from "./text";

type Turnstile = { render: (box: HTMLElement, options: Record<string, unknown>) => string; reset: (id: string) => void; remove: (id: string) => void };
declare global { interface Window { turnstile?: Turnstile } }
const SCRIPT = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

/** The check that a person asks for the mail. Each answer of it works once. */
function useTurnstile(siteKey: string | undefined) {
  const box = useRef<HTMLDivElement>(null);
  const widget = useRef<string>(undefined);
  const [token, setToken] = useState("");
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!siteKey) return;
    const show = () => {
      if (!box.current || widget.current) return;
      widget.current = window.turnstile!.render(box.current, {
        sitekey: siteKey, theme: document.documentElement.dataset.theme, callback: setToken, "expired-callback": () => setToken(""), "error-callback": () => setFailed(true),
      });
    };
    if (window.turnstile) show();
    else {
      const script = document.createElement("script");
      script.src = SCRIPT;
      script.onload = show;
      script.onerror = () => setFailed(true);
      document.head.append(script);
    }
    return () => { if (widget.current) window.turnstile?.remove(widget.current); widget.current = undefined; };
  }, [siteKey]);
  const again = () => { setToken(""); if (widget.current) window.turnstile?.reset(widget.current); };
  return { box, token, failed, again };
}

type Ways = { mail: boolean; github: boolean; google: boolean };

export function SignInForm({ ways, to, again: retry, siteKey }: { ways: Ways; to: string; /** It goes on from a try that did not work. */ again: boolean; siteKey?: string }) {
  const id = useId();
  const [email, setEmail] = useState("");
  const { busy, error, run } = useWork();
  const { box, token, failed, again } = useTurnstile(ways.mail ? siteKey : undefined);
  const start = (provider: "email" | "github" | "google", more?: Record<string, string>) => run(async () => {
    await startSignIn(provider, to, retry, more);
    // The page stays when only the part after # or nothing changed
    again();
  });
  return (
    <div className="stack">
      {ways.mail && (
        <Form busy={busy} className="stack" onSubmit={() => { void start("email", { email: email.trim(), ...(siteKey ? { turnstileToken: token } : {}) }); }}>
          <div>
            <label htmlFor={`${id}m`}>Email</label>
            <input id={`${id}m`} type="email" name="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
          </div>
          {siteKey && <div ref={box} />}
          {failed && <Notice tone="error">The check that you are a person did not load. Allow challenges.cloudflare.com, or use another way to sign in.</Notice>}
          <button type="submit" className="primary" disabled={!!siteKey && !token}>Send me a sign-in link</button>
        </Form>
      )}
      {ways.mail && (ways.github || ways.google) && <p className="muted small">or</p>}
      {ways.github && <button type="button" disabled={busy} onClick={() => start("github")}>Continue with GitHub</button>}
      {ways.google && <button type="button" disabled={busy} onClick={() => start("google")}>Continue with Google</button>}
      {error && <Notice tone="error">{error}</Notice>}
    </div>
  );
}

type Login = { id: string; machine: string; role: "read" | "write"; scope: "all" | "collection"; collectionId: string | null; expiresInDays: number };

/** The person types the code of the terminal and may give it less than it asked for. */
export function ApproveLogin({ login, places }: { login: Login; places: { id: string; name: string }[] }) {
  const id = useId();
  const [code, setCode] = useState("");
  const [role, setRole] = useState(login.role);
  const [place, setPlace] = useState(login.collectionId ?? "");
  const [days, setDays] = useState(login.expiresInDays);
  const [end, setEnd] = useState<"" | "approved" | "denied">("");
  const { busy, error, run } = useWork();
  const path = `/cli/logins/${login.id}`;
  const choices = [...new Set([1, 7, 30, 90, 365, login.expiresInDays])].filter((n) => n <= login.expiresInDays).sort((a, b) => a - b);
  if (end === "approved") return <Notice tone="good" title="The terminal is signed in"><p>Go back to it. You can close this page, and revoke its token at any time in the <a href="/settings#tokens">settings</a>.</p></Notice>;
  if (end === "denied") return <Notice title="Denied"><p>The terminal got nothing. You can close this page.</p></Notice>;
  return (
    <Form busy={busy} className="stack" onSubmit={() => {
      void run(async () => {
        await api("POST", `${path}/approve`, {
          json: { code: code.toUpperCase().replace(/[^A-Z0-9]/g, ""), role, scope: place ? "collection" : "all", ...(place ? { collectionId: place } : {}), expiresInDays: days },
        });
        setEnd("approved");
      });
    }}>
      <div>
        <label htmlFor={`${id}c`}>Code from the terminal</label>
        <input id={`${id}c`} className="mono" value={code} onChange={(e) => setCode(e.target.value)} autoComplete="one-time-code" autoCapitalize="characters" spellCheck={false} required minLength={LIMITS.cliCodeCharacters} maxLength={LIMITS.cliCodeCharacters + 4} />
        <p className="hint">{LIMITS.cliCodeCharacters} letters and digits. If your terminal shows no code, somebody else sent you here. Deny it then.</p>
      </div>
      <div className="row">
        <div className="grow">
          <label htmlFor={`${id}r`}>It may</label>
          <select id={`${id}r`} value={role} onChange={(e) => setRole(e.target.value as Login["role"])}>
            <option value="read">Read only</option>
            {login.role === "write" && <option value="write">Read and save</option>}
          </select>
        </div>
        <div className="grow">
          <label htmlFor={`${id}p`}>In</label>
          <select id={`${id}p`} value={place} onChange={(e) => setPlace(e.target.value)}>
            {login.scope === "all" && <option value="">Your whole library</option>}
            {places.map((p) => <option key={p.id} value={p.id}>Only {visible(p.name)}</option>)}
          </select>
        </div>
        <div className="grow">
          <label htmlFor={`${id}d`}>For</label>
          <select id={`${id}d`} value={days} onChange={(e) => setDays(Number(e.target.value))}>{choices.map((n) => <option key={n} value={n}>{count(n, "day")}</option>)}</select>
        </div>
      </div>
      {error && <Notice tone="error">{error}</Notice>}
      <div className="actions">
        <button type="submit" className="primary">Sign this terminal in</button>
        <button type="button" className="danger" onClick={() => run(async () => { await api("POST", `${path}/deny`); setEnd("denied"); })}>Deny</button>
      </div>
    </Form>
  );
}
