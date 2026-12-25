"use client";

import { memo, useCallback, useDeferredValue, useEffect, useId, useMemo, useRef, useState } from "react";
import { asText } from "../../packages/core/src/kinds";
import { LIMITS } from "../../packages/core/src/limits";
import type { FileContent } from "../../packages/core/src/paths";
import { api, apiAll, Refusal, textOf } from "@/lib/api";
import { keepForSignIn, NEW, NEW_MINUTES, Session, takeBack, WAITING, type OtherDraft, type Sent, type Waiting as WaitingItems } from "@/lib/drafts";
import type { Dropped } from "@/lib/drop";
import { once, problemsOf, sortFiles, textsOf, type Found } from "@/lib/files";
import { ago, count } from "@/lib/format";
import { visible } from "@/lib/hidden";
import { KIND, KINDS, starter, type Kind } from "@/lib/kinds";
import { fits } from "@/lib/room";
import type { Sending } from "@/lib/secrets";
import { useSecrets } from "@/lib/use-secrets";
import type { CollectionDetail, CollectionSummary, ItemDetail } from "@/lib/types";
import { DRAFT_TEXT, useDraft } from "@/lib/use-draft";
import { reviewOf } from "../../packages/core/src/findings";
import { NotAllShown } from "./changes";
import { Confirm, Waiting, useFocusBack, usePatience, useStarted } from "./controls";
import { DropZone } from "./drop-zone";
import { Fold, Lines } from "./lines";
import { MoreDrafts } from "./more-drafts";
import { Findings, SecretTexts } from "./review";
import { SecretsAsk } from "./secrets";
import { KindMark, Name, Notice, Outside, Shown, Size } from "./text";

type Place = { id: string; name: string; public: boolean; items?: number };
/** What a person typed for a name or a description. The other ones follow the files. */
type Typed = { name?: string; description?: string };
/** One item on the way to the library, as a draft keeps it. */
type Kept = {
  key: number; kind: Kind; files: FileContent[]; repositoryPath?: string; typed: Typed;
  /** It was written here, so its text stays open to be written. */
  open?: boolean;
  /** The collection that may hold it already: the answer to its save got lost. */
  unclear?: string;
  /** Left out by the person, who can bring it back. */
  out?: boolean;
  /** Left out because the person found it in the collection. */
  there?: boolean;
};
type Entry = Kept & { name: string; description: string; error?: string; saved?: ItemDetail };
/** A collection that may have been made: the answer got lost. `known` are the ids that there were before. */
type Lost = { name: string; known: string[] };
type NewDraft = { entries: Kept[]; to: string; newPlace: string; lostPlace: Lost | null };
type Props = {
  /** Whose page this is. Nobody can save without an account. */
  accountId: string | null;
  places: Place[];
  place?: string;
  /** An item that a page has made ready, such as a command that becomes a skill. */
  ready?: Found;
  /** On the first page the drop zone stands alone. */
  home?: boolean;
  title: string;
};
const NEW_PLACE = "+";
const NO_FILES: FileContent[] = [];
/** Once per list of files, not once per key. */
const findingsOf = once((kind, files) => reviewOf(kind, files, {}).findings);
const problemsIn = (e: Entry) => [...problemsOf(e.kind, e.files), ...(e.kind !== "skill" && !e.name.trim() ? [{ text: "The name is missing." }] : [])];

/** A name or a description follows the files until the person types another one. A skill always has those of its SKILL.md. */
function filled(kept: Kept): Entry {
  const texts = textsOf(kept.kind, kept.files);
  return { ...kept, ...texts, ...(kept.kind === "skill" ? {} : kept.typed) };
}
const keptOf = ({ key, kind, files, repositoryPath, typed, open, unclear, out, there }: Entry): Kept => ({ key, kind, files, repositoryPath, typed, open, unclear, out, there });
/** What is sent for one item. */
const sendingOf = (e: Entry): Sending => ({ kind: e.kind, files: e.files, texts: { "A name": e.kind === "skill" ? "" : e.name, "A description": e.description } });

/** From a drop to saved items: sorted, named, checked, and only then sent. */
export function NewItems({ accountId, places: first, place, ready, home, title }: Props) {
  const next = useRef(1);
  const signedIn = accountId !== null;
  const [places, setPlaces] = useState(first);
  // What a page made ready is no work of a person, so it is no draft until something changes
  const [untouched] = useState<Entry[]>(() => (ready ? [filled({ key: 0, kind: ready.kind, files: ready.files, typed: {}, open: true })] : []));
  const [entries, setEntries] = useState(untouched);
  const [left, setLeft] = useState<{ junk: string[]; rest: string[] }>({ junk: [], rest: [] });
  const [to, setTo] = useState(place ?? first[0]?.id ?? "");
  const [newPlace, setNewPlace] = useState("");
  const [lostPlace, setLostPlace] = useState<Lost | null>(null);
  /** What the person agreed to show to everyone: this list of entries, in this collection. Any change makes another list. */
  const [agreed, setAgreed] = useState<{ entries: Entry[]; to: string } | null>(null);
  const [state, setState] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const [back, setBack] = useState<{ title: string; text: string } | null>(null);
  const [others, setOthers] = useState<OtherDraft[]>([]);
  const [today, setToday] = useState(0);
  const { wait, patiently } = usePatience();
  const started = useStarted();
  const running = useRef(false);
  const ids = useId();
  const form = useRef<HTMLFormElement>(null);
  const busy = state !== null;
  const remember = useFocusBack(busy, () => document.getElementById(`${ids}go`));

  const add = (found: Omit<Kept, "key">[]) => setEntries((old) => [...old, ...found.map((f) => filled({ ...f, key: next.current++ }))]);
  const change = useCallback((key: number, more: Partial<Entry>) => setEntries((old) => old.map((e) => (e.key === key ? { ...filled({ ...e, ...more }), error: more.error, saved: more.saved } : e))), []);

  const waiting = entries.filter((e) => !e.saved && !e.out);
  const saved = entries.filter((e) => e.saved);
  const out = entries.filter((e) => e.out);

  // ---- the draft

  // On the first page nobody is signed in, and nothing is kept before somebody signs in
  const [session, setSession] = useState<Session<NewDraft> | null>(null);
  const [read, setRead] = useState(!signedIn);
  const now = useMemo<NewDraft | null>(() => {
    const open = entries.filter((e) => !e.saved && !e.there);
    // What was left out goes with the save of the others
    if (entries === untouched || !open.length || (open.every((e) => e.out) && entries.some((e) => e.saved))) return null;
    return { entries: open.map(keptOf), to, newPlace, lostPlace };
  }, [entries, untouched, to, newPlace, lostPlace]);
  const draft = useDraft(session, now, { active: read && !busy, busy });

  const loading = useRef(false);
  useEffect(() => {
    if (loading.current) return;
    loading.current = true;
    const address = new URL(location.href);
    const came = address.searchParams.has("draft");
    if (came) {
      // The files are there once, and so is their name
      address.searchParams.delete("draft");
      history.replaceState(history.state, "", address.pathname + address.search);
    }
    void (async () => {
      if (accountId === null) {
        const items = await takeBack();
        if (items) {
          const all = items.map((item) => filled({ ...item, key: next.current++, typed: item.typed ?? {} }));
          setEntries((old) => (old === untouched ? all : [...all, ...old]));
        }
        return setOver(came);
      }
      const mine = new Session<NewDraft>(accountId, NEW, NEW + address.search);
      const taken = await mine.adopt((items) => ({ entries: items.map((item, key) => ({ ...item, key: key + 1, typed: item.typed ?? {} })), to: "", newPlace: "", lostPlace: null }));
      const found = await mine.read();
      setOthers(await mine.others());
      setToday(Date.now());
      if (came && !taken) setOver(true);
      if (found) {
        const { sent } = found;
        // A part that was on its way when the page went is not sent again by itself
        const all = found.draft.entries.filter((e) => sent[e.key]?.is !== "saved").map((e) => filled({ ...e, unclear: sent[e.key]?.place ?? e.unclear, key: next.current++ }));
        const made = sent[NEW_PLACE];
        const wanted = made?.is === "saved" ? made.place : found.draft.to;
        const known = wanted === NEW_PLACE || first.some((p) => p.id === wanted);
        const lost = made?.is === "sent" ? { name: found.draft.newPlace, known: made.place.split(" ") } : found.draft.lostPlace;
        const target = lost ? "" : known ? wanted : wanted ? "" : (place ?? first[0]?.id ?? "");
        // Somebody can have been faster than the browser
        setEntries((old) => (old === untouched ? all : [...all, ...old]));
        setTo(target);
        setNewPlace(found.draft.newPlace);
        setLostPlace(lost);
        const gone = found.draft.entries.length - all.length;
        if (!taken) setBack({ title: "Your draft is back", text: `It is what you had not saved ${ago(new Date(found.draft.savedAt), Date.now())}.${gone ? ` ${count(gone, "item")} of it ${gone === 1 ? "was" : "were"} saved already.` : ""}` });
      }
      setSession(mine);
      setRead(true);
    })();
  }, [accountId, first, place, untouched]);

  const take = ({ files, skipped }: Dropped) => {
    const { items, junk, rest } = sortFiles(files);
    setError(null);
    setOver(false);
    setLeft({ junk: [...skipped, ...junk], rest });
    if (items.length) add(items.map(({ kind, files: some, repositoryPath }) => ({ kind, files: some, repositoryPath, typed: {} })));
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
  const hiddenHere = useMemo(() => (toPublic ? settled.filter((e) => !e.saved && !e.out).flatMap((e) => e.files.filter((f) => { const text = asText(f.data); return text === null || !fits([text]); }).map((f) => f.path)) : []), [toPublic, settled]);

  /** One at a time, and the page stays closed for changes when it goes on to another one. */
  const alone = async (work: () => Promise<void>) => {
    if (running.current) return;
    running.current = true;
    remember();
    setError(null);
    setBack(null);
    try {
      await work();
    } catch (problem) {
      setError(textOf(problem));
    }
    if (draft.isLeaving()) return;
    running.current = false;
    setState(null);
  };

  const secrets = useSecrets();
  const sending: Sending[] = [...waiting.map(sendingOf), ...(to === NEW_PLACE ? [{ kind: "instructions" as const, files: NO_FILES, texts: { "The name of the collection": newPlace } }] : [])];
  const question = busy ? null : secrets.question(sending);
  /** Asks first about what looks like a password. In a public collection the person has just looked at the same list. */
  const trySave = () => { if (seen || secrets.pass(sending)) void alone(save); };
  const canSave = !busy && started && read && !blocked && !unclear && (!signedIn || (to !== "" && (!toPublic || seen)));

  async function toSignIn() {
    setState("Keeping your files in this browser…");
    const items: WaitingItems = waiting.map(({ kind, name, description, files, repositoryPath, open, typed }) => ({ kind, name, description, files, repositoryPath, open, typed }));
    if (!(await keepForSignIn(items))) return setError("This browser keeps no data for the page, so the files would be lost. Sign in first, then add them again.");
    await draft.goes(() => location.assign(`/signin?to=${encodeURIComponent(WAITING)}`));
  }

  /** Makes the collection that was asked for. Null when nobody knows whether it was made. A name is no proof, so then the person says where to go on. */
  async function makePlace(sent: Sent): Promise<string | null> {
    setState("Making the collection…");
    const known = places.map((p) => p.id);
    await session?.mark({ ...sent, [NEW_PLACE]: { is: "sent", place: known.join(" ") } });
    try {
      const made = await api<CollectionDetail>("POST", "/collections", { json: { name: newPlace } });
      sent[NEW_PLACE] = { is: "saved", place: made.id };
      await session?.mark(sent);
      setPlaces((old) => [...old, { id: made.id, name: made.name, public: false }]);
      setTo(made.id);
      setNewPlace("");
      return made.id;
    } catch (problem) {
      if (!(problem instanceof Refusal) || problem.code !== "unclear") {
        await session?.mark(sent);
        throw problem;
      }
      setLostPlace({ name: newPlace, known });
      setTo("");
      const all = await apiAll<CollectionSummary>("/collections").catch(() => null);
      if (all) setPlaces(all.map((c) => ({ id: c.id, name: c.name, public: c.visibility === "public", items: c.itemCount })));
      return null;
    }
  }

  async function save() {
    // What the person sees now is what goes out. Nothing can change until it is done
    const [batch, publicReviewed] = [waiting, seen];
    setState("Keeping your files in this browser…");
    // First of all it is kept. The save goes on when the browser cannot: then the page asks before it goes
    await draft.keep(now ?? { entries: entries.map(keptOf), to, newPlace, lostPlace });
    const sent: Sent = {};
    const collectionId = to === NEW_PLACE ? await makePlace(sent) : to;
    if (collectionId === null) return;
    let last: ItemDetail | undefined;
    let failed = 0;
    for (const [i, entry] of batch.entries()) {
      setState(`Saving ${i + 1} of ${batch.length}. Nothing can be changed until it is done.`);
      const { kind, files, repositoryPath } = entry;
      const meta = {
        collectionId, kind, description: entry.description.trim() || null, publicReviewed,
        ...(kind === "skill" ? {} : { name: entry.name.trim() }), ...(kind !== "skill" && repositoryPath ? { repositoryPath } : {}),
      };
      sent[entry.key] = { is: "sent", place: collectionId };
      await session?.mark(sent);
      try {
        last = await patiently(() => api<ItemDetail>("POST", "/items", { meta, files }));
        sent[entry.key] = { is: "saved", place: collectionId };
        await session?.mark(sent);
        change(entry.key, { saved: last });
      } catch (problem) {
        failed++;
        const code = problem instanceof Refusal ? problem.code : "";
        if (code === "unclear") {
          change(entry.key, { unclear: collectionId });
          break;
        }
        // The server has said no, so it is not there
        delete sent[entry.key];
        await session?.mark(sent);
        if (code === "review_required") {
          // Somebody published the collection meanwhile
          setPlaces((old) => old.map((p) => (p.id === collectionId ? { ...p, public: true } : p)));
          setError("This collection has become public in the meantime. Look at the files once more below, or choose another collection.");
          break;
        }
        // The others would fail in the same way, and it says nothing about this one
        if (["stopped", "offline", "sign_in_required", "invalid_credential", "other_account"].includes(code)) {
          setError(textOf(problem));
          break;
        }
        change(entry.key, { error: textOf(problem) });
      }
    }
    // One item: its page starts with how to install it
    if (last && !failed && !saved.length && batch.length === 1) {
      const { collectionId: where, id, version } = last;
      await draft.leave(() => location.assign(`/c/${where}/${id}?saved=${version}`), true);
    }
  }
  /** Opens the draft of another tab here. The one of this tab stays too. */
  const goOn = (other: OtherDraft) => alone(async () => {
    setState("Opening the draft…");
    await draft.goes(() => { session!.use(other.id); location.reload(); });
  });
  return (
    <div className="new">
      {!waiting.length && !saved.length && <DropZone title={title} onFiles={take} />}
      {error && <Notice tone="error">{error}</Notice>}
      <Waiting wait={wait} />
      {session && <MoreDrafts session={session} others={others} setOthers={setOthers} what="of new items" now={today} busy={busy} open={goOn} />}
      {back && <Notice title={back.title}><p>{back.text}</p></Notice>}
      {over && <Notice title="The files are not here any more"><p>They wait for the sign-in that was started for them, for {NEW_MINUTES} minutes, and are there once. Add them again.</p></Notice>}
      {!home && !entries.length && (
        <section className="panel">
          <h2>Or start from an example</h2>
          <div className="stack">
            {KINDS.map((kind) => (
              <div key={kind} className="row">
                <div className="grow"><strong>{KIND[kind].name}</strong><p className="hint">{KIND[kind].what}</p></div>
                <button type="button" onClick={() => { const files = starter(kind); setError(null); setOver(false); add([{ kind, files, typed: {}, open: true }]); }}>Start with {kind === "instructions" || kind === "agent" ? "an" : "a"} {kind === "mcp" ? "config" : kind === "instructions" ? "instructions file" : kind}</button>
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
              <p>The page of the collection says how to install all of it.</p>
              <div className="actions">
                <a className="button primary" href={`/c/${saved[0].saved!.collectionId}`}>Open the collection</a>
                <button type="button" onClick={() => { setEntries([]); setLeft({ junk: [], rest: [] }); setLostPlace(null); }}>Add more</button>
              </div>
            </>
          )}
        </section>
      )}

      {waiting.length > 0 && (
        <>
          <form ref={form} id={`${ids}save`} onSubmit={(event) => { event.preventDefault(); if (signedIn) trySave(); else void alone(toSignIn); }}>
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
                {lostPlace && !busy && <LostPlace name={lostPlace.name} fresh={places.filter((p) => !lostPlace.known.includes(p.id))} chosen={to !== ""} />}
                <div className="row">
                  <div className="grow">
                    <label htmlFor={`${ids}to`}>Save in</label>
                    <select id={`${ids}to`} value={to} disabled={busy} required onChange={(e) => { setTo(e.target.value); setAgreed(null); }}>
                      {to === "" && <option value="">Choose a collection</option>}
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
                {hiddenHere.length > 0 && <NotAllShown paths={hiddenHere} />}
                {toPublic && (
                  <Notice title="This collection is public">
                    <p>Everyone will be able to read these files, names and descriptions. Look at each one above, first of all for passwords and private names. After a change you are asked again.</p>
                    <label className="check"><input type="checkbox" checked={seen} disabled={busy || settled !== entries} onChange={(e) => setAgreed(e.target.checked ? { entries, to } : null)} /> I looked at the files, and everyone may read them</label>
                  </Notice>
                )}
              </div>
            ) : (
              <p className="muted">Sign in to save. The files wait in this browser for {NEW_MINUTES} minutes until you are back.</p>
            )}
          </form>
          {/* The answer is about what was asked. The rest is checked again, as with the button below */}
          {question && <SecretsAsk found={question} disabled={!canSave} save={() => { secrets.clear(); form.current!.requestSubmit(); }} />}
          {/* Outside of the form, because one of these asks with a form of its own */}
          <div className="actions">
            <button type="submit" id={`${ids}go`} form={`${ids}save`} className="primary" disabled={!canSave}>
              {signedIn ? (waiting.length === 1 ? "Save" : `Save ${waiting.length} items`) : "Sign in and save"}
            </button>
            <Confirm title="Start over?" open="Start over" disabled={busy} action="Throw them away" act={async () => { await draft.discard(); setEntries(saved); setLeft({ junk: [], rest: [] }); setNewPlace(""); setLostPlace(null); setTo((old) => old || (place ?? first[0]?.id ?? "")); }}>
              <p>{count(waiting.length, "item")} below {waiting.length === 1 ? "is" : "are"} not saved, and what you wrote here goes away. Your own files on this computer stay as they are.</p>
            </Confirm>
            <span role="status" className="muted">{state ?? (blocked ? `${count(blocked, "item")} ${blocked === 1 ? "needs" : "need"} a change first.` : unclear ? "Say first what happened to the item above." : signedIn && to === "" ? "Choose first where to save." : DRAFT_TEXT[draft.state])}</span>
          </div>
        </>
      )}
      {/* With items above, their own line says how the draft stands */}
      {!waiting.length && <div role="status">{draft.state === "stays" && <p className="muted">{DRAFT_TEXT.stays}</p>}</div>}
      {out.length > 0 && !busy && (
        <p className="muted">Left out: {out.map((e) => <span key={e.key}><Name>{e.name || KIND[e.kind].name}</Name> <button type="button" className="link" onClick={() => change(e.key, { out: false, there: false })}>Bring back<span className="sr"> {visible(e.name)}</span></button> </span>)}</p>
      )}
    </div>
  );
}

/** After a collection whose answer got lost. The person says where to go on, because another one can have the same name. */
function LostPlace({ name, fresh, chosen }: { name: string; fresh: Place[]; chosen: boolean }) {
  return (
    <Notice tone="error" title="It is not clear whether the collection was made">
      <p>The answer of the server got lost. No file was sent. {fresh.length ? "These collections are new since you opened this page:" : `No new collection was found. It can be that “${visible(name)}” was not made.`}</p>
      {fresh.length > 0 && <ul>{fresh.map((p) => <li key={p.id}><Outside href={`/c/${p.id}`}><Name>{p.name}</Name></Outside>{p.items !== undefined && `, ${count(p.items, "item")}`}{p.public && ", public"}</li>)}</ul>}
      {!chosen && <p>Choose below where to save{fresh.length > 0 && ". Look into it first when you are not sure that it is yours from here"}.</p>}
    </Notice>
  );
}

type CardProps = { entry: Entry; /** The entry that the findings are about. It follows a moment after. */ checked: Entry; asPublic: boolean; disabled: boolean; change: (key: number, more: Partial<Entry>) => void };

const Card = memo(function Card({ entry, checked, asPublic, disabled, change }: CardProps) {
  const id = useId();
  const { kind, files } = entry;
  const problems = problemsIn(entry);
  const onChange = (more: Partial<Entry>) => change(entry.key, more);
  const only = files.length === 1 ? files[0] : undefined;
  // The field stays, whatever is typed or pasted into it: only there it can be mended
  const text = only && entry.open ? (asText(only.data) ?? new TextDecoder().decode(only.data)) : null;
  const size = files.reduce((sum, f) => sum + f.data.length, 0);
  const write = (value: string) => onChange({ files: [{ ...only!, data: new TextEncoder().encode(value) }] });
  const type = (more: Typed) => onChange({ typed: { ...entry.typed, ...more } });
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
            <button type="button" className="small" onClick={() => onChange({ unclear: undefined, out: true, there: true })}>It is there, so leave it out here</button>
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
      {asPublic && <SecretTexts texts={sendingOf(entry).texts} />}
      <div className="stack">
        {only && (
          <div className="row">
            <div>
              <label htmlFor={`${id}kind`}>Kind</label>
              <select id={`${id}kind`} value={kind} onChange={(e) => onChange({ kind: e.target.value as Kind })}>
                {KINDS.map((k) => <option key={k} value={k}>{KIND[k].name}</option>)}
              </select>
            </div>
            {kind !== "skill" && (
              <>
                <div className="grow">
                  <label htmlFor={`${id}file`}>File name</label>
                  <input id={`${id}file`} className="mono" value={only.path} onChange={(e) => onChange({ files: [{ ...only, path: e.target.value }] })} spellCheck={false} />
                </div>
                <div className="grow">
                  <label htmlFor={`${id}name`}>Name in the library</label>
                  <input id={`${id}name`} value={entry.name} maxLength={LIMITS.nameCharacters} onChange={(e) => type({ name: e.target.value })} />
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
            <input id={`${id}about`} value={entry.description} maxLength={LIMITS.descriptionCharacters} onChange={(e) => type({ description: e.target.value })} />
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
                    {() => { const shown = asText(f.data); return shown === null ? <p className="muted">Not text.</p> : <Lines text={shown} label={visible(f.path)} rest="Open your own file to see the rest." />; }}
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
