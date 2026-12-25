"use client";

import { useId, useState } from "react";
import { LIMITS } from "../../packages/core/src/limits";
import { api } from "@/lib/api";
import { login } from "@/lib/commands";
import { forgetDrafts } from "@/lib/drafts";
import { ago, count, day } from "@/lib/format";
import type { Token } from "@/lib/types";
import { visible } from "@/lib/hidden";
import { Confirm, Copy, Dialog, Form, useFocusAfter, useWork } from "./controls";
import { BACKUPS, Name, Notice } from "./text";

type Place = { id: string; name: string };
const ROLE = { read: "reads", write: "reads and saves", read_link: "read link" };
const DAYS = [1, 7, 30, 90, 365];
export const UNCLEAR_TOKEN = "The answer of the server got lost, and the secret with it. Load this page again. If the new one is in the list, revoke it and make another.";

export function NameForm({ name }: { name: string }) {
  const id = useId();
  const [value, setValue] = useState(name);
  const [saved, setSaved] = useState(false);
  const { busy, error, run } = useWork();
  return (
    <Form busy={busy} texts={{ "The name": value }} onSubmit={() => run(async () => { await api("PATCH", "/me", { json: { name: value } }); setSaved(true); })}>
      <div className="row">
        <div className="grow"><label htmlFor={id}>Your name</label><input id={id} value={value} onChange={(e) => { setValue(e.target.value); setSaved(false); }} maxLength={LIMITS.nameCharacters} autoComplete="name" required /></div>
        <button type="submit" disabled={value === name}>Save</button>
      </div>
      <p className="hint" role="status">{saved ? "Saved." : "Nobody else sees it, apart from the admin of this server."}</p>
      {error && <Notice tone="error">{error}</Notice>}
    </Form>
  );
}

/** The secret is on the screen once and is stored nowhere. */
export function Secret({ secret, label, children }: { secret: string; label: string; children?: React.ReactNode }) {
  return (
    <Notice tone="good" title={`${label}: copy it now, it is shown only once`}>
      <div className="command"><code tabIndex={0}>{secret}</code><Copy text={secret} what={label.toLowerCase()} /></div>
      {children}
    </Notice>
  );
}

export function Tokens({ origin, first, places, now }: { origin: string; first: Token[]; places: Place[]; now: number }) {
  const [tokens, setTokens] = useState(first);
  const [made, setMade] = useState<{ id: string; secret: string } | null>(null);
  const [list, focusList] = useFocusAfter<HTMLDivElement>();
  const nameOf = new Map(places.map((p) => [p.id, p.name]));
  return (
    <div ref={list} tabIndex={-1}>
      <Dialog title="New token" open="New token" ask={async () => { setMade(null); return true; }}>
        {(close) => <NewToken places={places} close={close} onMade={(token, secret) => { setTokens((old) => [token, ...old]); setMade({ id: token.id, secret }); close(); }} />}
      </Dialog>
      {made && <Secret secret={made.secret} label="Token"><p>A program sends it as <code>Authorization: Bearer …</code>. The client reads it from <code>LYNXPROMPT_TOKEN</code>.</p></Secret>}
      {tokens.length ? (
        <div className="table" tabIndex={0} role="region" aria-label="Tokens and read links">
          <table>
            <thead><tr><th>Name</th><th>Access</th><th>Last used</th><th>Ends</th><th><span className="sr">Action</span></th></tr></thead>
            <tbody>
              {tokens.map((t) => (
                <tr key={t.id}>
                  <td><Name>{t.name}</Name> <span className="muted mono small">…{t.lastFour}</span></td>
                  <td>{ROLE[t.role]}, {t.scope === "all" ? "everything" : <Name>{nameOf.get(t.collectionId!) ?? "a deleted collection"}</Name>}</td>
                  <td className="nowrap">{t.lastUsedAt ? ago(t.lastUsedAt, now) : "never"}</td>
                  <td className="nowrap">{day(t.expiresAt)}</td>
                  <td>
                    <Confirm title={`Revoke ${t.name}?`} open={<>Revoke<span className="sr"> {visible(t.name)}</span></>} openClass="quiet small" action="Revoke" act={async () => {
                      await api("DELETE", `/tokens/${t.id}`);
                      setMade((old) => (old?.id === t.id ? null : old));
                      setTokens((old) => old.filter((o) => o.id !== t.id));
                      focusList();
                    }}>
                      <p>Every terminal, program or person that uses it loses access at once. This cannot be undone.</p>
                    </Confirm>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <p className="muted">No live tokens. <code>{login(origin)}</code> makes one by itself.</p>}
    </div>
  );
}

function NewToken({ places, close, onMade }: { places: Place[]; close: () => void; onMade: (token: Token, secret: string) => void }) {
  const id = useId();
  const [name, setName] = useState("");
  const [role, setRole] = useState("read");
  const [place, setPlace] = useState("");
  const [days, setDays] = useState(LIMITS.tokenDaysDefault);
  const { busy, error, run } = useWork();
  return (
    <Form busy={busy} texts={{ "The name": name }} onSubmit={() => {
      void run(async () => {
        const made = await api<{ token: Token; secret: string }>("POST", "/tokens", { json: { name, role, scope: place ? "collection" : "all", ...(place ? { collectionId: place } : {}), expiresInDays: days }, unclear: UNCLEAR_TOKEN });
        onMade(made.token, made.secret);
      });
    }}>
      <div className="stack">
        <div><label htmlFor={`${id}n`}>Name</label><input id={`${id}n`} value={name} onChange={(e) => setName(e.target.value)} required maxLength={LIMITS.nameCharacters} placeholder="Build server" /></div>
        <div><label htmlFor={`${id}r`}>It may</label><select id={`${id}r`} value={role} onChange={(e) => setRole(e.target.value)}><option value="read">Read</option><option value="write">Read and save</option></select></div>
        <div><label htmlFor={`${id}p`}>In</label><select id={`${id}p`} value={place} onChange={(e) => setPlace(e.target.value)}><option value="">Everything</option>{places.map((p) => <option key={p.id} value={p.id}>Only {visible(p.name)}</option>)}</select></div>
        <div><label htmlFor={`${id}d`}>For</label><select id={`${id}d`} value={days} onChange={(e) => setDays(Number(e.target.value))}>{DAYS.map((n) => <option key={n} value={n}>{count(n, "day")}</option>)}</select></div>
        <p className="hint">No token can publish, see old versions, move items between collections or change these settings.</p>
      </div>
      {error && <Notice tone="error">{error}</Notice>}
      <div className="actions"><button type="submit" className="primary">Make the token</button><button type="button" className="quiet" onClick={close}>Cancel</button></div>
    </Form>
  );
}

export const EverywhereOut = () => (
  <Confirm title="Sign out everywhere?" open="Sign out everywhere" action="Sign out everywhere" danger={false} act={async () => { await api("DELETE", "/me/sessions"); await forgetDrafts(); location.assign("/signin"); }}>
    <p>Every browser is signed out, this one too. Terminals keep their tokens. You revoke those in the list above. Drafts of changes that you did not save go away in this browser.</p>
  </Confirm>
);

export function DeleteAccount({ confirm, items }: { confirm: string; items: number }) {
  const id = useId();
  const [typed, setTyped] = useState("");
  const { busy, error, run } = useWork();
  return (
    <Dialog title="Delete your account" open="Delete the account…" openClass="danger">
      {(close) => (
        <Form busy={busy} onSubmit={() => run(async () => {
          await api("POST", "/me/delete", { json: { confirm: typed } });
          await forgetDrafts();
          location.assign("/");
        })}>
          <p>This deletes your account, {count(items, "item")} with every version, all collections, tokens and read links, and the drafts in this browser. Nobody can bring them back. Export them first if you want to keep a copy.</p>
          <p>{BACKUPS}</p>
          <label htmlFor={id}>Type <strong className="mono">{confirm}</strong> to go on</label>
          <input id={id} value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" spellCheck={false} />
          {error && <Notice tone="error">{error}</Notice>}
          <div className="actions"><button type="submit" className="danger" disabled={typed !== confirm}>Delete everything</button><button type="button" className="quiet" onClick={close}>Cancel</button></div>
        </Form>
      )}
    </Dialog>
  );
}
