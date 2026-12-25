"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { asText } from "../../packages/core/src/kinds";
import { LIMITS } from "../../packages/core/src/limits";
import { byBytes, isJunk, pathRule, type FileContent } from "../../packages/core/src/paths";
import { api, filesOf, filesOfVersion, Refusal } from "@/lib/api";
import { dropDraft, editKey, keepDraft, readDraft, type EditDraft } from "@/lib/drafts";
import { readPicked } from "@/lib/drop";
import { byPath, editOf, join, mainFile, problemsOf, sameFile, textsOf, type Clash } from "@/lib/files";
import { ago, count } from "@/lib/format";
import { pathText } from "@/lib/problems";
import { treeOf } from "@/lib/tree";
import type { ItemDetail, Review } from "@/lib/types";
import { Changes } from "./changes";
import { CodeEditor } from "./code-editor";
import { Confirm, Dialog, useWork } from "./controls";
import { Tree } from "./file-view";
import { Markdown } from "./markdown";
import { Reviewed } from "./reviewed";
import { Name, Notice, Size } from "./text";

type Base = { version: number; collectionId: string; files: FileContent[] };
type Props = { item: ItemDetail; accountId: string };

const encode = (text: string) => new TextEncoder().encode(text);
const byName = (files: FileContent[]) => [...files].sort((a, b) => byBytes(a.path, b.path));
const isMarkdown = (path: string) => /\.(md|mdc|markdown)$/i.test(path);

/** The files of one item as they are being changed. Nothing is saved before the button, and a draft stays in the browser. */
export function Editor({ item, accountId }: Props) {
  const key = editKey(accountId, item.id);
  const [base, setBase] = useState<Base | null>(null);
  const [files, setFiles] = useState<FileContent[]>([]);
  const [open, setOpen] = useState("");
  const [view, setView] = useState<"edit" | "preview" | "changes">("edit");
  const [note, setNote] = useState("");
  const [clashes, setClashes] = useState<Clash[]>([]);
  const [news, setNews] = useState<{ title: string; text: string } | null>(null);
  /** The last state that the browser was asked to keep, and whether it did. */
  const [kept, setKept] = useState<{ files: FileContent[]; ok: boolean } | null>(null);
  const [leaving, setLeaving] = useState(false);
  const [review, setReview] = useState<Review[] | null>(null);
  const { busy, error, setError, run } = useWork();
  const upload = useRef<HTMLInputElement>(null);
  const id = useId();
  const one = item.kind !== "skill";

  /** Puts an edit of an older version on top of the version that is current now. */
  const onTop = useCallback((old: FileContent[], mine: FileContent[], now: { files: FileContent[]; version: number }) => {
    const { files: joined, clashes } = join(old, mine, now.files);
    setBase((b) => ({ collectionId: b?.collectionId ?? item.collectionId, ...now }));
    setFiles(joined);
    setClashes(clashes);
    setView(clashes.length ? "edit" : "changes");
    setNews(clashes.length ? null : { title: `Version ${now.version} was saved in the meantime`, text: "It changed other files than you did, so both changes fit together. Look at them below, then save." });
  }, [item.collectionId]);

  useEffect(() => {
    void run(async () => {
      const [now, kept] = [await filesOf(item.id), await readDraft<EditDraft>(key)];
      setOpen(mainFile(item.kind, now.files)!.path);
      if (kept && kept.baseVersion !== now.version) {
        // Without its base every difference is shown as a choice
        const old = await filesOfVersion(item.id, kept.baseVersion).catch(() => []);
        return onTop(old, kept.files, now);
      }
      setBase({ collectionId: item.collectionId, ...now });
      setFiles(kept?.files ?? now.files);
      if (kept) setNews({ title: "Your draft is back", text: `You changed these files ${ago(new Date(kept.savedAt), Date.now())} and did not save them.` });
    });
    // Once for this page
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const edit = useMemo(() => editOf(base?.files ?? [], files), [base, files]);
  const problems = useMemo(() => problemsOf(item.kind, files), [item.kind, files]);
  const old = useMemo(() => byPath(base?.files ?? []), [base]);
  const branches = useMemo(() => treeOf(files), [files]);
  const changed = edit.changed.length + edit.deleted.length;

  useEffect(() => {
    // While a choice is open, the draft before it stays
    if (!base || clashes.length || leaving) return;
    if (!changed) return void dropDraft(key);
    const timer = setTimeout(() => {
      void keepDraft(key, { savedAt: Date.now(), baseVersion: base.version, files }).then((ok) => setKept({ files, ok }));
    }, 700);
    return () => clearTimeout(timer);
  }, [base, files, changed, clashes, key, leaving]);

  const inBrowser = changed === 0 || (kept?.files === files && kept.ok);

  useEffect(() => {
    if (inBrowser || leaving) return;
    const ask = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [inBrowser, leaving]);

  const put = (path: string, more: Partial<FileContent>) => setFiles((all) => all.map((f) => (f.path === path ? { ...f, ...more } : f)));
  const show = (path: string) => { setOpen(path); if (view === "changes") setView("edit"); };
  const file = files.find((f) => f.path === open);
  const text = file ? asText(file.data) : null;

  function add(more: FileContent[]) {
    const fresh = byPath(more);
    setFiles((all) => byName([...all.filter((f) => !fresh.has(f.path)), ...more]));
    if (more.length) show(more[0].path);
  }
  function remove(path: string) {
    const rest = files.filter((f) => f.path !== path);
    setFiles(rest);
    setOpen(mainFile(item.kind, rest)?.path ?? "");
  }

  /** Goes to another page without a draft and without a question. */
  async function leave(to: string) {
    setLeaving(true);
    // One turn, so that no draft is waiting to be kept any more
    await new Promise((done) => setTimeout(done));
    await dropDraft(key);
    location.assign(to);
  }

  async function save(publicReviewed: boolean) {
    if (!base) return;
    try {
      const { created, item: saved } = await api<{ created: boolean; item: ItemDetail }>("POST", `/items/${item.id}/versions`, {
        meta: { baseVersion: base.version, baseCollectionId: base.collectionId, deleted: edit.deleted, publicReviewed, ...(note.trim() ? { note: note.trim() } : {}) },
        files: edit.changed,
      });
      if (created) await rename(saved, base.files);
      await leave(`/c/${saved.collectionId}/${saved.id}?${created ? "saved=1" : `same=${saved.version}`}`);
    } catch (problem) {
      if (!(problem instanceof Refusal)) throw problem;
      if (problem.code === "version_conflict") {
        const now = await filesOf(item.id);
        setReview(null);
        return onTop(base.files, files, now);
      }
      if (problem.code === "changed_since_read") {
        const { collectionId } = await api<ItemDetail>("GET", `/items/${item.id}`);
        setBase({ ...base, collectionId });
        setReview(null);
        return setNews({ title: "The item is in another collection now", text: "Somebody moved it in the meantime. Your changes are still here. Save again to save them there." });
      }
      if (problem.code === "review_required" && !review) return setReview(problem.details!.reviews);
      throw problem;
    }
  }

  /** The library follows the frontmatter as long as nobody gave the item other texts. */
  async function rename(saved: ItemDetail, before: FileContent[]) {
    const [was, is] = [textsOf(item.kind, before), textsOf(item.kind, files)];
    const texts = {
      ...(is.name && is.name !== was.name && saved.name === was.name ? { name: is.name } : {}),
      ...(is.description && is.description !== was.description && (saved.description ?? "") === was.description ? { description: is.description } : {}),
    };
    // The version is saved by now, so a failure here is no reason to stop
    if (Object.keys(texts).length) await api("PATCH", `/items/${item.id}`, { json: { baseUpdatedAt: saved.updatedAt, ...texts } }).catch(() => undefined);
  }

  const ready = base !== null && changed > 0 && !problems.length && !clashes.length && !busy;
  const trySave = () => { if (ready && !review) void run(() => save(false)); };

  if (!base) return error ? <Notice tone="error"><p>{error}</p></Notice> : <p role="status">Loading the files…</p>;
  const mark = (path: string) => {
    const before = old.get(path);
    return !before ? "new" : sameFile(before, files.find((f) => f.path === path)) ? undefined : "changed";
  };
  return (
    <>
      {news && <Notice title={news.title}><p>{news.text}</p></Notice>}
      {clashes.length > 0 && (
        <Choices clashes={clashes} version={base.version} done={(chosen) => {
          setFiles((all) => byName([...all, ...chosen]));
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
            <div className="files">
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
                <input ref={upload} type="file" multiple hidden data-testid="upload" onChange={(event) => {
                  const list = [...(event.target.files ?? [])];
                  event.target.value = "";
                  if (list.length) void run(async () => {
                    const { files: more, skipped } = await readPicked(list);
                    if (one) put(open, { data: more[0]?.data ?? file!.data });
                    else add(more.filter((f) => !isJunk(f.path)));
                    if (skipped.length) setError(`Left out, because the system or git made it: ${skipped.join(", ")}`);
                  });
                }} />
              </div>
              {file ? (
                <div className="sheet">
                  <header>
                    <h2 className="mono"><Name>{open}</Name></h2>
                    <div className="actions tight">
                      <label className="check small"><input type="checkbox" checked={file.executable} onChange={(e) => put(open, { executable: e.target.checked })} /> Executable</label>
                      {mark(open) === "changed" && <button type="button" className="quiet small" onClick={() => put(open, old.get(open)!)}>Undo changes</button>}
                      <Dialog title={`Rename ${open}`} open="Rename" openClass="quiet small">
                        {(close) => <PathForm taken={files.filter((f) => f !== file)} action="Rename" start={open} close={close} done={(path) => { setFiles(byName(files.map((f) => (f === file ? { ...f, path } : f)))); setOpen(path); }} />}
                      </Dialog>
                      {one ? <button type="button" className="quiet small" onClick={() => upload.current?.click()}>Replace</button>
                        : <button type="button" className="quiet small" onClick={() => remove(open)}>Delete</button>}
                    </div>
                  </header>
                  {text === null ? <p className="body muted">This is not a text file (<Size>{file.data.length}</Size>). Upload a file with the same name to replace it.</p>
                    : view === "preview" && isMarkdown(open) ? <div className="body"><Markdown>{text}</Markdown></div>
                    : <CodeEditor path={open} value={text} onChange={(value) => put(open, { data: encode(value) })} onSave={trySave} />}
                </div>
              ) : <p>Choose a file.</p>}
            </div>
          )}
        </>
      )}

      {problems.length > 0 && clashes.length === 0 && (
        <Notice tone="error" title="This cannot be saved yet">
          <ul>{problems.slice(0, 20).map((p, i) => <li key={i}>{p.path !== undefined && <><code><Name>{p.path}</Name></code>: </>}{p.text}</li>)}</ul>
        </Notice>
      )}
      {review ? (
        <section className="panel" aria-label="Save in a public collection">
          <h2>This collection is public</h2>
          <Reviewed given={review} action={`Save version ${base.version + 1} for everyone`} close={() => setReview(null)} act={save}><p>Your changes become visible as soon as they are saved.</p></Reviewed>
        </section>
      ) : (
        <form className="savebar" onSubmit={(event) => { event.preventDefault(); trySave(); }}>
          {error && <Notice tone="error"><p>{error}</p></Notice>}
          <div className="row">
            <div className="grow"><label htmlFor={`${id}note`}>What did you change? <span className="hint">optional</span></label><input id={`${id}note`} value={note} onChange={(e) => setNote(e.target.value)} maxLength={LIMITS.noteCharacters} /></div>
            <button type="submit" className="primary" disabled={!ready}>{busy ? "Saving…" : `Save as version ${base.version + 1}`}</button>
            {changed > 0 && (
              <Confirm title="Throw your changes away?" open="Discard" openClass="quiet" action="Throw them away" act={async () => {
                await leave(`/c/${base.collectionId}/${item.id}`);
              }}>
                <p>{count(changed, "changed file")} {changed === 1 ? "goes" : "go"} back to version {base.version}.</p>
              </Confirm>
            )}
          </div>
          <p role="status" className="hint">
            {!changed ? "No changes yet." : `${count(changed, "file")} changed. `}
            {changed > 0 && (inBrowser ? "A draft is kept in this browser." : kept?.ok === false ? "This browser cannot keep a draft, so save before you leave." : "")}
          </p>
        </form>
      )}
    </>
  );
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
function Choices({ clashes, version, done }: { clashes: Clash[]; version: number; done: (chosen: FileContent[]) => void }) {
  const [taken, setTaken] = useState<Record<string, "mine" | "theirs">>({});
  const id = useId();
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => title.current?.focus(), []);
  return (
    <form onSubmit={(event) => { event.preventDefault(); done(clashes.flatMap((c) => c[taken[c.path]] ?? [])); }}>
      <Notice><h2 ref={title} tabIndex={-1}>Version {version} was saved while you were editing</h2><p>It changed the same {clashes.length === 1 ? "file" : "files"} as you. Nothing is lost and nothing is saved yet. Choose which side to keep for each file.</p></Notice>
      {clashes.map((clash) => (
        <section className="panel" key={clash.path}>
          <fieldset>
            <legend className="mono"><Name>{clash.path}</Name></legend>
            <label className="check"><input type="radio" name={`${id}${clash.path}`} required checked={taken[clash.path] === "mine"} onChange={() => setTaken({ ...taken, [clash.path]: "mine" })} /> {clash.mine ? "Keep mine" : "Keep it deleted, as I did"}</label>
            <label className="check"><input type="radio" name={`${id}${clash.path}`} required checked={taken[clash.path] === "theirs"} onChange={() => setTaken({ ...taken, [clash.path]: "theirs" })} /> {clash.theirs ? `Take the one of version ${version}` : `Delete it, as version ${version} did`}</label>
          </fieldset>
          <details><summary>From version {version} to mine</summary><Changes kind="instructions" before={clash.theirs ? [clash.theirs] : []} after={clash.mine ? [clash.mine] : []} /></details>
        </section>
      ))}
      <div className="actions"><button type="submit" className="primary">Use these files</button><span className="muted">You can still edit them before you save.</span></div>
    </form>
  );
}
