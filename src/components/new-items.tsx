"use client";

import { memo, useCallback, useDeferredValue, useEffect, useId, useMemo, useRef, useState } from "react";
import { asText, formOf } from "../../packages/core/src/kinds";
import { LIMITS } from "../../packages/core/src/limits";
import type { FileContent } from "../../packages/core/src/paths";
import { api, apiAll, Refusal, textOf } from "@/lib/api";
import { hasPlace, suchAs } from "@/lib/commands";
import { keepForSignIn, NEW, NEW_MINUTES, Session, takeBack, WAITING, type OtherDraft, type Sent, type Waiting as WaitingItems } from "@/lib/drafts";
import type { Drop } from "@/lib/drop";
import { blockOf, isTextToMend, NOTHING_LEFT, once, problemsOf, sortFiles, textsOf, type Found, type Left } from "@/lib/files";
import { ago, count } from "@/lib/format";
import { visible } from "@/lib/hidden";
import { KIND, KINDS, starter, type Kind } from "@/lib/kinds";
import { fits } from "@/lib/room";
import type { Sending } from "@/lib/secrets";
import { useSecrets } from "@/lib/use-secrets";
import type { CollectionDetail, CollectionSummary, ItemDetail, ItemSummary } from "@/lib/types";
import { DRAFT_TEXT, useDraft } from "@/lib/use-draft";
import { reviewOf } from "../../packages/core/src/findings";
import { NotAllShown } from "./changes";
import { SameName } from "./collection-forms";
import { Confirm, Waiting, useFocusAfter, useFocusBack, usePatience, useStarted } from "./controls";
import { DropZone, LeftOut } from "./drop-zone";
import { Limit } from "./limit";
import { Fold, Lines } from "./lines";
import { MoreDrafts } from "./more-drafts";
import { labelOf, placeOf, type MoveTarget } from "./move";
import { Findings, Looked, NoSecret, SecretTexts } from "./review";
import { SecretsAsk } from "./secrets";
import { OthersMayUse } from "./terms";
import { KindMark, Name, Notice, Outside, Problems, Shown, Size } from "./text";

/** What a person typed for a name or a description. The other ones follow the files. */
type Typed = { name?: string; description?: string };
/** One item on the way to the library, as a draft keeps it. */
type Kept = {
  key: number; kind: Kind; files: FileContent[]; repositoryPath?: string; typed: Typed;
  /** The folder that a skill came from, to know it by when it has no name. */
  from?: string;
  /** Its text can be written here: it began here, or it has to be mended before a save. It stays so. */
  open?: boolean;
  /** What a skill was called in the library, when it comes from an editor and that was not what its SKILL.md says. */
  given?: Typed;
  /** What the person wrote about the change, when the item comes from an editor. */
  note?: string;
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
/** `to` is empty when the person has to choose again, and null when nobody has chosen yet. */
export type NewDraft = { entries: Kept[]; to: string | null; newPlace: string; lostPlace: Lost | null; left?: Left };
type Props = {
  /** Whose page this is. Nobody can save without an account. */
  accountId: string | null;
  places: MoveTarget[];
  place?: string;
  /** An item that a page has made ready, such as a command that becomes a skill. */
  ready?: Found;
  /** On the first page the drop zone stands alone. */
  home?: boolean;
  title: string;
};
/** The page can hold the files of an earlier drop when a new one comes. */
const both = (one = NOTHING_LEFT, other: Left): Left => ({ junk: [...new Set([...one.junk, ...other.junk])], rest: [...new Set([...one.rest, ...other.rest])], zipped: [...new Set([...(one.zipped ?? []), ...(other.zipped ?? [])])] });
/** What nobody types on purpose goes only when the person leaves the field: a space can come before the next word. */
const tidy = (path: string) => path.trim().normalize("NFC");
const NEW_PLACE = "+";
const NO_FILES: FileContent[] = [];
/** Once per list of files, not once per key. */
const findingsOf = once((kind, files) => reviewOf(kind, files, {}).findings);
const problemsIn = (e: Entry) => [...problemsOf(e.kind, e.files), ...(e.kind !== "skill" && !e.name.trim() ? [{ text: "The name is missing." }] : [])];

/** A name or a description follows the files until the person types another one. A skill has those of its SKILL.md, or the ones that it was given before. */
function filled(kept: Kept): Entry {
  const texts = textsOf(kept.kind, kept.files);
  return { ...kept, ...texts, ...(kept.kind === "skill" ? kept.given : kept.typed) };
}
const keptOf = ({ key, kind, files, repositoryPath, from, typed, given, open, note, unclear, out, there }: Entry): Kept => ({ key, kind, files, repositoryPath, from, typed, given, open, note, unclear, out, there });
/** The id of the place where the reason stands why this item was not saved. */
const whyOf = (e: Entry) => `why${e.key}`;
/** The server takes the name of a skill from its SKILL.md. */
const isNamedByFile = (e: Kept) => e.kind === "skill" && e.given?.name === undefined;
/** What is sent for one item. */
const sendingOf = (e: Entry): Sending => ({ kind: e.kind, files: e.files, texts: { "A name": isNamedByFile(e) ? "" : e.name, "A description": e.description, ...(e.note === undefined ? {} : { "A note": e.note }) } });

/** From a drop to saved items: sorted, named, checked, and only then sent. */
export function NewItems({ accountId, places: first, place, ready, home, title }: Props) {
  const next = useRef(1);
  const signedIn = accountId !== null;
  const [places, setPlaces] = useState(first);
  // What a page made ready is no work of a person, so it is no draft until something changes
  const [untouched] = useState<Entry[]>(() => (ready ? [filled({ key: 0, kind: ready.kind, files: ready.files, typed: {}, open: true })] : []));
  const [entries, setEntries] = useState(untouched);
  /** What the collection `in` holds already. No `items` when the server did not say. */
  const [held, setHeld] = useState<{ in: string; items: ItemSummary[] | null } | null>(null);
  const [left, setLeft] = useState(NOTHING_LEFT);
  const [to, setTo] = useState(place ?? first[0]?.id ?? "");
  const [newPlace, setNewPlace] = useState("");
  const [lostPlace, setLostPlace] = useState<Lost | null>(null);
  /** What the person agreed to show to everyone: this list of entries, in this collection. Any change makes another list. */
  const [agreed, setAgreed] = useState<{ entries: Entry[]; to: string } | null>(null);
  const [state, setState] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const [back, setBack] = useState<{ title: string; text: string } | "signed in" | null>(null);
  const [others, setOthers] = useState<OtherDraft[]>([]);
  const [today, setToday] = useState(0);
  const { wait, patiently } = usePatience();
  const started = useStarted();
  const running = useRef(false);
  const ids = useId();
  const form = useRef<HTMLFormElement>(null);
  const busy = state !== null;
  // The button that starts an example goes away with the others
  const [heading, focusHeading] = useFocusAfter<HTMLHeadingElement>();
  const remember = useFocusBack(busy, () => document.getElementById(`${ids}go`));
  /** What a save came to. It stands at its button, because the start of a long page is out of view there. */
  const told = useRef<HTMLDivElement>(null);
  const failed = busy ? [] : entries.filter((e) => e.error && !e.saved && !e.out);
  const tells = wait !== null || error !== null || failed.length > 0;
  useEffect(() => { if (tells) told.current?.scrollIntoView?.({ block: "nearest" }); }, [tells]);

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
    return { entries: open.map(keptOf), to, newPlace, lostPlace, left };
  }, [entries, untouched, to, newPlace, lostPlace, left]);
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
        const waited = await takeBack();
        if (waited) {
          const all = waited.items.map((item) => filled({ ...item, key: next.current++, typed: item.typed ?? {} }));
          setEntries((old) => (old === untouched ? all : [...all, ...old]));
          setLeft((old) => both(waited.left, old));
        }
        return setOver(came);
      }
      const mine = new Session<NewDraft>(accountId, NEW, NEW + address.search);
      const taken = await mine.adopt((items, unused) => ({ entries: items.map((item, key) => ({ ...item, key: key + 1, typed: item.typed ?? {} })), to: null, newPlace: "", lostPlace: null, left: unused }));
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
        const target = lost ? "" : wanted === null ? (place ?? first[0]?.id ?? "") : known ? wanted : "";
        // Somebody can have been faster than the browser
        setEntries((old) => (old === untouched ? all : [...all, ...old]));
        setLeft((old) => both(found.draft.left, old));
        setTo(target);
        setNewPlace(found.draft.newPlace);
        setLostPlace(lost);
        const gone = found.draft.entries.length - all.length;
        if (taken) setBack("signed in");
        else setBack({ title: "Your draft is back", text: `You last changed it ${ago(new Date(found.draft.savedAt), Date.now())}.${gone ? ` ${count(gone, "item")} of it ${gone === 1 ? "was" : "were"} already saved.` : ""}` });
      }
      setSession(mine);
      setRead(true);
    })();
  }, [accountId, first, place, untouched]);

  const take = ({ files, skipped, chosen, zipped }: Drop) => {
    const { items, junk, rest } = sortFiles(files, chosen);
    setError(null);
    setOver(false);
    const inZip = new Set(zipped.map((path) => path.normalize("NFC")));
    setLeft({ junk: [...skipped, ...junk], rest, zipped: rest.filter((path) => inZip.has(path)) });
    if (items.length) add(items.map(({ kind, files: some, repositoryPath, from }) => ({ kind, files: some, repositoryPath, from, typed: {}, open: isTextToMend(kind, some) })));
    else setError(files.length ? "No item was found. A skill is a folder with a SKILL.md file in it. A single file, such as AGENTS.md, can be chosen alone." : "There was no file in it.");
  };

  const saves = waiting.length === 1 ? "Save" : `Save ${waiting.length} items`;
  const blocked = waiting.filter((e) => problemsIn(e).length > 0).length;
  const unclear = waiting.filter((e) => e.unclear).length;
  // An item whose answer got lost can be on the server, so it is never called unsaved
  const unsaved = waiting.length - unclear;
  const standing = [
    unsaved > 0 && `${count(unsaved, "item")} below ${unsaved === 1 ? "is" : "are"} not saved yet.`,
    unclear > 0 && `${count(unclear, "item")} below may already be saved.`,
  ].filter(Boolean).join(" ");
  const target = places.find((p) => p.id === to);
  // After a save that failed in part, the rest can go to another collection
  const savedIn = new Set(saved.map((e) => e.saved!.collectionId)).size === 1 ? places.find((p) => p.id === saved[0].saved!.collectionId)?.name : undefined;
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

  // The list comes before the save, so nobody makes a second item without knowing it
  const looks = signedIn && read && waiting.length > 0 && target !== undefined;
  useEffect(() => {
    if (!looks) return;
    let over = false;
    void apiAll<ItemSummary>("/items", { collection: to }).catch(() => null).then((items) => { if (!over) setHeld({ in: to, items }); });
    // An old answer says nothing about what was saved since
    return () => { over = true; setHeld(null); };
  }, [looks, to]);
  const here = held?.in === to ? held : null;
  const checking = looks && !here;
  // The newest one stands first in the list, so it is written last. What was saved on this page is newer than the list
  const twins = useMemo(() => new Map([...[...(here?.items ?? [])].reverse(), ...entries.flatMap((e) => (e.saved?.collectionId === to ? [e.saved] : []))].map((item) => [`${item.kind} ${item.name}`, item])), [here, entries, to]);

  const secrets = useSecrets();
  const sending: Sending[] = [...waiting.map(sendingOf), ...(to === NEW_PLACE ? [{ kind: "instructions" as const, files: NO_FILES, texts: { "The name of the collection": newPlace } }] : [])];
  const question = busy ? null : secrets.question(sending);
  /** Asks first about what looks like a password. In a public collection the person has just looked at the same list. */
  const trySave = () => { if (seen || secrets.pass(sending)) void alone(save); };
  const canSave = !busy && started && read && !checking && !blocked && !unclear && (!signedIn || (to !== "" && (!toPublic || seen)));

  async function toSignIn() {
    setState("Keeping your files in this browser…");
    const items: WaitingItems = waiting.map(({ kind, name, description, files, repositoryPath, from, open, typed }) => ({ kind, name, description, files, repositoryPath, from, open, typed }));
    if (!(await keepForSignIn(items, left))) return setError("This browser keeps no data for the page, so the files would be lost. Sign in first, then add them again.");
    await draft.goes(() => location.assign(`/signin?to=${encodeURIComponent(WAITING)}`));
  }

  /** Makes the collection that was asked for. Null when nobody knows whether it was made. A name is no proof, so then the person says where to go on. */
  async function makePlace(sent: Sent): Promise<string | null> {
    setState("Creating the collection…");
    const known = places.map((p) => p.id);
    await session?.mark({ ...sent, [NEW_PLACE]: { is: "sent", place: known.join(" ") } });
    try {
      const made = await api<CollectionDetail>("POST", "/collections", { json: { name: newPlace } });
      sent[NEW_PLACE] = { is: "saved", place: made.id };
      await session?.mark(sent);
      setPlaces((old) => [...old, placeOf(made)]);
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
      if (all) setPlaces(all.map((c) => ({ ...placeOf(c), shared: places.some((p) => p.id === c.id && p.shared) })));
      return null;
    }
  }

  async function save() {
    // What the person sees now is what goes out. Nothing can change until it is done
    const [batch, publicReviewed] = [waiting, seen];
    // The reasons of the last try
    if (batch.some((e) => e.error)) setEntries((old) => old.map((e) => (e.error ? { ...e, error: undefined } : e)));
    setState("Keeping your files in this browser…");
    // First of all it is kept. The save goes on when the browser cannot: then the page asks before it goes
    await draft.keep(now ?? { entries: entries.map(keptOf), to, newPlace, lostPlace, left });
    const sent: Sent = {};
    const collectionId = to === NEW_PLACE ? await makePlace(sent) : to;
    if (collectionId === null) return;
    let last: ItemDetail | undefined;
    let failed = 0;
    for (const [i, entry] of batch.entries()) {
      setState(`Saving ${i + 1} of ${batch.length}. Nothing can be changed until it is done.`);
      const { kind, files, repositoryPath } = entry;
      const meta = {
        collectionId, kind, description: entry.description.trim() || null, publicReviewed, ...(entry.note?.trim() ? { note: entry.note.trim() } : {}),
        ...(isNamedByFile(entry) ? {} : { name: entry.name.trim() }), ...(kind !== "skill" && repositoryPath ? { repositoryPath } : {}),
      };
      sent[entry.key] = { is: "sent", place: collectionId };
      await session?.mark(sent);
      try {
        last = await patiently(() => api<ItemDetail>("POST", "/items", { meta, files }));
        sent[entry.key] = { is: "saved", place: collectionId };
        await session?.mark(sent);
        change(entry.key, { saved: last });
        setPlaces((old) => old.map((p) => (p.id === collectionId && p.items !== undefined ? { ...p, items: p.items + 1 } : p)));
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
          setError("This collection has become public. Look at the files once more above, or choose another collection.");
          break;
        }
        if (code === "not_found") {
          // Only the collection can be missing, and the others would miss it too
          setPlaces((old) => old.filter((p) => p.id !== collectionId));
          setTo("");
          setError("This collection no longer exists, or you do not have access to it. Choose another one above. What is not saved yet is still here.");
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
    // One item: its page starts with how to install it. This page stays when a file of the drop still has to be added
    if (last && !failed && !saved.length && batch.length === 1 && !left.rest.length) {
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
    <div>
      {!waiting.length && !saved.length && <p className="muted">Files are read in your browser first. Nothing is sent before you save.</p>}
      {place && target && !waiting.length && !saved.length && <p>What you add is saved in <strong><Name>{target.name}</Name></strong>.</p>}
      {!waiting.length && !saved.length && <DropZone title={title} onFiles={take} />}
      {!waiting.length && error && <Notice tone="error">{error}</Notice>}
      {!waiting.length && !saved.length && <LeftOut left={left} open />}
      {session && <MoreDrafts session={session} others={others} setOthers={setOthers} what="of new items" now={today} busy={busy} open={goOn} />}
      {back === "signed in" ? waiting.length > 0 && (
        <Notice title="You are signed in, but nothing is saved yet">
          <p><button type="button" className="link" onClick={() => { const at = document.getElementById(`${ids}to`); at?.scrollIntoView({ block: "center" }); at?.focus(); }}>Choose where to save</button></p>
        </Notice>
      ) : back && <Notice title={back.title}><p>{back.text}</p></Notice>}
      {over && <Notice title="The files are no longer here"><p>This browser keeps them for one sign-in, for {NEW_MINUTES} minutes. Add them again.</p></Notice>}
      {!home && !entries.length && (
        <section className="panel">
          <h2>Or write or paste a text</h2>
          <div className="stack">
            {KINDS.map((kind) => (
              <div key={kind} className="row">
                <div className="grow"><strong>{KIND[kind].name}</strong><p className="hint">{KIND[kind].what}</p></div>
                <button type="button" onClick={() => { const files = starter(kind); setError(null); setOver(false); setLeft(NOTHING_LEFT); add([{ kind, files, typed: {}, open: true }]); focusHeading(); }}>Start with {kind === "instructions" || kind === "agent" ? "an" : "a"} {kind === "mcp" ? "config" : kind === "instructions" ? "instructions file" : kind}</button>
              </div>
            ))}
          </div>
        </section>
      )}

      {saved.length > 0 && (
        <section aria-label="Saved">
          <Notice tone="good" title={`${count(saved.length, "item")} saved${savedIn ? ` in ${visible(savedIn)}` : ""}`}>{waiting.length > 0 && !busy && <p>{standing}</p>}</Notice>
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
              <LeftOut left={left} />
              <p>The page of the collection shows how to install everything in it.</p>
              <div className="actions">
                <a className="button primary" href={`/c/${saved[0].saved!.collectionId}`}>Open the collection</a>
                <button type="button" onClick={() => { setEntries([]); setLeft(NOTHING_LEFT); setLostPlace(null); }}>Add more</button>
              </div>
            </>
          )}
        </section>
      )}

      {waiting.length > 0 && (
        <>
          <form ref={form} id={`${ids}save`} onSubmit={(event) => { event.preventDefault(); if (signedIn) trySave(); else void alone(toSignIn); }}>
            <LeftOut left={left} saveFirst />
            <h2 ref={heading} tabIndex={-1}>{waiting.length === 1 ? "One item to save" : `${waiting.length} items to save`}</h2>
            {waiting.map((entry) => <Card key={entry.key} entry={entry} checked={checked.get(entry.key) ?? entry} asPublic={toPublic} disabled={busy} change={change} twin={twins.get(`${entry.kind} ${entry.name.trim()}`)} place={target?.name} alone={waiting.length === 1} />)}
            {signedIn ? (
              <div className="stack">
                {lostPlace && !busy && <LostPlace name={lostPlace.name} fresh={places.filter((p) => !lostPlace.known.includes(p.id))} chosen={to !== ""} />}
                <div className="row">
                  <div className="grow">
                    <label htmlFor={`${ids}to`}>Save in</label>
                    {to !== "" && !toPublic && !target?.shared && <span className="hint"> a private collection, which only you can read</span>}
                    <select id={`${ids}to`} value={to} disabled={busy} required onChange={(e) => { setTo(e.target.value); setAgreed(null); setError(null); }}>
                      {to === "" && <option value="">Choose a collection</option>}
                      {places.map((p) => <option key={p.id} value={p.id}>{labelOf(p, places)}</option>)}
                      <option value={NEW_PLACE}>A new collection…</option>
                    </select>
                  </div>
                  {to === NEW_PLACE && (
                    <div className="grow">
                      <label htmlFor={`${ids}name`}>Name of the collection</label>
                      <input id={`${ids}name`} value={newPlace} disabled={busy} onChange={(e) => setNewPlace(e.target.value)} required />
                      <Limit of={newPlace} max={LIMITS.nameCharacters} />
                      <SameName name={newPlace} names={places.map((p) => p.name)} />
                    </div>
                  )}
                </div>
                {target?.shared && !toPublic && <p>Everyone who has the read link of this collection can read what you save here.</p>}
                {here && !here.items && <p className="muted">The page could not check whether this collection already has items with these names.</p>}
                {hiddenHere.length > 0 && <NotAllShown paths={hiddenHere} />}
                {toPublic && (
                  <Notice title="This collection is public">
                    <p>Everyone will be able to read these files, names and descriptions. Look at each one above, first of all for passwords and private names. After a change you are asked again.</p>
                    <OthersMayUse />
                    <Looked checked={seen} disabled={busy || settled !== entries} set={(on) => setAgreed(on ? { entries, to } : null)} />
                  </Notice>
                )}
              </div>
            ) : (
              <p className="muted">The files wait in this browser for {NEW_MINUTES} minutes. After the sign-in you choose where to save them.</p>
            )}
          </form>
          {/* The answer is about what was asked. The rest is checked again, as with the button below */}
          {question && <SecretsAsk found={question} disabled={!canSave} save={() => { secrets.clear(); form.current!.requestSubmit(); }} />}
          <div ref={told}>
            <Waiting wait={wait} />
            {error && <Notice tone="error">{error}</Notice>}
            {failed.length > 0 && (waiting.length === 1 ? <Notice tone="error">{failed[0].error}</Notice> : <Failed entries={failed} />)}
          </div>
          {/* Outside of the form, because one of these asks with a form of its own */}
          <div className="actions">
            <button type="submit" id={`${ids}go`} form={`${ids}save`} className="primary" disabled={!canSave}>
              {signedIn ? saves : "Sign in to save"}
            </button>
            <Confirm title="Start over?" open="Start over" disabled={busy} action="Discard them" act={async () => { await draft.discard(); setEntries(saved); setLeft(NOTHING_LEFT); setNewPlace(""); setLostPlace(null); setError(null); setTo((old) => old || ([place, ...first.map((p) => p.id)].find((id) => places.some((p) => p.id === id)) ?? "")); }}>
              <p>{standing} This deletes what you wrote here. Your own files on this computer stay as they are.</p>
            </Confirm>
            <span role="status" className="muted">{state ?? (blocked ? `${count(blocked, "item")} ${blocked === 1 ? "needs" : "need"} a change first.` : unclear ? "First say what happened to the item above." : signedIn && to === "" ? "Choose where to save first." : checking ? "Checking what the collection already has…" : DRAFT_TEXT[draft.state])}</span>
          </div>
        </>
      )}
      {/* With items above, their own line says how the draft stands */}
      {!waiting.length && <div role="status">{draft.state === "stays" && <p className="muted">{DRAFT_TEXT.stays}</p>}</div>}
      {out.length > 0 && !busy && (
        <p className="muted">Left out: {out.map((e) => <span key={e.key}><Name>{e.name || e.from || KIND[e.kind].name}</Name> <button type="button" className="link" onClick={() => change(e.key, { out: false, there: false })}>Bring back<span className="sr"> {visible(e.name || e.from || "")}</span></button> </span>)}</p>
      )}
    </div>
  );
}

/** Where each item is that the server refused. The reason stands with it. */
function Failed({ entries }: { entries: Entry[] }) {
  return (
    <Notice tone="error" title={`${count(entries.length, "item")} ${entries.length === 1 ? "was" : "were"} not saved`}>
      <p>The reason stands with {entries.length === 1 ? "it" : "each of them"}:</p>
      <ul>
        {entries.slice(0, 5).map((e) => (
          <li key={e.key}><button type="button" className="link" onClick={() => { const at = document.getElementById(whyOf(e)); at?.scrollIntoView({ block: "center" }); at?.focus(); }}><Name>{e.name || e.from || KIND[e.kind].name}</Name></button></li>
        ))}
      </ul>
      {entries.length > 5 && <p>And {entries.length - 5} more above.</p>}
    </Notice>
  );
}

/** After a collection whose answer got lost. The person says where to go on, because another one can have the same name. */
function LostPlace({ name, fresh, chosen }: { name: string; fresh: MoveTarget[]; chosen: boolean }) {
  return (
    <Notice tone="error" title="It is not clear whether the collection was created">
      <p>The server&apos;s answer got lost. No file was sent. {fresh.length ? "These collections are new since you opened this page:" : `No new collection was found, so “${visible(name)}” may not have been created.`}</p>
      {fresh.length > 0 && <ul>{fresh.map((p) => <li key={p.id}><Outside href={`/c/${p.id}`}><Name>{p.name}</Name></Outside>{p.items !== undefined && `, ${count(p.items, "item")}`}{p.public && ", public"}</li>)}</ul>}
      {!chosen && <p>Choose below where to save{fresh.length > 0 && ". Open a collection first if you are not sure that it was created here"}.</p>}
    </Notice>
  );
}

type CardProps = { entry: Entry; /** The entry that the findings are about. It follows a moment after. */ checked: Entry; asPublic: boolean; disabled: boolean; change: (key: number, more: Partial<Entry>) => void; /** An item of the same kind and name in the chosen collection, which is called `place`. */ twin?: ItemSummary; place?: string; /** No other item waits. Then the reason of a failed save stands at the button. */ alone: boolean };

const Card = memo(function Card({ entry, checked, asPublic, disabled, change, twin, place = "", alone }: CardProps) {
  const id = useId();
  const { kind, files } = entry;
  const onChange = (more: Partial<Entry>) => change(entry.key, more);
  const only = files.length === 1 ? files[0] : undefined;
  /** The file whose text is open. The field stays, whatever is typed or pasted into it: only there it can be mended. */
  const main = entry.open ? (only ?? files.find((f) => f.path === "SKILL.md")) : undefined;
  const text = main ? (asText(main.data) ?? new TextDecoder().decode(main.data)) : null;
  // A name that is not SKILL.md can be mended too, also while it is typed
  const [first] = useState(only?.path);
  const problems = problemsIn(entry);
  const size = files.reduce((sum, f) => sum + f.data.length, 0);
  const placed = { kind, file: files[0]?.path ?? "", repositoryPath: entry.repositoryPath };
  const names = suchAs(placed);
  const write = (value: string) => onChange({ files: files.map((f) => (f === main ? { ...f, data: new TextEncoder().encode(value) } : f)) });
  const type = (more: Typed) => onChange({ typed: { ...entry.typed, ...more } });
  const called = visible(entry.name || entry.from || KIND[kind].name);
  return (
    <fieldset className="panel" disabled={disabled}>
      <legend className="sr">{called}</legend>
      <div className="head">
        <div>
          <h3>{entry.name ? <Name>{entry.name}</Name> : "No name yet"} <KindMark kind={kind} /></h3>
          <p className="muted small">{count(files.length, "file")}, <Size>{size}</Size>{entry.from && !entry.name && <>, from the folder <span className="mono"><Name>{entry.from}</Name></span></>}</p>
        </div>
        <button type="button" className="small" onClick={() => onChange({ out: true })}>Leave out<span className="sr"> {called}</span></button>
      </div>
      {entry.unclear && (
        <Notice tone="error" title="It is not clear whether this was saved.">
          <p>The server&apos;s answer got lost. <Outside href={`/c/${entry.unclear}`}>Look into the collection</Outside>, then say what you found.</p>
          <div className="actions">
            <button type="button" className="small" onClick={() => onChange({ unclear: undefined, out: true, there: true })}>It is there, so leave it out here</button>
            <button type="button" className="small" onClick={() => onChange({ unclear: undefined })}>It is not there, so save it again</button>
          </div>
        </Notice>
      )}
      {entry.error && !alone && <div id={whyOf(entry)} tabIndex={-1}><Notice tone="error">{entry.error}</Notice></div>}
      <Problems problems={problems} />
      {!problems.length && only?.data.every((byte) => byte <= 32) && <Notice title="This file has no text"><p>You can save it, but an agent finds nothing in it.</p></Notice>}
      {twin && (
        <Notice title={`${visible(place)} already has an item called ${visible(twin.name)}`}>
          <p>Saving makes a second one. For a new version, <Outside href={`/c/${twin.collectionId}/${twin.id}/edit`}>open its editor</Outside> and upload the files there.</p>
        </Notice>
      )}
      {asPublic && <SecretTexts texts={sendingOf(entry).texts} />}
      <div className="stack">
        {only && (
          <div>
            <div className="row">
              <div>
                <label htmlFor={`${id}kind`}>Kind</label>
                <select id={`${id}kind`} value={kind} onChange={(e) => { const to = e.target.value as Kind; /* As in isTextToMend, nobody could see a byte order mark in the field */ onChange({ kind: to, open: entry.open || (to === "skill" && asText(only.data) !== null && formOf(only.data) !== "mark") }); }}>
                  {KINDS.map((k) => <option key={k} value={k}>{KIND[k].name}</option>)}
                </select>
              </div>
              {(kind !== "skill" || first !== "SKILL.md" || only.path !== "SKILL.md") && (
                <div className="grow">
                  <label htmlFor={`${id}file`}>File name</label>
                  <input id={`${id}file`} className="mono" value={only.path} onChange={(e) => onChange({ files: [{ ...only, path: e.target.value }] })} onBlur={() => { const path = tidy(only.path); if (path !== only.path) onChange({ files: [{ ...only, path }] }); }} spellCheck={false} />
                </div>
              )}
              {kind !== "skill" && (
                <div className="grow">
                  <label htmlFor={`${id}name`}>Name in the library</label>
                  <input id={`${id}name`} value={entry.name} onChange={(e) => type({ name: e.target.value })} />
                  <Limit of={entry.name} max={LIMITS.nameCharacters} />
                </div>
              )}
            </div>
            {only.path && !hasPlace(placed) && <p className="hint">No agent looks for this file name.{names && ` Try another one${names}.`}</p>}
            {entry.typed.name !== undefined && kind !== "skill" && <p className="hint">The name in the library does not change the file name.</p>}
          </div>
        )}
        {kind === "skill" ? (
          entry.description && <p><Shown>{entry.description}</Shown></p>
        ) : (
          <div>
            <label htmlFor={`${id}about`}>Description <span className="hint">optional</span></label>
            <input id={`${id}about`} value={entry.description} onChange={(e) => type({ description: e.target.value })} />
            <Limit of={entry.description} max={LIMITS.descriptionCharacters} />
          </div>
        )}
        {entry.note !== undefined && (
          <div>
            <label htmlFor={`${id}note`}>What did you change? <span className="hint">optional</span></label>
            <input id={`${id}note`} value={entry.note} onChange={(e) => onChange({ note: e.target.value })} />
            <Limit of={entry.note} max={LIMITS.noteCharacters} />
          </div>
        )}
        {text !== null && (
          <div>
            <label htmlFor={`${id}text`}>Text of <span className="mono"><Name>{main!.path}</Name></span></label>
            {kind === "skill" && problems.length > 0 && ["none", "no end"].includes(blockOf(text)) && (
              <div className="hint">
                <p>It has to start like this:</p>
                <pre className="plain-text">{"---\nname: tidy-notes\ndescription: Tidies meeting notes.\n---"}</pre>
              </div>
            )}
            <textarea id={`${id}text`} className="code" rows={16} value={text} onChange={(e) => write(e.target.value)} spellCheck={false} />
            {asPublic && only && <><Findings publicly findings={findingsOf(checked.kind, checked.files)} /><NoSecret findings={findingsOf(checked.kind, checked.files)} /></>}
          </div>
        )}
        {(text === null || !only) && (
          <Fold key={String(asPublic)} open={asPublic} summary="Look at the files">
            {() => (
              <>
                <Findings publicly={asPublic} findings={findingsOf(checked.kind, checked.files)} />
                {asPublic && <NoSecret findings={findingsOf(checked.kind, checked.files)} />}
                {files.map((f) => (
                  <Fold key={f.path} summary={<span className="mono small"><Name>{f.path}</Name> <span className="muted"><Size>{f.data.length}</Size>{f.executable && ", executable"}</span></span>}>
                    {() => { const shown = asText(f.data); return shown === null ? <p className="muted">This is not a text file.</p> : <Lines text={shown} label={visible(f.path)} rest="Open your own file to see the rest." />; }}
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
