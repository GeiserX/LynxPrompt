"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { asText } from "../../packages/core/src/kinds";
import { LIMITS } from "../../packages/core/src/limits";
import { holdsSecret } from "../../packages/core/src/findings";
import { byBytes, isJunk, pathRule, type FileContent } from "../../packages/core/src/paths";
import { api, filesOf, filesOfVersion, Refusal } from "@/lib/api";
import { Session, type OtherDraft } from "@/lib/drafts";
import { newFacts } from "@/lib/compare";
import { readUpload } from "@/lib/drop";
import { byPath, editOf, join, mainFile, problemsOf, sameFile, textsOf, type Clash, type Joined } from "@/lib/files";
import { ago, count } from "@/lib/format";
import { visible } from "@/lib/hidden";
import { pathText } from "@/lib/problems";
import { treeOf } from "@/lib/tree";
import type { ItemDetail, Review } from "@/lib/types";
import { Changes } from "./changes";
import { CodeEditor } from "./code-editor";
import { Confirm, Dialog, Waiting, usePatience, useWork } from "./controls";
import { Tree } from "./file-view";
import { Markdown } from "./markdown";
import { looksSecret } from "./review";
import { Reviewed } from "./reviewed";
import { SecretsAsk } from "./secrets";
import { Name, Notice, Size } from "./text";

type Base = { version: number; collectionId: string; files: FileContent[] };
type Props = { item: ItemDetail; accountId: string };

const encode = (text: string) => new TextEncoder().encode(text);
const byName = (files: FileContent[]) => [...files].sort((a, b) => byBytes(a.path, b.path));
const isMarkdown = (path: string) => /\.(md|mdc|markdown)$/i.test(path);

/** The files of one item as they are being changed. Nothing is saved before the button, and a draft stays in the browser. */
export function Editor({ item, accountId }: Props) {
  const [session] = useState(() => new Session(accountId, item.id));
  const [base, setBase] = useState<Base | null>(null);
  const [files, setFiles] = useState<FileContent[]>([]);
  /** The files after the last change. A save can come before the page shows them. */
  const latest = useRef<FileContent[]>([]);
  const [open, setOpen] = useState("");
  const [view, setView] = useState<"edit" | "preview" | "changes">("edit");
  const [note, setNote] = useState("");
  const [clashes, setClashes] = useState<Clash[]>([]);
  const [joined, setJoined] = useState<Joined | null>(null);
  const [news, setNews] = useState<{ title: string; text: React.ReactNode } | null>(null);
  const [others, setOthers] = useState<OtherDraft[]>([]);
  const [now, setNow] = useState(0);
  /** The last state that the browser was asked to keep, and whether it did. */
  const [kept, setKept] = useState<{ files: FileContent[]; note: string; ok: boolean } | null>(null);
  /** The files that the person looks at before everyone can read them. Exactly these are sent. */
  const [review, setReview] = useState<{ files: FileContent[]; list: Review[] } | null>(null);
  /** While a save runs nothing can change, so nothing can be missing in it. The page stays like that when it goes on. */
  const [frozen, setFrozen] = useState(false);
  const lock = useRef(false);
  const leaving = useRef(false);
  const { busy, error, setError, run } = useWork();
  const upload = useRef<HTMLInputElement>(null);
  const id = useId();
  const one = item.kind !== "skill";

  const put = useCallback((all: FileContent[]) => { latest.current = all; setFiles(all); }, []);
  /** Every change of a person goes through here. */
  const change = (how: (all: FileContent[]) => FileContent[]) => { if (!lock.current) put(how(latest.current)); };
  const showOneOf = useCallback((all: FileContent[]) => setOpen((path) => (all.some((f) => f.path === path) ? path : (mainFile(item.kind, all)?.path ?? ""))), [item.kind]);

  /** Puts an edit of an older version on top of the version that is current now. */
  const onTop = useCallback((old: FileContent[] | null, mine: FileContent[], next: { files: FileContent[]; version: number }) => {
    const both = join(item.kind, old, mine, next.files);
    const left = editOf(next.files, both.files);
    const nothing = !both.clashes.length && !left.changed.length && !left.deleted.length;
    setBase((b) => ({ collectionId: b?.collectionId ?? item.collectionId, ...next }));
    put(both.files);
    showOneOf(both.files);
    setClashes(both.clashes);
    setJoined(nothing ? null : both);
    setView(both.clashes.length || nothing ? "edit" : "changes");
    if (nothing) setNote("");
    setNews(
      nothing ? { title: `Version ${next.version} has the same files as yours`, text: "So there is nothing left to save." }
      : both.clashes.length ? null
      : { title: `Version ${next.version} was saved in the meantime`, text: "It changed other files than you did, so both changes fit together. Look at them below, then save." }
    );
  }, [item.collectionId, item.kind, put, showOneOf]);

  const load = async () => {
    const [current, mine] = [await filesOf(item.id), await session.read()];
    setOthers(await session.others());
    setNow(Date.now());
    if (mine && mine.baseVersion !== current.version) {
      const old = await filesOfVersion(item.id, mine.baseVersion).catch((problem) => {
        // Somebody deleted that version. Any other problem says nothing about it
        if (problem instanceof Refusal && problem.code === "not_found") return null;
        throw problem;
      });
      setNote(mine.note);
      return onTop(old, mine.files, current);
    }
    setBase({ collectionId: item.collectionId, ...current });
    put(mine?.files ?? current.files);
    showOneOf(mine?.files ?? current.files);
    if (!mine) return;
    setNote(mine.note);
    setKept({ files: mine.files, note: mine.note, ok: true });
    setNews({ title: "Your draft is back", text: `It is what you had not saved ${ago(new Date(mine.savedAt), Date.now())}.` });
  };
  useEffect(() => {
    void run(load);
    // Once for this page
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    // Back to a page that was left after a save: it would start from the old version
    const back = (event: PageTransitionEvent) => { if (event.persisted && leaving.current) location.reload(); };
    window.addEventListener("pageshow", back);
    return () => window.removeEventListener("pageshow", back);
  }, []);

  const edit = useMemo(() => editOf(base?.files ?? [], files), [base, files]);
  const problems = problemsOf(item.kind, files);
  const old = useMemo(() => byPath(base?.files ?? []), [base]);
  const branches = useMemo(() => treeOf(files), [files]);
  const changed = edit.changed.length + edit.deleted.length;
  const dirty = changed > 0 || note.trim() !== "";
  const inBrowser = !dirty || (kept?.files === files && kept.note === note && kept.ok);

  useEffect(() => {
    // While a choice is open, the draft before it stays
    if (!base || clashes.length || leaving.current) return;
    if (!dirty) return void session.drop();
    if (inBrowser) return;
    const keep = () => {
      if (!leaving.current) void session.keep({ savedAt: Date.now(), baseVersion: base.version, files, note }).then((ok) => setKept({ files, note, ok }));
    };
    const timer = setTimeout(keep, 700);
    // A phone may end the page while it is hidden
    const hidden = () => { if (document.visibilityState === "hidden") keep(); };
    document.addEventListener("visibilitychange", hidden);
    return () => { clearTimeout(timer); document.removeEventListener("visibilitychange", hidden); };
  }, [base, files, note, dirty, inBrowser, clashes, session]);

  useEffect(() => {
    if (inBrowser && !frozen) return;
    const ask = (event: BeforeUnloadEvent) => { if (!leaving.current) event.preventDefault(); };
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [inBrowser, frozen]);

  const set = (path: string, more: Partial<FileContent>) => change((all) => all.map((f) => (f.path === path ? { ...f, ...more } : f)));
  const show = (path: string) => { setOpen(path); if (view === "changes") setView("edit"); };
  const file = files.find((f) => f.path === open);
  const text = file ? asText(file.data) : null;

  function add(more: FileContent[]) {
    const fresh = byPath(more);
    change((all) => byName([...all.filter((f) => !fresh.has(f.path)), ...more]));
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
    const { files: more, skipped } = await readUpload(list);
    const had = byPath(latest.current);
    if (one) {
      if (!more.length) return setNews({ title: "Nothing was replaced", text: `The system or git made ${names(skipped)}.` });
      set(open, { data: more[0].data });
      return setNews({ title: `${visible(open)} has the content of ${visible(more[0].path)} now`, text: "The name stayed as it is. Nothing is saved yet." });
    }
    add(more.map((f) => ({ ...f, executable: had.get(f.path)?.executable ?? f.executable })));
    const [fresh, known] = [more.filter((f) => !had.has(f.path)), more.filter((f) => had.has(f.path))].map((some) => some.map((f) => f.path));
    setNews({
      title: count(more.length, "file") + " taken",
      text: (
        <>
          {fresh.length > 0 && <p>Added {names(fresh)}.</p>}
          {known.length > 0 && <p>Replaced {names(known)}.</p>}
          {skipped.length > 0 && <p>Left out, because the system or git made it: {names(skipped)}.</p>}
        </>
      ),
    });
  }

  /** Goes to another page without a draft and without a question. */
  async function leave(go: () => void) {
    leaving.current = true;
    await session.drop();
    go();
  }
  /** Nothing changes until `work` is done, and not after it when the page goes on. */
  async function alone<T>(work: () => Promise<T>): Promise<T> {
    lock.current = true;
    flushSync(() => setFrozen(true));
    try {
      return await work();
    } finally {
      if (!leaving.current) {
        lock.current = false;
        setFrozen(false);
      }
    }
  }

  const { wait, patiently } = usePatience();
  const save = (mine: FileContent[], publicReviewed: boolean) => alone(async () => {
    if (!base) return;
    const { changed: files, deleted } = editOf(base.files, mine);
    try {
      const { created, item: saved } = await patiently(() => api<{ created: boolean; item: ItemDetail }>("POST", `/items/${item.id}/versions`, {
        meta: { baseVersion: base.version, baseCollectionId: base.collectionId, deleted, publicReviewed, ...(note.trim() ? { note: note.trim() } : {}) },
        files,
        unclear: "The answer of the server got lost, so it is not clear whether your version was saved. Your changes are still here. Save again: the page finds out, and saves nothing twice.",
      }));
      if (created) await rename(saved, base.files, mine);
      await leave(() => location.assign(`/c/${saved.collectionId}/${saved.id}?${created ? "saved" : "same"}=${saved.version}`));
    } catch (problem) {
      if (!(problem instanceof Refusal)) throw problem;
      if (problem.code === "version_conflict") {
        const current = await filesOf(item.id);
        setReview(null);
        return onTop(base.files, mine, current);
      }
      if (problem.code === "changed_since_read") {
        const { collectionId } = await api<ItemDetail>("GET", `/items/${item.id}`);
        setBase({ ...base, collectionId });
        setReview(null);
        return setNews({ title: "The item is in another collection now", text: "Somebody moved it in the meantime. Your changes are still here. Save again to save them there." });
      }
      if (problem.code === "review_required" && !review) return setReview({ files: mine, list: problem.details!.reviews });
      throw problem;
    }
  });

  /** The library follows the frontmatter as long as nobody gave the item other texts. */
  async function rename(saved: ItemDetail, before: FileContent[], after: FileContent[]) {
    const [was, is] = [textsOf(item.kind, before), textsOf(item.kind, after)];
    const texts = {
      ...(is.name && is.name !== was.name && saved.name === was.name ? { name: is.name } : {}),
      ...(is.description && is.description !== was.description && (saved.description ?? "") === was.description ? { description: is.description } : {}),
    };
    // The version is saved by now, so a failure here is no reason to stop
    if (Object.keys(texts).length) await api("PATCH", `/items/${item.id}`, { json: { baseUpdatedAt: saved.updatedAt, ...texts } }).catch(() => undefined);
  }

  /** What the person was asked about because it looks like a password. A change asks again. */
  const [asked, setAsked] = useState<{ files: FileContent[]; note: string; findings: ReturnType<typeof newFacts> } | null>(null);
  const question = asked && asked.files === files && asked.note === note && !frozen ? asked : null;
  const ready = base !== null && changed > 0 && !problems.length && !clashes.length && !busy && !frozen;
  const trySave = () => {
    const mine = latest.current;
    if (!ready || review || problemsOf(item.kind, mine).length) return;
    const findings = newFacts(item.kind, base.files, mine).filter(looksSecret);
    if (findings.length || holdsSecret(note)) return setAsked({ files: mine, note, findings });
    void run(() => save(mine, false));
  };
  /** Opens the draft of another tab here. The one of this tab stays too. */
  const goOn = (other: OtherDraft) => run(async () => {
    if (base && dirty && !clashes.length && !(await session.keep({ savedAt: Date.now(), baseVersion: base.version, files: latest.current, note }))) {
      return setError("This browser cannot keep what you have here, so save or discard it first.");
    }
    leaving.current = true;
    session.use(other.id);
    location.reload();
  });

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
          <Reviewed given={review.list} action={`Save version ${base.version + 1} for everyone`} close={() => setReview(null)} act={(publicReviewed) => save(review.files, publicReviewed)}>
            <p>These files become visible as soon as they are saved. Cancel to change them.</p>
          </Reviewed>
          <Waiting wait={wait} />
        </section>
        <Changes kind={item.kind} before={base.files} after={review.files} />
      </>
    );
  }
  return (
    <>
      {others.length > 0 && (
        <Notice title={`${count(others.length, "more draft")} of this item`}>
          <p>You wrote {others.length === 1 ? "it" : "them"} in another tab, which may still be open.</p>
          <ul className="plain">
            {others.map((other) => (
              <li key={other.id} className="actions">
                <span>From {ago(new Date(other.savedAt), now)}</span>
                <button type="button" className="small" disabled={busy} onClick={() => goOn(other)}>Open this draft<span className="sr"> from {ago(new Date(other.savedAt), now)}</span></button>
                <Confirm title="Throw this draft away?" open={<>Throw it away<span className="sr">, the draft from {ago(new Date(other.savedAt), now)}</span></>} openClass="quiet small" action="Throw it away" act={async () => { await session.dropOther(other); setOthers(await session.others()); }}>
                  <p>Its changes were never saved, and nobody can bring them back.</p>
                </Confirm>
              </li>
            ))}
          </ul>
        </Notice>
      )}
      {news && <Notice title={news.title}>{typeof news.text === "string" ? <p>{news.text}</p> : news.text}{!clashes.length && together}</Notice>}
      {clashes.length > 0 && (
        <Choices clashes={clashes} version={base.version} together={together} done={(chosen) => {
          const all = byName([...latest.current, ...chosen]);
          change(() => all);
          showOneOf(all);
          setClashes([]);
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
                      {mark(open) === "changed" && <button type="button" className="quiet small" onClick={() => set(open, old.get(open)!)}>Undo changes</button>}
                      <Dialog title={`Rename ${open}`} open="Rename" openClass="quiet small">
                        {(close) => <PathForm taken={files.filter((f) => f !== file)} action="Rename" start={open} close={close} done={(path) => { change((all) => byName(all.map((f) => (f.path === open ? { ...f, path } : f)))); setOpen(path); }} />}
                      </Dialog>
                      {one ? <button type="button" className="quiet small" onClick={() => upload.current?.click()}>Replace</button>
                        : <button type="button" className="quiet small" onClick={() => remove(open)}>Delete</button>}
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

      {problems.length > 0 && clashes.length === 0 && (
        <Notice tone="error" title="This cannot be saved yet">
          <ul>{problems.slice(0, 20).map((p, i) => <li key={i}>{p.path !== undefined && <><code><Name>{p.path}</Name></code>: </>}{p.text}</li>)}</ul>
        </Notice>
      )}
      <div className="savebar">
        <Waiting wait={wait} />
        {error && <Notice tone="error"><p>{error}</p></Notice>}
        {question && <SecretsAsk findings={question.findings} texts={holdsSecret(note) ? ["The note"] : []} disabled={!ready} save={() => { setAsked(null); void run(() => save(question.files, false)); }} />}
        <div className="row">
          {/* The other button of the bar asks with a form of its own, so this one stands beside it and not around it */}
          <form id={`${id}save`} className="grow" onSubmit={(event) => { event.preventDefault(); trySave(); }}>
            <label htmlFor={`${id}note`}>What did you change? <span className="hint">optional</span></label>
            <input id={`${id}note`} value={note} readOnly={frozen} onChange={(e) => setNote(e.target.value)} maxLength={LIMITS.noteCharacters} />
          </form>
          <button type="submit" form={`${id}save`} className="primary" disabled={!ready}>{frozen ? "Saving…" : `Save as version ${base.version + 1}`}</button>
          {dirty && (
            <Confirm title="Throw your changes away?" open="Discard" openClass="quiet" disabled={frozen} action="Throw them away" act={() => leave(() => location.assign(`/c/${base.collectionId}/${item.id}`))}>
              <p>{changed ? `${count(changed, "changed file")} ${changed === 1 ? "goes" : "go"} back to version ${base.version}.` : "Your note goes away."} The draft in this browser goes too.</p>
            </Confirm>
          )}
        </div>
        <p role="status" className="hint">
          {frozen ? "Saving. Nothing can be changed until it is done." : (
            <>
              {!changed ? "No changes yet." : `${count(changed, "file")} changed. `}
              {dirty && (inBrowser ? " A draft is kept in this browser." : kept?.ok === false ? " This browser cannot keep a draft, so save before you leave." : "")}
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
  return <>{line(`Taken from version ${version}, because only it changed them:`, onlyTheirs)}{line("Kept from you, because only you changed them:", onlyMine)}</>;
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
      <p className="hint" id={`${id}hint`}>{error ?? "A / makes a folder."}</p>
      <div className="actions"><button type="submit" className="primary">{action}</button><button type="button" className="quiet" onClick={close}>Cancel</button></div>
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
      <Notice><h2 ref={title} tabIndex={-1}>Version {version} was saved while you were editing</h2><p>Nothing is lost and nothing is saved yet. Choose which side to keep for {clashes.length === 1 ? "this file" : `each of these ${clashes.length} files`}.</p>{together}</Notice>
      {clashes.map((clash) => {
        const renamed = clash.mine && clash.theirs && clash.mine.path !== clash.theirs.path;
        const called = (file: FileContent) => renamed && <>, with the name <span className="mono"><Name>{file.path}</Name></span></>;
        return (
          <section className="panel" key={clash.path}>
            <fieldset>
              <legend className="mono"><Name>{clash.path}</Name></legend>
              <label className="check"><input type="radio" name={`${id}${clash.path}`} required checked={taken[clash.path] === "mine"} onChange={() => setTaken({ ...taken, [clash.path]: "mine" })} /> <span>{clash.mine ? <>Keep mine{called(clash.mine)}</> : "Leave it out, as I have it"}</span></label>
              <label className="check"><input type="radio" name={`${id}${clash.path}`} required checked={taken[clash.path] === "theirs"} onChange={() => setTaken({ ...taken, [clash.path]: "theirs" })} /> <span>{clash.theirs ? <>Take the one of version {version}{called(clash.theirs)}</> : `Leave it out, as version ${version} does`}</span></label>
            </fieldset>
            <details><summary>From version {version} to mine</summary><Changes kind="instructions" before={clash.theirs ? [{ ...clash.theirs, path: clash.path }] : []} after={clash.mine ? [{ ...clash.mine, path: clash.path }] : []} /></details>
          </section>
        );
      })}
      <div className="actions"><button type="submit" className="primary">Use these files</button><span className="muted">You can still edit them before you save.</span></div>
    </form>
  );
}
