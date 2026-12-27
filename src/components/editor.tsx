"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { asText, readFrontmatter } from "../../packages/core/src/kinds";
import { LIMITS } from "../../packages/core/src/limits";
import { isJunk, pathRule, type FileContent } from "../../packages/core/src/paths";
import { api, filesOf, filesOfVersion, Refusal } from "@/lib/api";
import { NEW, Session, type EditDraft, type OtherDraft } from "@/lib/drafts";
import { readUpload } from "@/lib/drop";
import { byPath, editOf, isMarkdown, isTextToMend, join, mainFile, problemsOf, sameFile, sameSet, sorted, textsOf, type Clash, type Joined } from "@/lib/files";
import { ago, count } from "@/lib/format";
import { visible } from "@/lib/hidden";
import { pathText } from "@/lib/problems";
import type { Sending } from "@/lib/secrets";
import { useSecrets } from "@/lib/use-secrets";
import { treeOf } from "@/lib/tree";
import type { ItemDetail, Review } from "@/lib/types";
import { DRAFT_TEXT, useDraft } from "@/lib/use-draft";
import { Changes } from "./changes";
import { CodeEditor } from "./code-editor";
import { Confirm, Dialog, Waiting, useFocusBack, usePatience, useWork } from "./controls";
import { Tree } from "./file-view";
import { Limit } from "./limit";
import { Markdown } from "./markdown";
import { SecretTexts } from "./review";
import { Reviewed } from "./reviewed";
import { SecretsAsk } from "./secrets";
import { MoreDrafts } from "./more-drafts";
import type { NewDraft } from "./new-items";
import { Name, Notice, OldTexts, Problems, Shown, Size } from "./text";

type Base = { version: number; collectionId: string; files: FileContent[] };
type Props = { item: ItemDetail; accountId: string };

const encode = (text: string) => new TextEncoder().encode(text);

/** What the library shows, and has to change to follow the files. It follows the frontmatter as long as nobody gave the item other texts. */
function newTexts(kind: ItemDetail["kind"], shown: { name: string; description: string | null }, before: FileContent[], after: FileContent[]): { name?: string; description?: string | null } | null {
  const [was, is] = [textsOf(kind, before), textsOf(kind, after)];
  const main = mainFile(kind, after);
  const head = main?.path.endsWith(".md") ? asText(main.data) : null;
  // A frontmatter that cannot be read does not say that there is no description
  const readable = head !== null && !(/^---\r?\n/.test(head) && !readFrontmatter(head));
  const texts = {
    ...(is.name && is.name !== was.name && shown.name === was.name ? { name: is.name } : {}),
    ...((is.description || readable) && is.description !== was.description && (shown.description ?? "") === was.description ? { description: is.description || null } : {}),
  };
  return Object.keys(texts).length ? texts : null;
}

/** The files of one item as they are being changed. Nothing is saved before the button, and a draft stays in the browser. */
export function Editor({ item, accountId }: Props) {
  const [session] = useState(() => new Session<EditDraft>(accountId, item.id));
  const [base, setBase] = useState<Base | null>(null);
  const [files, setFiles] = useState<FileContent[]>([]);
  /** The files after the last change. A save can come before the page shows them. */
  const latest = useRef<FileContent[]>([]);
  const [open, setOpen] = useState("");
  const [view, setView] = useState<"edit" | "preview" | "changes">("edit");
  const [note, setNote] = useState("");
  const [clashes, setClashes] = useState<Clash[]>([]);
  /** What the person had before the choice that is open now, on its own base. Until they have chosen, this is the draft. */
  const [before, setBefore] = useState<{ baseVersion: number; files: FileContent[] } | null>(null);
  const [joined, setJoined] = useState<Joined | null>(null);
  const [news, setNews] = useState<{ title: string; text: React.ReactNode; oldTexts?: boolean } | null>(null);
  const [others, setOthers] = useState<OtherDraft[]>([]);
  const [today, setToday] = useState(0);
  /** The files that the person looks at before everyone can read them. Exactly these are sent. */
  const [review, setReview] = useState<{ files: FileContent[]; list: Review[] } | null>(null);
  /** While a save runs nothing can change, so nothing can be missing in it. The page stays like that when it goes on. */
  const [frozen, setFrozen] = useState(false);
  /** Somebody deleted the item. Every page about it is gone, so this one stays with what the person has. */
  const [gone, setGone] = useState(false);
  /** The name and the description that somebody gave the item in the library. The other ones follow the files. */
  const given = useRef<{ name?: string; description?: string }>({});
  const lock = useRef(false);
  const { busy, error, run } = useWork();
  const upload = useRef<HTMLInputElement>(null);
  const id = useId();
  const one = item.kind !== "skill";

  const put = useCallback((all: FileContent[]) => { latest.current = all; setFiles(all); }, []);
  /** Every change of a person goes through here. */
  const change = (how: (all: FileContent[]) => FileContent[]) => { if (!lock.current) put(how(latest.current)); };
  const showOneOf = useCallback((all: FileContent[]) => setOpen((path) => (all.some((f) => f.path === path) ? path : (mainFile(item.kind, all)?.path ?? ""))), [item.kind]);

  /** Puts an edit of an older version on top of the version that is current now. */
  const onTop = useCallback(async (from: { files: FileContent[] | null; version: number }, mine: FileContent[], why: string, next: { files: FileContent[]; version: number }) => {
    const both = join(item.kind, from.files, mine, next.files);
    const left = editOf(next.files, both.files);
    const nothing = !both.clashes.length && !left.changed.length && !left.deleted.length;
    const touched = !from.files || !sameSet(from.files, mine);
    // The answer to a save can have been lost. Then the version has the note as well, and nothing is left of it here
    const saved = nothing && touched && why.trim() !== "" && (await api<{ note: string | null }>("GET", `/items/${item.id}/versions/${next.version}`).catch(() => null))?.note === why.trim();
    // Then the library did not hear of a new name or description either
    const library = nothing && touched && from.files ? await api<ItemDetail>("GET", `/items/${item.id}`).catch(() => item) : null;
    const oldTexts = library !== null && newTexts(item.kind, library, from.files!, next.files) !== null;
    setNote(saved ? "" : why);
    setBefore(both.clashes.length ? { baseVersion: from.version, files: mine } : null);
    setBase((b) => ({ collectionId: b?.collectionId ?? item.collectionId, ...next }));
    put(both.files);
    showOneOf(both.files);
    setClashes(both.clashes);
    setJoined(nothing ? null : both);
    setView(both.clashes.length || nothing ? "edit" : "changes");
    const noteStays = !saved && why.trim() !== "" ? " Your note is still here, for your next change." : "";
    setNews(
      nothing && !touched ? { title: `Version ${next.version} was saved while you were editing`, text: `You had not changed any file yet.${noteStays}` }
      : nothing ? { title: `Version ${next.version} has the same files as yours`, text: `So there is nothing left to save.${noteStays}`, oldTexts }
      : both.clashes.length ? null
      : { title: `Version ${next.version} was saved while you were editing`, text: "It changed other files than you did, so both changes fit together. Look at them below, then save." }
    );
  }, [item, put, showOneOf]);

  const load = async () => {
    const [current, mine] = [await filesOf(item.id), (await session.read())?.draft];
    const own = textsOf(item.kind, current.files);
    given.current = { ...(item.name !== own.name ? { name: item.name } : {}), ...((item.description ?? "") !== own.description ? { description: item.description ?? "" } : {}) };
    setOthers(await session.others());
    setToday(Date.now());
    if (mine && mine.baseVersion !== current.version) {
      const old = await filesOfVersion(item.id, mine.baseVersion).catch((problem) => {
        // Somebody deleted that version. Any other problem says nothing about it
        if (problem instanceof Refusal && problem.code === "not_found") return null;
        throw problem;
      });
      return onTop({ files: old, version: mine.baseVersion }, mine.files, mine.note, current);
    }
    setBase({ collectionId: item.collectionId, ...current });
    put(mine?.files ?? current.files);
    showOneOf(mine?.files ?? current.files);
    if (!mine) return;
    setNote(mine.note);
    setNews({ title: "Your draft is back", text: `You last changed it ${ago(new Date(mine.savedAt), Date.now())}. It is not saved yet.` });
  };
  useEffect(() => {
    void run(load);
    // Once for this page
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const edit = useMemo(() => editOf(base?.files ?? [], files), [base, files]);
  const problems = problemsOf(item.kind, files);
  const old = useMemo(() => byPath(base?.files ?? []), [base]);
  const branches = useMemo(() => treeOf(files), [files]);
  const changed = edit.changed.length + edit.deleted.length;
  const dirty = changed > 0 || note.trim() !== "";
  // While a choice is open, what is kept is what the person had before it
  const now = useMemo<EditDraft | null>(() => {
    if (before) return { ...before, note };
    return base && dirty ? { baseVersion: base.version, files, note } : null;
  }, [base, before, dirty, files, note]);
  const draft = useDraft(session, now, { active: base !== null && !frozen, busy: frozen });

  const set = (path: string, more: Partial<FileContent>) => change((all) => all.map((f) => (f.path === path ? { ...f, ...more } : f)));
  const show = (path: string) => { setOpen(path); if (view === "changes") setView("edit"); };
  const file = files.find((f) => f.path === open);
  const text = file ? asText(file.data) : null;

  function add(more: FileContent[]) {
    const fresh = byPath(more);
    change((all) => sorted([...all.filter((f) => !fresh.has(f.path)), ...more]));
    if (more.length) show(more[0].path);
  }
  function remove(path: string) {
    const rest = latest.current.filter((f) => f.path !== path);
    change(() => rest);
    setOpen(mainFile(item.kind, rest)?.path ?? "");
  }
  const names = (paths: string[]) => paths.slice(0, 20).map(visible).join(", ") + (paths.length > 20 ? ` and ${paths.length - 20} more` : "");

  /** Takes the files as they are. A file that stands there already is replaced, and keeps its mark. */
  async function take(list: File[]) {
    const { files: loose, skipped } = await readUpload(list);
    const had = byPath(latest.current);
    // A browser gives only the name. When one folder alone has a file with it, that is the file
    const folders = (name: string) => (one || had.has(name) ? [] : [...had.keys()].filter((path) => path.endsWith(`/${name}`)));
    const more = loose.map((f) => { const at = folders(f.path); return at.length === 1 ? { ...f, path: at[0] } : f; });
    const unsure = loose.map((f) => ({ path: f.path, at: folders(f.path) })).filter(({ at }) => at.length > 1);
    if (one) {
      if (!more.length) return setNews({ title: "Nothing was replaced", text: `The system or git created ${names(skipped)}.` });
      set(open, { data: more[0].data });
      return setNews({ title: `${visible(open)} now has the content of ${visible(more[0].path)}`, text: "The name did not change. Nothing is saved yet." });
    }
    add(more.map((f) => ({ ...f, executable: had.get(f.path)?.executable ?? f.executable })));
    const [fresh, known] = [more.filter((f) => !had.has(f.path)), more.filter((f) => had.has(f.path))].map((some) => some.map((f) => f.path));
    setNews({
      title: count(more.length, "file") + " loaded",
      text: (
        <>
          {fresh.length > 0 && <p>Added {names(fresh)}.</p>}
          {known.length > 0 && <p>Replaced {names(known)}.</p>}
          {unsure.map(({ path, at }) => <p key={path}>{visible(path)} is at the top now, because more than one folder has a file with this name. These did not change: {names(at)}.</p>)}
          {skipped.length > 0 && <p>Left out, because the system or git creates such files: {names(skipped)}.</p>}
        </>
      ),
    });
  }

  /** Nothing changes until `work` is done, and not after it when the page goes on. */
  const remember = useFocusBack(busy, () => document.querySelector<HTMLElement>(".savebar [type=submit]:enabled, .savebar input"));
  async function alone<T>(work: () => Promise<T>): Promise<T> {
    remember();
    lock.current = true;
    flushSync(() => setFrozen(true));
    try {
      return await work();
    } finally {
      if (!draft.isLeaving()) {
        lock.current = false;
        setFrozen(false);
      }
    }
  }

  const { wait, patiently } = usePatience();
  const save = (mine: FileContent[], publicReviewed: boolean) => alone(async () => {
    if (!base) return;
    const { changed: files, deleted } = editOf(base.files, mine);
    // First of all it is kept, on the base that it was written on. The save goes on when the browser cannot: then the page asks before it goes
    await draft.keep({ baseVersion: base.version, files: mine, note });
    try {
      const { created, item: saved } = await patiently(() => api<{ created: boolean; item: ItemDetail }>("POST", `/items/${item.id}/versions`, {
        meta: { baseVersion: base.version, baseCollectionId: base.collectionId, deleted, publicReviewed, ...(note.trim() ? { note: note.trim() } : {}) },
        files,
        unclear: "The server's answer got lost, so it is not clear whether your version was saved. Your changes are still here. Save again: the page finds out, and saves nothing twice.",
      }));
      // The review for everyone showed the files and not these texts, so after it they stay. Without one they are for a private collection.
      // The version is saved by now, so a failure here is no reason to stop. The next page says it
      const texts = newTexts(item.kind, saved, base.files, mine);
      const followed = !texts || (!publicReviewed && (await api("PATCH", `/items/${item.id}`, { json: { baseUpdatedAt: saved.updatedAt, baseVisibility: "private", ...texts } }).then(() => true, () => false)));
      await draft.leave(() => location.assign(`/c/${saved.collectionId}/${saved.id}?${created ? "saved" : "same"}=${saved.version}${followed ? "" : `&texts=${saved.version}`}`), true);
    } catch (problem) {
      if (!(problem instanceof Refusal)) throw problem;
      if (problem.code === "version_conflict") {
        const current = await filesOf(item.id);
        setReview(null);
        return onTop(base, mine, note, current);
      }
      if (problem.code === "changed_since_read") {
        const { collectionId } = await api<ItemDetail>("GET", `/items/${item.id}`);
        setBase({ ...base, collectionId });
        setReview(null);
        return setNews({ title: "The item is in another collection now", text: "Someone moved it. Your changes are still here. Save again to save them there." });
      }
      if (problem.code === "not_found") {
        setReview(null);
        return setGone(true);
      }
      if (problem.code === "review_required" && !review) return setReview({ files: mine, list: problem.details!.reviews });
      throw problem;
    }
  });

  const secrets = useSecrets();
  /** What really goes up, and not what the version has already. */
  const sending = (changed: FileContent[]): Sending[] => [{ kind: item.kind, files: changed, texts: { "The note": note } }];
  const question = base && !frozen ? secrets.question(sending(edit.changed)) : null;
  const ready = base !== null && changed > 0 && !problems.length && !clashes.length && !busy && !frozen;
  const trySave = () => {
    const mine = latest.current;
    if (!ready || review || problemsOf(item.kind, mine).length) return;
    if (secrets.pass(sending(editOf(base.files, mine).changed))) void run(() => save(mine, false));
  };
  /** Opens the draft of another tab here. The one of this tab stays too. */
  const goOn = (other: OtherDraft) => run(async () => {
    // The page of an item that is gone would take away what is here
    const there = await api("GET", `/items/${item.id}`).then(() => true, (problem) => {
      if (problem instanceof Refusal && problem.code === "not_found") return false;
      throw problem;
    });
    if (!there) return setGone(true);
    await draft.goes(() => { session.use(other.id); location.reload(); });
  });

  /** What is on this page becomes a draft of the page for new items, in this tab. The person looks at it there and saves it. */
  const asNew = () => run(() => alone(async () => {
    const files = before?.files ?? latest.current;
    const kept = await new Session<NewDraft>(accountId, NEW).keep({ entries: [{ key: 1, kind: item.kind, files, ...(one ? { typed: given.current } : { typed: {}, given: given.current }), open: one || isTextToMend(item.kind, files), ...(note.trim() ? { note } : {}), ...(item.repositoryPath ? { repositoryPath: item.repositoryPath } : {}) }], to: null, newPlace: "", lostPlace: null });
    if (kept !== "kept") throw new Refusal("draft_not_kept");
    await draft.leave(() => location.assign("/new"), true);
  }));

  if (!base) return error ? <Notice tone="error"><p>{error}</p><p><button type="button" onClick={() => run(load)}>Try again</button></p></Notice> : <p role="status">Loading the files…</p>;
  const mark = (path: string) => {
    const before = old.get(path);
    return !before ? "new" : sameFile(before, files.find((f) => f.path === path)) ? undefined : "changed";
  };
  const together = joined && <WithoutQuestion joined={joined} version={base.version} />;
  if (review) {
    return (
      <>
        <section className="panel" aria-label="Save in a public collection">
          <h2>This collection is public</h2>
          <Reviewed given={review.list} action={`Save version ${base.version + 1} for everyone`} close={() => setReview(null)} act={(seen) => save(review.files, seen !== null)}>
            <p>It becomes visible as soon as it is saved. Cancel to change it. The changes are below, line by line.</p>
            {note.trim() && <><p>Your note, which only you can read: <Shown>{note.trim()}</Shown></p><SecretTexts texts={{ "The note": note }} /></>}
          </Reviewed>
          <Waiting wait={wait} />
        </section>
        <Changes kind={item.kind} before={base.files} after={review.files} publicly />
      </>
    );
  }
  return (
    <>
      <MoreDrafts session={session} others={others} setOthers={setOthers} what="of this item" now={today} busy={busy} open={goOn} />
      {news && <Notice title={news.title}>{typeof news.text === "string" ? <p>{news.text}</p> : news.text}{!clashes.length && together}</Notice>}
      {news?.oldTexts && <OldTexts />}
      {clashes.length > 0 && (
        <Choices clashes={clashes} version={base.version} together={together} done={(chosen) => {
          const all = sorted([...latest.current, ...chosen]);
          change(() => all);
          showOneOf(all);
          setClashes([]);
          setBefore(null);
          setView("changes");
          setNews({ title: `Your changes are on top of version ${base.version} now`, text: "Nothing is saved yet. Look at the changes below, then save." });
        }} />
      )}
      {clashes.length === 0 && (
        <>
          <div className="tabs" role="group" aria-label="View">
            <button type="button" aria-pressed={view === "edit"} onClick={() => setView("edit")}>Edit</button>
            {file && isMarkdown(open) && text !== null && <button type="button" aria-pressed={view === "preview"} onClick={() => setView("preview")}>Preview</button>}
            <button type="button" aria-pressed={view === "changes"} onClick={() => setView("changes")}>Changes{changed > 0 && ` (${changed})`}</button>
          </div>
          {view === "changes" ? <Changes kind={item.kind} before={base.files} after={files} /> : (
            <fieldset role="presentation" className="files" disabled={frozen}>
              <div>
                <nav className="tree" aria-label="Files"><Tree branches={branches} open={open} go={{ pick: ({ file: path }) => show(path) }} mark={mark} /></nav>
                {!one && (
                  <div className="actions">
                    <Dialog title="Add a file" open="Add a file" openClass="small">
                      {(close) => <PathForm taken={files} action="Add" start="" close={close} done={(path) => add([{ path, data: new Uint8Array(), executable: false }])} />}
                    </Dialog>
                    <button type="button" className="small" onClick={() => upload.current?.click()}>Upload files</button>
                  </div>
                )}
                {edit.deleted.length > 0 && (
                  <section aria-label="Deleted files">
                    <h3 className="label">Deleted</h3>
                    <ul className="plain">
                      {edit.deleted.map((path) => (
                        <li key={path}><span className="mono small"><Name>{path}</Name></span> <button type="button" className="link small" onClick={() => add([old.get(path)!])}>Bring back<span className="sr"> {path}</span></button></li>
                      ))}
                    </ul>
                  </section>
                )}
                <input ref={upload} type="file" multiple={!one} hidden data-testid="upload" onChange={(event) => {
                  const list = [...(event.target.files ?? [])];
                  event.target.value = "";
                  if (list.length) void run(() => take(list));
                }} />
              </div>
              {file ? (
                <div className="sheet">
                  <header>
                    <h2 className="mono"><Name>{open}</Name></h2>
                    <div className="actions tight">
                      <label className="check small"><input type="checkbox" checked={file.executable} onChange={(e) => set(open, { executable: e.target.checked })} /> Executable</label>
                      {mark(open) === "changed" && <button type="button" className="small" onClick={() => set(open, old.get(open)!)}>Undo changes</button>}
                      <Dialog title={`Rename ${open}`} open="Rename" openClass="small">
                        {(close) => <PathForm taken={files.filter((f) => f !== file)} action="Rename" start={open} close={close} done={(path) => { change((all) => sorted(all.map((f) => (f.path === open ? { ...f, path } : f)))); setOpen(path); }} />}
                      </Dialog>
                      {one ? <button type="button" className="small" onClick={() => upload.current?.click()}>Replace</button>
                        : <button type="button" className="small" onClick={() => remove(open)}>Delete</button>}
                    </div>
                  </header>
                  {text === null ? <p className="body muted">This is not a text file (<Size>{file.data.length}</Size>). Upload a file with the same name to replace it.</p>
                    : view === "preview" && isMarkdown(open) ? <div className="body"><Markdown>{text}</Markdown></div>
                    : <CodeEditor key={open} path={open} value={text} frozen={frozen} onChange={(value) => set(open, { data: encode(value) })} onSave={trySave} />}
                </div>
              ) : <p>Choose a file.</p>}
            </fieldset>
          )}
        </>
      )}

      {clashes.length === 0 && <Problems problems={problems} />}
      <div className="savebar">
        <Waiting wait={wait} />
        {error && <Notice tone="error"><p>{error}</p></Notice>}
        {gone && (
          <Notice tone="error" title="This item no longer exists">
            <p>Nothing can be saved in it, but your files are still on this page.</p>
            <p><button type="button" disabled={busy || frozen} onClick={asNew}>Make a new item of them</button></p>
          </Notice>
        )}
        {question && <SecretsAsk found={question} disabled={!ready} save={() => { secrets.clear(); trySave(); }} />}
        <div className="row">
          {/* The other button of the bar asks with a form of its own, so this one stands beside it and not around it */}
          <form id={`${id}save`} className="grow" onSubmit={(event) => { event.preventDefault(); trySave(); }}>
            <label htmlFor={`${id}note`}>What did you change? <span className="hint">optional</span></label>
            <input id={`${id}note`} value={note} readOnly={frozen} onChange={(e) => setNote(e.target.value)} />
            <Limit of={note} max={LIMITS.noteCharacters} />
          </form>
          <button type="submit" form={`${id}save`} className="primary" disabled={!ready}>{frozen ? "Saving…" : `Save as version ${base.version + 1}`}</button>
          {now && (
            <Confirm title="Discard your changes?" open="Discard" disabled={frozen} action="Discard changes" act={() => draft.leave(() => location.assign(`/c/${base.collectionId}/${item.id}`), false)}>
              <p>{before ? "What you had before the choice above is deleted." : changed ? `${count(changed, "changed file")} ${changed === 1 ? "goes" : "go"} back to version ${base.version}.` : "Your note is deleted."} The draft in this browser is deleted too.</p>
            </Confirm>
          )}
        </div>
        <p role="status" className="hint">
          {frozen ? "Saving. Nothing can be changed until it is done." : (
            <>
              {before ? "First choose above which files to keep." : !changed ? "No changes yet." : `${count(changed, "file")} changed. `}
              {` ${DRAFT_TEXT[draft.state]}`}
            </>
          )}
        </p>
      </div>
    </>
  );
}

/** What came together by itself, by name, so that nothing goes into a version unseen. */
function WithoutQuestion({ joined: { onlyMine, onlyTheirs }, version }: { joined: Joined; version: number }) {
  if (!onlyMine.length && !onlyTheirs.length) return null;
  const line = (text: string, paths: string[]) => paths.length > 0 && (
    <p>{text} <span className="mono small">{paths.slice(0, 20).map((path, i) => <span key={path}>{i > 0 && ", "}<Name>{path}</Name></span>)}{paths.length > 20 && ` and ${paths.length - 20} more`}</span></p>
  );
  return <>{line(`Taken from version ${version}, where only that version has changes:`, onlyTheirs)}{line("Kept as you have it, where only you have changes:", onlyMine)}</>;
}

function PathForm({ taken, action, start, close, done }: { taken: FileContent[]; action: string; start: string; close: () => void; done: (path: string) => void }) {
  const [path, setPath] = useState(start);
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  return (
    <form onSubmit={(event) => {
      event.preventDefault();
      const name = path.trim().normalize("NFC");
      const rule = isJunk(name) ? "junk" : pathRule(name) ?? (taken.some((f) => f.path === name) ? "path_duplicate" : null);
      if (rule) return setError(pathText(rule));
      done(name);
      close();
    }}>
      <label htmlFor={id}>Path of the file</label>
      <input id={id} className="mono" value={path} onChange={(e) => { setPath(e.target.value); setError(null); }} placeholder="references/example.md" spellCheck={false} autoCapitalize="off" autoFocus required aria-invalid={error !== null} aria-describedby={`${id}hint`} />
      <p className="hint" id={`${id}hint`}>{error ?? "Use / to put the file in a folder."}</p>
      <div className="actions"><button type="submit" className="primary">{action}</button><button type="button" onClick={close}>Cancel</button></div>
    </form>
  );
}

/** Files that both sides changed. The person takes one side for each. */
function Choices({ clashes, version, together, done }: { clashes: Clash[]; version: number; together: React.ReactNode; done: (chosen: FileContent[]) => void }) {
  const [taken, setTaken] = useState<Record<string, "mine" | "theirs">>({});
  const id = useId();
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => title.current?.focus(), []);
  return (
    <form onSubmit={(event) => { event.preventDefault(); done(clashes.flatMap((c) => c[taken[c.path]] ?? [])); }}>
      <Notice><h2 ref={title} tabIndex={-1}>Version {version} was saved while you were editing</h2><p>Nothing is lost and nothing is saved yet. Choose which side to keep for {clashes.length === 1 ? "this file" : `each of these ${clashes.length} files`}. The changes of the other side are not in it then.</p>{together}</Notice>
      {clashes.map((clash) => {
        const renamed = clash.mine && clash.theirs && clash.mine.path !== clash.theirs.path;
        const called = (file: FileContent) => renamed && <>, with the name <span className="mono"><Name>{file.path}</Name></span></>;
        return (
          <section className="panel" key={clash.path}>
            <fieldset>
              <legend className="mono"><Name>{clash.path}</Name></legend>
              <label className="check"><input type="radio" name={`${id}${clash.path}`} required checked={taken[clash.path] === "mine"} onChange={() => setTaken({ ...taken, [clash.path]: "mine" })} /> <span>{clash.mine ? <>Keep mine{called(clash.mine)}</> : "Leave it out, as in my version"}</span></label>
              <label className="check"><input type="radio" name={`${id}${clash.path}`} required checked={taken[clash.path] === "theirs"} onChange={() => setTaken({ ...taken, [clash.path]: "theirs" })} /> <span>{clash.theirs ? <>Take the one from version {version}{called(clash.theirs)}</> : `Leave it out, as in version ${version}`}</span></label>
            </fieldset>
            <details><summary>From version {version} to mine</summary><Changes kind="instructions" before={clash.theirs ? [{ ...clash.theirs, path: clash.path }] : []} after={clash.mine ? [{ ...clash.mine, path: clash.path }] : []} /></details>
          </section>
        );
      })}
      <div className="actions"><button type="submit" className="primary">Use these files</button><span className="muted">You can still edit them before you save.</span></div>
    </form>
  );
}
