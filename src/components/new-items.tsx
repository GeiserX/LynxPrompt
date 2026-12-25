"use client";

import { memo, useCallback, useDeferredValue, useEffect, useId, useMemo, useRef, useState } from "react";
import { asText } from "../../packages/core/src/kinds";
import { LIMITS } from "../../packages/core/src/limits";
import { api, Refusal, textOf } from "@/lib/api";
import { hasPlace, pull } from "@/lib/commands";
import { keepForSignIn, NEW_MINUTES, takeAfterSignIn } from "@/lib/drafts";
import type { Dropped } from "@/lib/drop";
import { once, problemsOf, sortFiles, textsOf, type Found } from "@/lib/files";
import { count } from "@/lib/format";
import { visible } from "@/lib/hidden";
import { KIND, KINDS, starter, type Kind } from "@/lib/kinds";
import type { CollectionDetail, CollectionSummary, ItemDetail, Listed } from "@/lib/types";
import { holdsSecret, reviewOf } from "../../packages/core/src/findings";
import { Command, Confirm, Waiting, usePatience, useStarted } from "./controls";
import { DropZone } from "./drop-zone";
import { Fold, Lines } from "./lines";
import { Findings, looksSecret } from "./review";
import { SecretsAsk } from "./secrets";
import { KindMark, Name, Notice, Outside, Shown, Size } from "./text";

type Place = { id: string; name: string; public: boolean };
type Entry = Found & {
  key: number;
  /** It was written here, so its text stays open to be written. */
  open?: boolean;
  error?: string;
  /** The collection that may hold it already: the answer to its save got lost. */
  unclear?: string;
  /** Left out by the person, who can bring it back. */
  out?: boolean;
  saved?: ItemDetail;
};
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
/** Once per list of files, not once per key. */
const findingsOf = once((kind, files) => reviewOf(kind, files, { itemId: null, version: null }).findings);
const secretsIn = (e: Entry) => findingsOf(e.kind, e.files).filter(looksSecret);
const secretTexts = (e: Entry) => [...(holdsSecret(e.name) ? ["A name"] : []), ...(holdsSecret(e.description) ? ["A description"] : [])];
const sameContent = (a: Entry | undefined, b: Entry) => a?.files === b.files && a.name === b.name && a.description === b.description;
const problemsIn = (e: Entry) => [...problemsOf(e.kind, e.files), ...(e.kind !== "skill" && !e.name.trim() ? [{ text: "The name is missing." }] : [])];

/** From a drop to saved items: sorted, named, checked, and only then sent. */
export function NewItems({ origin, signedIn, places: first, place, ready, home, title }: Props) {
  const next = useRef(1);
  const [places, setPlaces] = useState(first);
  const [entries, setEntries] = useState<Entry[]>(ready ? [{ ...ready, key: 0, open: true }] : []);
  const [left, setLeft] = useState<{ junk: string[]; rest: string[] }>({ junk: [], rest: [] });
  const [to, setTo] = useState(place ?? first[0]?.id ?? "");
  const [newPlace, setNewPlace] = useState("");
  /** What the person agreed to show to everyone: this list of entries, in this collection. Any change makes another list. */
  const [agreed, setAgreed] = useState<{ entries: Entry[]; to: string } | null>(null);
  /** What the person was asked about because it looks like a password, and what they said is none. */
  const [asked, setAsked] = useState<Entry[] | null>(null);
  const noSecret = useRef(new Map<number, Entry>());
  const [state, setState] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const { wait, patiently } = usePatience();
  const started = useStarted();
  const running = useRef(false);
  const leaving = useRef(false);
  const ids = useId();

  const add = (found: (Found & { open?: boolean })[], open = false) => setEntries((old) => [...old, ...found.map((f) => ({ open, ...f, key: next.current++ }))]);
  const change = useCallback((key: number, more: Partial<Entry>) => setEntries((old) => old.map((e) => (e.key === key ? { ...e, ...more } : e))), []);

  useEffect(() => {
    const address = new URL(location.href);
    const name = address.searchParams.get("draft");
    if (!name) return;
    // They are there once, and so is their name
    address.searchParams.delete("draft");
    history.replaceState(history.state, "", address.pathname + address.search);
    void takeAfterSignIn(name).then((draft) => (draft ? setEntries((old) => [...old, ...draft.items.map((f) => ({ ...f, key: next.current++ }))]) : setOver(true)));
  }, []);

  const waiting = entries.filter((e) => !e.saved && !e.out);
  const saved = entries.filter((e) => e.saved);
  const out = entries.filter((e) => e.out);
  useEffect(() => {
    const ask = (event: BeforeUnloadEvent) => { if (!leaving.current) event.preventDefault(); };
    // Back to a page that was left after a save: it would offer the same items again
    const back = (event: PageTransitionEvent) => { if (event.persisted && leaving.current) location.reload(); };
    if (waiting.length || state) window.addEventListener("beforeunload", ask);
    window.addEventListener("pageshow", back);
    return () => { window.removeEventListener("beforeunload", ask); window.removeEventListener("pageshow", back); };
  }, [waiting.length, state]);

  const take = ({ files, skipped }: Dropped) => {
    const { items, junk, rest } = sortFiles(files);
    setError(null);
    setOver(false);
    setLeft({ junk: [...skipped, ...junk], rest });
    if (items.length) add(items);
    else setError(files.length ? "No item was found. A skill is a folder with a file SKILL.md in it. A single file, such as AGENTS.md, can be dropped alone." : "There was no file in it.");
  };

  const blocked = waiting.filter((e) => problemsIn(e).length > 0).length;
  const unclear = waiting.filter((e) => e.unclear).length;
  const target = places.find((p) => p.id === to);
  const toPublic = target?.public ?? false;
  // While somebody types, the list of findings comes a moment later. Until then nobody can agree to it
  const settled = useDeferredValue(entries);
  const checked = useMemo(() => new Map(settled.map((e) => [e.key, e])), [settled]);
  const seen = toPublic && agreed?.entries === entries && agreed.to === to;
  const busy = state !== null;

  /** One at a time, and the page stays closed for changes when it goes on to another one. */
  const alone = async (work: () => Promise<void>) => {
    if (running.current) return;
    running.current = true;
    setError(null);
    try {
      await work();
    } catch (problem) {
      setError(textOf(problem));
    }
    if (leaving.current) return;
    running.current = false;
    setState(null);
  };

  /** Asks first about what looks like a password. In a public collection the person has just looked at the same list. */
  function trySave() {
    const open = seen ? [] : waiting.filter((e) => !sameContent(noSecret.current.get(e.key), e) && (secretsIn(e).length > 0 || secretTexts(e).length > 0));
    if (open.length) return setAsked(entries);
    setAsked(null);
    void alone(save);
  }
  const question = asked === entries && !busy ? waiting : null;

  async function toSignIn() {
    setState("Keeping your files in this browser…");
    const name = await keepForSignIn(waiting.map(({ kind, name, description, files, repositoryPath, open }) => ({ kind, name, description, files, repositoryPath, open })));
    if (!name) return setError("This browser keeps no data for the page, so the files would be lost. Sign in first, then add them again.");
    leaving.current = true;
    location.assign(`/signin?to=${encodeURIComponent(`/new?draft=${name}`)}`);
  }

  /** Makes the collection that was asked for. When the answer gets lost, it looks whether it is there. */
  async function makePlace(): Promise<string> {
    setState("Making the collection…");
    const known = new Set(places.map((p) => p.id));
    const found = await api<CollectionDetail>("POST", "/collections", { json: { name: newPlace } }).catch(async (problem) => {
      if (!(problem instanceof Refusal) || problem.code !== "unclear") throw problem;
      const lost = new Refusal("unclear", { text: "The answer of the server got lost, so it is not clear whether the collection was made. Look into your library before you try again. Your files are still here." });
      const all: CollectionSummary[] = [];
      for (let cursor: string | null = ""; cursor !== null; ) {
        const page: Listed<CollectionSummary> = await api<Listed<CollectionSummary>>("GET", "/collections", { query: { limit: "100", ...(cursor ? { cursor } : {}) } }).catch(() => { throw lost; });
        all.push(...page.data);
        cursor = page.nextCursor;
      }
      const made = all.find((c) => !known.has(c.id) && c.name === newPlace.trim());
      if (!made) throw lost;
      return made;
    });
    setPlaces((old) => [...old, { id: found.id, name: found.name, public: false }]);
    setTo(found.id);
    return found.id;
  }

  async function save() {
    // What the person sees now is what goes out. Nothing can change until it is done
    const [batch, publicReviewed] = [waiting, seen];
    const collectionId = to === NEW_PLACE ? await makePlace() : to;
    let last: ItemDetail | undefined;
    let failed = 0;
    for (const [i, entry] of batch.entries()) {
      setState(`Saving ${i + 1} of ${batch.length}. Nothing can be changed until it is done.`);
      const { kind, files, repositoryPath } = entry;
      const meta = {
        collectionId, kind, description: entry.description.trim() || null, publicReviewed,
        ...(kind === "skill" ? {} : { name: entry.name.trim() }), ...(kind !== "skill" && repositoryPath ? { repositoryPath } : {}),
      };
      try {
        last = await patiently(() => api<ItemDetail>("POST", "/items", { meta, files }));
        change(entry.key, { saved: last, error: undefined });
      } catch (problem) {
        failed++;
        const code = problem instanceof Refusal ? problem.code : "";
        if (code === "review_required") {
          // Somebody published the collection meanwhile
          setPlaces((old) => old.map((p) => (p.id === collectionId ? { ...p, public: true } : p)));
          setError("This collection has become public in the meantime. Look at the files once more below, or choose another collection.");
          break;
        }
        if (code === "unclear") {
          change(entry.key, { unclear: collectionId, error: undefined });
          break;
        }
        if (code === "stopped") {
          setError(textOf(problem));
          break;
        }
        change(entry.key, { error: textOf(problem) });
        // The others would fail in the same way
        if (["offline", "sign_in_required", "invalid_credential"].includes(code)) break;
      }
    }
    // One item: its page starts with how to install it
    if (last && !failed && !saved.length && batch.length === 1) {
      leaving.current = true;
      location.assign(`/c/${last.collectionId}/${last.id}?saved=${last.version}`);
    }
  }
  const whole = new Set(saved.map((e) => e.saved!.collectionId));
  return (
    <div className="new">
      {!waiting.length && !saved.length && <DropZone title={title} onFiles={take} />}
      {error && <Notice tone="error">{error}</Notice>}
      <Waiting wait={wait} />
      {over && <Notice title="The files are not here any more"><p>They wait for a sign-in for {NEW_MINUTES} minutes, and are there once. Add them again. Now you can save them right away.</p></Notice>}
      {!home && !entries.length && (
        <section className="panel">
          <h2>Or start from an example</h2>
          <div className="stack">
            {KINDS.map((kind) => (
              <div key={kind} className="row">
                <div className="grow"><strong>{KIND[kind].name}</strong><p className="hint">{KIND[kind].what}</p></div>
                <button type="button" onClick={() => { const files = starter(kind); setError(null); setOver(false); add([{ kind, files, ...textsOf(kind, files) }], true); }}>Start with {kind === "instructions" || kind === "agent" ? "an" : "a"} {kind === "mcp" ? "config" : kind === "instructions" ? "instructions file" : kind}</button>
              </div>
            ))}
          </div>
        </section>
      )}

      {saved.length > 0 && (
        <section aria-label="Saved">
          <Notice tone="good" title={`${count(saved.length, "item")} saved`}>{waiting.length > 0 && !busy && <p>{count(waiting.length, "item")} below {waiting.length === 1 ? "is" : "are"} not saved yet.</p>}</Notice>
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
              {whole.size === 1 && saved.every((e) => hasPlace({ kind: e.kind, file: e.files[0].path, repositoryPath: e.repositoryPath })) && (
                <>
                  <h2>Install the whole collection</h2>
                  <p>In the folder of your project:</p>
                  <Command>{pull(origin, saved[0].saved!.collectionId)}</Command>
                </>
              )}
              <div className="actions">
                <a className="button primary" href={`/c/${saved[0].saved!.collectionId}`}>Open the collection</a>
                <button type="button" onClick={() => { setEntries([]); setLeft({ junk: [], rest: [] }); }}>Add more</button>
              </div>
            </>
          )}
        </section>
      )}

      {waiting.length > 0 && (
        <>
          <form id={`${ids}save`} onSubmit={(event) => { event.preventDefault(); if (signedIn) trySave(); else void alone(toSignIn); }}>
            {left.junk.length > 0 && (
              <Notice title={`${count(left.junk.length, "file or folder", "files and folders")} left out`}>
                <p>The operating system, git or a package manager made them: <span className="mono small">{left.junk.slice(0, 20).map(visible).join(", ")}{left.junk.length > 20 && ` and ${left.junk.length - 20} more`}</span></p>
              </Notice>
            )}
            {left.rest.length > 0 && (
              <Notice title={`${count(left.rest.length, "file")} not used`}>
                <p>They lie in no skill, and no agent reads them where they are.</p>
                <details><summary>Show them</summary><ul className="mono small">{left.rest.slice(0, 500).map((path) => <li key={path}><Name>{path}</Name></li>)}{left.rest.length > 500 && <li>and {left.rest.length - 500} more</li>}</ul></details>
              </Notice>
            )}
            <h2>{waiting.length === 1 ? "One item to save" : `${waiting.length} items to save`}</h2>
            {waiting.map((entry) => <Card key={entry.key} entry={entry} checked={checked.get(entry.key) ?? entry} asPublic={toPublic} disabled={busy} change={change} />)}
            {signedIn ? (
              <div className="stack">
                <div className="row">
                  <div className="grow">
                    <label htmlFor={`${ids}to`}>Save in</label>
                    <select id={`${ids}to`} value={to} disabled={busy} onChange={(e) => { setTo(e.target.value); setAgreed(null); }}>
                      {places.map((p) => <option key={p.id} value={p.id}>{visible(p.name)}{p.public ? " (public)" : ""}</option>)}
                      <option value={NEW_PLACE}>A new collection…</option>
                    </select>
                  </div>
                  {to === NEW_PLACE && (
                    <div className="grow">
                      <label htmlFor={`${ids}name`}>Name of the collection</label>
                      <input id={`${ids}name`} value={newPlace} disabled={busy} onChange={(e) => setNewPlace(e.target.value)} maxLength={LIMITS.nameCharacters} required />
                    </div>
                  )}
                </div>
                {toPublic && (
                  <Notice title="This collection is public">
                    <p>Everyone will be able to read these files. Look at each one above, above all for passwords and private names. After a change you are asked again.</p>
                    <label className="check"><input type="checkbox" checked={seen} disabled={busy || settled !== entries} onChange={(e) => setAgreed(e.target.checked ? { entries, to } : null)} /> I looked at the files, and everyone may read them</label>
                  </Notice>
                )}
              </div>
            ) : (
              <p className="muted">Sign in to save. The files wait in this browser for {NEW_MINUTES} minutes until you are back.</p>
            )}
          </form>
          {question && (
            <SecretsAsk
              findings={question.flatMap(secretsIn)} texts={[...new Set(question.flatMap(secretTexts))]} disabled={busy}
              save={() => { for (const e of question) noSecret.current.set(e.key, e); setAsked(null); void alone(save); }}
            />
          )}
          {/* Outside of the form, because one of these asks with a form of its own */}
          <div className="actions">
            <button type="submit" form={`${ids}save`} className="primary" disabled={busy || !started || blocked > 0 || unclear > 0 || (signedIn && toPublic && !seen)}>
              {signedIn ? (waiting.length === 1 ? "Save" : `Save ${waiting.length} items`) : "Sign in and save"}
            </button>
            <Confirm title="Start over?" open="Start over" disabled={busy} action="Throw them away" act={async () => { setEntries(saved); setLeft({ junk: [], rest: [] }); }}>
              <p>{count(waiting.length, "item")} below {waiting.length === 1 ? "is" : "are"} not saved, and what you wrote here goes away. Your own files on this computer stay as they are.</p>
            </Confirm>
            <span role="status" className="muted">{state ?? (blocked ? `${count(blocked, "item")} ${blocked === 1 ? "needs" : "need"} a change first.` : unclear ? "Say first what happened to the item above." : "")}</span>
          </div>
        </>
      )}
      {out.length > 0 && !busy && (
        <p className="muted">Left out: {out.map((e) => <span key={e.key}><Name>{e.name || KIND[e.kind].name}</Name> <button type="button" className="link" onClick={() => change(e.key, { out: false })}>Bring back<span className="sr"> {visible(e.name)}</span></button> </span>)}</p>
      )}
    </div>
  );
}

type CardProps = { entry: Entry; /** The entry that the findings are about. It follows a moment after. */ checked: Entry; asPublic: boolean; disabled: boolean; change: (key: number, more: Partial<Entry>) => void };

const Card = memo(function Card({ entry, checked, asPublic, disabled, change }: CardProps) {
  const id = useId();
  const { kind, files } = entry;
  const problems = problemsIn(entry);
  const onChange = (more: Partial<Entry>) => change(entry.key, { error: undefined, ...more });
  const only = files.length === 1 ? files[0] : undefined;
  // The field stays, whatever is typed or pasted into it: only there it can be mended
  const text = only && entry.open ? (asText(only.data) ?? new TextDecoder().decode(only.data)) : null;
  const size = files.reduce((sum, f) => sum + f.data.length, 0);
  const write = (value: string) => {
    const changed = [{ ...only!, data: new TextEncoder().encode(value) }];
    const texts = textsOf(kind, changed);
    onChange({ files: changed, ...(kind === "skill" ? texts : { description: texts.description || entry.description }) });
  };
  const called = entry.name ? visible(entry.name) : KIND[kind].name;
  return (
    <fieldset className="panel" disabled={disabled}>
      <legend className="sr">{called}</legend>
      <div className="head">
        <div>
          <h3>{entry.name ? <Name>{entry.name}</Name> : "No name yet"} <KindMark kind={kind} /></h3>
          <p className="muted small">{count(files.length, "file")}, <Size>{size}</Size></p>
        </div>
        <button type="button" className="quiet small" onClick={() => onChange({ out: true })}>Leave out<span className="sr"> {called}</span></button>
      </div>
      {entry.unclear && (
        <Notice tone="error" title="It is not clear whether this was saved.">
          <p>The answer of the server got lost. <Outside href={`/c/${entry.unclear}`}>Look into the collection</Outside>, then say what you found.</p>
          <div className="actions">
            <button type="button" className="small" onClick={() => onChange({ unclear: undefined, out: true })}>It is there, so leave it out here</button>
            <button type="button" className="small" onClick={() => onChange({ unclear: undefined })}>It is not there, so save it again</button>
          </div>
        </Notice>
      )}
      {entry.error && <Notice tone="error">{entry.error}</Notice>}
      {problems.length > 0 && (
        <Notice tone="error" title="This cannot be saved yet">
          <ul>{problems.slice(0, 20).map((p, i) => <li key={i}>{p.path !== undefined && <><code><Name>{p.path}</Name></code>: </>}{p.text}</li>)}</ul>
        </Notice>
      )}
      <div className="stack">
        {only && (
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
          entry.description && <p><Shown>{entry.description}</Shown></p>
        ) : (
          <div>
            <label htmlFor={`${id}about`}>Description <span className="hint">optional</span></label>
            <input id={`${id}about`} value={entry.description} maxLength={LIMITS.descriptionCharacters} onChange={(e) => onChange({ description: e.target.value })} />
          </div>
        )}
        {text !== null && (
          <div>
            <label htmlFor={`${id}text`}>Text of <span className="mono"><Name>{only!.path}</Name></span></label>
            <textarea id={`${id}text`} className="code" rows={16} value={text} onChange={(e) => write(e.target.value)} spellCheck={false} />
            {asPublic && <Findings findings={findingsOf(checked.kind, checked.files)} />}
          </div>
        )}
        {text === null && (
          <Fold key={String(asPublic)} open={asPublic} summary="Look at the files">
            {() => (
              <>
                <Findings findings={findingsOf(checked.kind, checked.files)} />
                {files.map((f) => (
                  <Fold key={f.path} summary={<span className="mono small"><Name>{f.path}</Name> <span className="muted"><Size>{f.data.length}</Size>{f.executable && ", executable"}</span></span>}>
                    {() => { const shown = asText(f.data); return shown === null ? <p className="muted">Not text.</p> : <Lines text={shown} label={visible(f.path)} />; }}
                  </Fold>
                ))}
              </>
            )}
          </Fold>
        )}
      </div>
    </fieldset>
  );
});
