"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { asText } from "../../packages/core/src/kinds";
import { LIMITS } from "../../packages/core/src/limits";
import { api, Refusal, textOf } from "@/lib/api";
import { pull } from "@/lib/commands";
import { dropDraft, keepDraft, NEW, readDraft, type NewDraft } from "@/lib/drafts";
import type { Dropped } from "@/lib/drop";
import { problemsOf, sortFiles, textsOf, type Found } from "@/lib/files";
import { count } from "@/lib/format";
import { KIND, KINDS, starter, type Kind } from "@/lib/kinds";
import type { CollectionDetail, ItemDetail } from "@/lib/types";
import { reviewOf } from "@/server/findings";
import { Command } from "./controls";
import { DropZone } from "./drop-zone";
import { Fold, Lines } from "./lines";
import { Findings } from "./review";
import { KindMark, Name, Notice, Size } from "./text";

type Place = { id: string; name: string; public: boolean };
type Entry = Found & { key: number; /** Its text is shown to be written. */ open?: boolean; error?: string; saved?: ItemDetail };
type Props = {
  origin: string;
  signedIn: boolean;
  places: Place[];
  place?: string;
  /** An item that a page has made ready, such as a command that becomes a skill. */
  ready?: Found;
  /** On the first page the drop zone stands alone. */
  home?: boolean;
  title: string;
};
const NEW_PLACE = "+";
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** From a drop to saved items: sorted, named, checked, and only then sent. */
export function NewItems({ origin, signedIn, places, place, ready, home, title }: Props) {
  const next = useRef(1);
  const [entries, setEntries] = useState<Entry[]>(ready ? [{ ...ready, key: 0, open: true }] : []);
  const [left, setLeft] = useState<{ junk: string[]; rest: string[] }>({ junk: [], rest: [] });
  const [to, setTo] = useState(place ?? places[0]?.id ?? "");
  const [newPlace, setNewPlace] = useState("");
  const [seen, setSeen] = useState(false);
  const [state, setState] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const ids = useId();

  const add = (found: Found[], open = false) => setEntries((old) => [...old, ...found.map((f) => ({ ...f, key: next.current++, open }))]);
  const change = (key: number, more: Partial<Entry>) => setEntries((old) => old.map((e) => (e.key === key ? { ...e, ...more } : e)));

  useEffect(() => {
    if (new URLSearchParams(location.search).get("draft") !== "1") return;
    void readDraft<NewDraft>(NEW).then((draft) => {
      if (draft) setEntries((old) => (old.length ? old : draft.items.map((f) => ({ ...f, key: next.current++, open: true }))));
    });
  }, []);

  const waiting = entries.filter((e) => !e.saved);
  const saved = entries.filter((e) => e.saved);
  useEffect(() => {
    if (!waiting.length || state) return;
    const ask = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [waiting.length, state]);

  const take = ({ files, skipped }: Dropped) => {
    const { items, junk, rest } = sortFiles(files);
    setError(null);
    setSeen(false);
    setLeft({ junk: [...skipped, ...junk], rest });
    if (items.length) add(items);
    else setError(files.length ? "No item was found. A skill is a folder with a file SKILL.md in it. A single file, such as AGENTS.md, can be dropped alone." : "There was no file in it.");
  };

  const problems = useMemo(() => new Map(waiting.map((e) => [e.key, [...problemsOf(e.kind, e.files), ...(e.kind !== "skill" && !e.name.trim() ? [{ text: "The name is missing." }] : [])]])), [waiting]);
  const blocked = waiting.filter((e) => problems.get(e.key)!.length).length;
  const target = places.find((p) => p.id === to);
  const toPublic = target?.public ?? false;

  async function toSignIn() {
    const items = waiting.map(({ kind, name, description, files, repositoryPath }) => ({ kind, name, description, files, repositoryPath }));
    setState("Keeping your files in this browser…");
    const kept = await keepDraft(NEW, { savedAt: Date.now(), items });
    if (kept) return location.assign(`/signin?to=${encodeURIComponent("/new?draft=1")}`);
    setState(null);
    setError("This browser keeps no data for the page, so the files would be lost. Sign in first, then add them again.");
  }

  async function save() {
    setError(null);
    let collectionId = to;
    let last: ItemDetail | undefined;
    let failed = 0;
    try {
      if (to === NEW_PLACE) {
        setState("Making the collection…");
        const made = await api<CollectionDetail>("POST", "/collections", { json: { name: newPlace } });
        places.push({ id: made.id, name: made.name, public: false });
        collectionId = made.id;
        setTo(made.id);
      }
    } catch (problem) {
      setState(null);
      return setError(textOf(problem));
    }
    for (const [i, entry] of waiting.entries()) {
      setState(`Saving ${i + 1} of ${waiting.length}…`);
      const { kind, files, repositoryPath } = entry;
      const meta = {
        collectionId, kind, description: entry.description.trim() || null, publicReviewed: toPublic && seen,
        ...(kind === "skill" ? {} : { name: entry.name.trim() }), ...(kind !== "skill" && repositoryPath ? { repositoryPath } : {}),
      };
      for (;;) {
        try {
          last = await api<ItemDetail>("POST", "/items", { meta, files });
          change(entry.key, { saved: last, error: undefined });
        } catch (problem) {
          if (problem instanceof Refusal && problem.code === "rate_limited") {
            setState("The server asks to wait a moment…");
            await pause(problem.details!.retryAfterSeconds * 1000);
            continue;
          }
          failed++;
          change(entry.key, { error: textOf(problem) });
        }
        break;
      }
    }
    if (!failed) await dropDraft(NEW);
    // One item: its page starts with how to install it
    if (last && !failed && entries.length === 1) return location.assign(`/c/${last.collectionId}/${last.id}?saved=1`);
    setState(null);
  }

  return (
    <div className="new">
      {!waiting.length && !saved.length && <DropZone title={title} onFiles={take} />}
      {error && <Notice tone="error">{error}</Notice>}
      {!home && !entries.length && (
        <section className="panel">
          <h2>Or start from an example</h2>
          <div className="stack">
            {KINDS.map((kind) => (
              <div key={kind} className="row">
                <div className="grow"><strong>{KIND[kind].name}</strong><p className="hint">{KIND[kind].what}</p></div>
                <button type="button" onClick={() => { const files = starter(kind); setError(null); add([{ kind, files, ...textsOf(kind, files) }], true); }}>Start with {kind === "instructions" || kind === "agent" ? "an" : "a"} {kind === "mcp" ? "config" : kind === "instructions" ? "instructions file" : kind}</button>
              </div>
            ))}
          </div>
        </section>
      )}

      {saved.length > 0 && (
        <section aria-label="Saved">
          <Notice tone="good" title={`${count(saved.length, "item")} saved`}>{waiting.length > 0 && !state && <p>{count(waiting.length, "item")} below could not be saved yet.</p>}</Notice>
          <ul className="list">
            {saved.map(({ key, saved: item }) => (
              <li key={key}>
                <div><a className="title" href={`/c/${item!.collectionId}/${item!.id}`}><Name>{item!.name}</Name></a><KindMark kind={item!.kind} /></div>
                <div className="side">{count(item!.fileCount, "file")}</div>
              </li>
            ))}
          </ul>
          {!waiting.length && (
            <>
              <h2>Install all of them</h2>
              <p>In the folder of your project:</p>
              <Command>{pull(origin, saved[0].saved!.collectionId)}</Command>
              <div className="actions">
                <a className="button primary" href={`/c/${saved[0].saved!.collectionId}`}>Open the collection</a>
                <button type="button" onClick={() => { setEntries([]); setLeft({ junk: [], rest: [] }); }}>Add more</button>
              </div>
            </>
          )}
        </section>
      )}

      {waiting.length > 0 && (
        <form onSubmit={(event) => { event.preventDefault(); void (signedIn ? save() : toSignIn()); }}>
          {left.junk.length > 0 && (
            <Notice title={`${count(left.junk.length, "file or folder", "files and folders")} left out`}>
              <p>The operating system, git or a package manager made them: <span className="mono small">{left.junk.slice(0, 20).join(", ")}{left.junk.length > 20 && ` and ${left.junk.length - 20} more`}</span></p>
            </Notice>
          )}
          {left.rest.length > 0 && (
            <Notice title={`${count(left.rest.length, "file")} not used`}>
              <p>They lie in no skill, and no agent reads them where they are.</p>
              <details><summary>Show them</summary><ul className="mono small">{left.rest.slice(0, 500).map((path) => <li key={path}><Name>{path}</Name></li>)}</ul></details>
            </Notice>
          )}
          <h2>{waiting.length === 1 ? "One item to save" : `${waiting.length} items to save`}</h2>
          {waiting.map((entry) => (
            <Card key={entry.key} entry={entry} problems={problems.get(entry.key)!} asPublic={toPublic} disabled={state !== null}
              onChange={(more) => change(entry.key, more)} onRemove={() => setEntries((old) => old.filter((e) => e.key !== entry.key))} />
          ))}
          {signedIn ? (
            <div className="stack">
              <div className="row">
                <div className="grow">
                  <label htmlFor={`${ids}to`}>Save in</label>
                  <select id={`${ids}to`} value={to} onChange={(e) => { setTo(e.target.value); setSeen(false); }}>
                    {places.map((p) => <option key={p.id} value={p.id}>{p.name}{p.public ? " (public)" : ""}</option>)}
                    <option value={NEW_PLACE}>A new collection…</option>
                  </select>
                </div>
                {to === NEW_PLACE && (
                  <div className="grow">
                    <label htmlFor={`${ids}name`}>Name of the collection</label>
                    <input id={`${ids}name`} value={newPlace} onChange={(e) => setNewPlace(e.target.value)} maxLength={LIMITS.nameCharacters} required />
                  </div>
                )}
              </div>
              {toPublic && (
                <Notice title="This collection is public">
                  <p>Everyone will be able to read these files. Look at each one above, above all for passwords and private names.</p>
                  <label className="check"><input type="checkbox" checked={seen} onChange={(e) => setSeen(e.target.checked)} /> I looked at the files, and everyone may read them</label>
                </Notice>
              )}
            </div>
          ) : (
            <p className="muted">Sign in to save. The files wait in this browser until you are back.</p>
          )}
          <div className="actions">
            <button type="submit" className="primary" disabled={state !== null || blocked > 0 || (signedIn && toPublic && !seen)}>
              {signedIn ? (waiting.length === 1 ? "Save" : `Save ${waiting.length} items`) : "Sign in and save"}
            </button>
            <button type="button" className="quiet" disabled={state !== null} onClick={() => { setEntries(saved); setLeft({ junk: [], rest: [] }); void dropDraft(NEW); }}>Start over</button>
            <span role="status" className="muted">{state ?? (blocked ? `${count(blocked, "item")} ${blocked === 1 ? "needs" : "need"} a change first.` : "")}</span>
          </div>
        </form>
      )}
    </div>
  );
}

type CardProps = { entry: Entry; problems: { path?: string; text: string }[]; asPublic: boolean; disabled: boolean; onChange: (more: Partial<Entry>) => void; onRemove: () => void };

function Card({ entry, problems, asPublic, disabled, onChange, onRemove }: CardProps) {
  const id = useId();
  const { kind, files } = entry;
  const only = files.length === 1 ? files[0] : undefined;
  const text = only && only.data.length < 200_000 ? asText(only.data) : null;
  const size = files.reduce((sum, f) => sum + f.data.length, 0);
  const write = (value: string) => {
    const changed = [{ ...only!, data: new TextEncoder().encode(value) }];
    const texts = textsOf(kind, changed);
    onChange({ files: changed, ...(kind === "skill" ? texts : { description: texts.description || entry.description }) });
  };
  const alone = only && !only.path.includes("/");
  return (
    <fieldset className="panel" disabled={disabled}>
      <legend className="sr">{entry.name || KIND[kind].name}</legend>
      <div className="head">
        <div>
          <h3>{entry.name ? <Name>{entry.name}</Name> : "No name yet"} <KindMark kind={kind} /></h3>
          <p className="muted small">{count(files.length, "file")}, <Size>{size}</Size></p>
        </div>
        <button type="button" className="quiet small" onClick={onRemove}>Leave out</button>
      </div>
      {entry.error && <Notice tone="error">{entry.error}</Notice>}
      {problems.length > 0 && (
        <Notice tone="error" title="This cannot be saved yet">
          <ul>{problems.slice(0, 20).map((p, i) => <li key={i}>{p.path !== undefined && <><code><Name>{p.path}</Name></code>: </>}{p.text}</li>)}</ul>
        </Notice>
      )}
      <div className="stack">
        {alone && (
          <div className="row">
            <div>
              <label htmlFor={`${id}kind`}>Kind</label>
              <select id={`${id}kind`} value={kind} onChange={(e) => { const to = e.target.value as Kind; onChange({ kind: to, ...textsOf(to, files) }); }}>
                {KINDS.map((k) => <option key={k} value={k}>{KIND[k].name}</option>)}
              </select>
            </div>
            {kind !== "skill" && (
              <>
                <div className="grow">
                  <label htmlFor={`${id}file`}>File name</label>
                  <input id={`${id}file`} className="mono" value={only.path} onChange={(e) => onChange({ files: [{ ...only, path: e.target.value }], ...(entry.name === only.path ? { name: e.target.value } : {}) })} spellCheck={false} />
                </div>
                <div className="grow">
                  <label htmlFor={`${id}name`}>Name in the library</label>
                  <input id={`${id}name`} value={entry.name} maxLength={LIMITS.nameCharacters} onChange={(e) => onChange({ name: e.target.value })} />
                </div>
              </>
            )}
          </div>
        )}
        {kind === "skill" ? (
          entry.description && <p>{entry.description}</p>
        ) : (
          <div>
            <label htmlFor={`${id}about`}>Description <span className="hint">optional</span></label>
            <input id={`${id}about`} value={entry.description} maxLength={LIMITS.descriptionCharacters} onChange={(e) => onChange({ description: e.target.value })} />
          </div>
        )}
        {text !== null && entry.open ? (
          <div>
            <label htmlFor={`${id}text`}>Text of <span className="mono">{only!.path}</span></label>
            <textarea id={`${id}text`} className="code" rows={16} value={text} onChange={(e) => write(e.target.value)} spellCheck={false} />
          </div>
        ) : (
          <details open={asPublic || undefined}>
            <summary>Look at the files</summary>
            <Findings findings={reviewOf(kind, files, { itemId: null, version: null }).findings} />
            {files.map((f) => {
              const shown = asText(f.data);
              return (
                <Fold key={f.path} summary={<span className="mono small"><Name>{f.path}</Name> <span className="muted"><Size>{f.data.length}</Size>{f.executable && ", executable"}</span></span>}>
                  {() => (shown === null ? <p className="muted">Not text.</p> : <Lines text={shown} label={f.path} />)}
                </Fold>
              );
            })}
          </details>
        )}
      </div>
    </fieldset>
  );
}
