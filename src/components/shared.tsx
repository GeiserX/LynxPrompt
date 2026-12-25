"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { FileContent } from "../../packages/core/src/paths";
import { api, apiAll, filesOf, textOf } from "@/lib/api";
import { hasPlace, pullShared } from "@/lib/commands";
import { mainFile } from "@/lib/files";
import { ago, count } from "@/lib/format";
import type { CollectionDetail, ItemSummary } from "@/lib/types";
import { makeZip } from "@/lib/zip";
import { reviewOf } from "../../packages/core/src/findings";
import { Command } from "./controls";
import { FileView } from "./file-view";
import { Findings } from "./review";
import { KindMark, Name, Notice, Shown, Size } from "./text";

type Found = { collection: CollectionDetail; items: ItemSummary[]; expiresAt: string };
type Open = { item: ItemSummary; files: FileContent[]; version: number; file: string; source: boolean };
/** This tab came to an item from a link. No secret. */
const OPENED = "share opened";
const cameFromLink = () => { try { return sessionStorage.getItem(OPENED) !== null; } catch { return false; } };
const rememberLink = () => { try { sessionStorage.setItem(OPENED, "1"); } catch { /* A reload asks for the link again */ } };

/** Opens a read link. Its secret stays after # and in the header of each request: no address and no storage has it. */
export function Shared({ origin }: { origin: string }) {
  const [secret, setSecret] = useState("");
  const [found, setFound] = useState<Found | null>(null);
  const [open, setOpen] = useState<Open | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now] = useState(() => Date.now());
  const heading = useRef<HTMLHeadingElement>(null);
  /** What the address is compared with when the browser goes back or forward. */
  const here = useRef<{ secret: string; items: ItemSummary[]; open: Open | null }>({ secret: "", items: [], open: null });
  /** Counts where the person went. An answer that comes after they went on somewhere else is dropped. */
  const turn = useRef(0);
  const put = useCallback((next: Open | null) => { here.current.open = next; setOpen(next); }, []);

  const show = useCallback(async (item: ItemSummary, fresh = false) => {
    const mine = ++turn.current;
    setError(null);
    // The browser goes forward to the one that was open last. A new choice shows what is there now
    if (!fresh && here.current.open?.item.id === item.id) return setOpen(here.current.open);
    here.current.open = null;
    try {
      const { files, version } = await filesOf(item.id, here.current.secret);
      if (mine !== turn.current) return;
      put({ item, files, version, file: mainFile(item.kind, files)!.path, source: false });
      heading.current?.focus();
    } catch (problem) { if (mine === turn.current) setError(textOf(problem)); }
  }, [put]);

  const start = useCallback(async (bearer: string) => {
    turn.current++;
    // Only another link takes its place. To go back and forth while it loads does not
    const still = () => here.current.secret === bearer;
    here.current = { secret: bearer, items: [], open: null };
    setSecret(bearer);
    setFound(null);
    setOpen(null);
    setError(null);
    if (!/^lpr_[0-9a-f]{64}$/.test(bearer)) return setError(bearer ? "This read link is not complete. Copy the whole link again." : "This page opens a read link. The link that you got ends with a long part after #, and that part is missing here.");
    try {
      const { readLink } = await api<{ readLink: { collectionId: string; expiresAt: string } }>("GET", "/me", { bearer });
      const collection = await api<CollectionDetail>("GET", `/collections/${readLink.collectionId}`, { bearer });
      const items = await apiAll<ItemSummary>("/items", { collection: collection.id, sort: "name" }, { bearer });
      if (!still()) return;
      here.current.items = items;
      setFound({ collection, items, expiresAt: readLink.expiresAt });
    } catch (problem) { if (still()) setError(textOf(problem)); }
  }, []);

  /**
   * The address that the person got keeps its secret, so a reload works. The
   * entry of an opened item has none: a reload there goes back to the link.
   */
  const back = useRef(false);
  useEffect(() => {
    const look = () => {
      const bearer = location.hash.slice(1);
      const wanted = new URLSearchParams(location.search).get("item");
      // The link that skips to the content
      if (here.current.secret && bearer === "main") return;
      if (bearer && bearer !== here.current.secret) return void start(bearer);
      if (!bearer && wanted && !here.current.secret && cameFromLink()) {
        // Once: two steps would leave the site
        if (!back.current) history.back();
        back.current = true;
        return;
      }
      back.current = false;
      if (!here.current.secret) return void start(bearer);
      const item = here.current.items.find((i) => !bearer && i.id === wanted);
      if (item) void show(item);
      else {
        turn.current++;
        setOpen(null);
      }
    };
    look();
    window.addEventListener("hashchange", look);
    window.addEventListener("popstate", look);
    return () => { window.removeEventListener("hashchange", look); window.removeEventListener("popstate", look); };
  }, [start, show]);
  const enter = (item: ItemSummary) => {
    rememberLink();
    // After a try that failed the address has an item already. The link stays one step behind it, for a reload
    const tried = new URLSearchParams(location.search).has("item");
    history[tried ? "replaceState" : "pushState"](null, "", `/share?item=${item.id}`);
    void show(item, true);
  };

  /** Exactly the files that are shown, also when somebody saved newer ones since. */
  function download({ item, files, version }: Open) {
    const url = URL.createObjectURL(makeZip(files));
    Object.assign(document.createElement("a"), { href: url, download: `${item.id}-${version}.zip` }).click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }

  if (!found) return <><h1 ref={heading} tabIndex={-1}>Shared with you</h1>{error ? <Notice tone="error">{error}</Notice> : <p role="status">Opening the read link…</p>}</>;
  const { collection, items, expiresAt } = found;
  return (
    <>
      <p className="crumbs">Shared with you{open && `, version ${open.version}`}, {ago(expiresAt, now) === "in a moment" ? "ends in a moment" : `ends ${ago(expiresAt, now)}`}</p>
      <h1 ref={heading} tabIndex={-1}><Name>{open ? open.item.name : collection.name}</Name></h1>
      {(open ? open.item.description : collection.description) && <p className="muted plain-text"><Shown>{(open ? open.item.description : collection.description)!}</Shown></p>}
      {error && <Notice tone="error">{error}</Notice>}
      <section className="panel" aria-label="Install">
        {!open || hasPlace({ kind: open.item.kind, file: open.files[0].path }) ? (
          <>
            <p>{open ? "Install this one" : "Install everything"} in the folder of your project:</p>
            <Command>{pullShared(origin, secret, open?.item.id)}</Command>
            <p className="hint">The command holds the secret of the link. Do not paste it where others can read it.{!open && " It stops at a file that no agent reads by its name. Open such an item for its download."}</p>
          </>
        ) : <p>No agent reads a file with this name by itself, so there is no command for it. Download it, and put it where your agent looks.</p>}
        {open && <Findings findings={reviewOf(open.item.kind, open.files, { itemId: null, version: null }).findings} />}
      </section>
      {open ? (
        <>
          <div className="actions">
            <button type="button" onClick={() => history.back()}>Back to all items</button>
            <button type="button" onClick={() => download(open)}>Download the zip</button>
          </div>
          <br />
          <FileView files={open.files} open={open.file} source={open.source} pick={({ file, source }) => put({ ...open, file, source: source === "1" })} />
        </>
      ) : items.length ? (
        <ul className="list">
          {items.map((item) => (
            <li key={item.id}>
              <div><button type="button" className="link title" onClick={() => enter(item)}><Name>{item.name}</Name></button> <KindMark kind={item.kind} /></div>
              <div className="side">{count(item.fileCount, "file")} · <Size>{item.size}</Size> · {ago(item.updatedAt, now)}</div>
              {item.description && <p className="about"><Shown>{item.description}</Shown></p>}
            </li>
          ))}
        </ul>
      ) : <p>There is nothing in this collection yet.</p>}
    </>
  );
}
