"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { FileContent } from "../../packages/core/src/paths";
import { api, ask, filesOf, textOf } from "@/lib/api";
import { pullWithLink } from "@/lib/commands";
import { mainFile } from "@/lib/files";
import { ago, count } from "@/lib/format";
import type { CollectionDetail, ItemSummary, Listed } from "@/lib/types";
import { reviewOf } from "@/server/findings";
import { Command } from "./controls";
import { FileView } from "./file-view";
import { Findings } from "./review";
import { KindMark, Name, Notice, Shown, Size } from "./text";

type Found = { collection: CollectionDetail; items: ItemSummary[]; expiresAt: string };
type Open = { item: ItemSummary; files: FileContent[]; file: string; source: boolean };

/** Opens a read link. Its secret stays after # and in the header of each request: no address and no storage has it. */
export function Shared({ origin }: { origin: string }) {
  const [secret, setSecret] = useState<string | null>(null);
  const [found, setFound] = useState<Found | null>(null);
  const [open, setOpen] = useState<Open | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now] = useState(() => Date.now());
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    const start = async () => {
      const bearer = location.hash.slice(1);
      setSecret(bearer);
      setFound(null);
      setOpen(null);
      setError(null);
      if (!/^lpr_[0-9a-f]{64}$/.test(bearer)) return setError(bearer ? "This read link is not complete. Copy the whole link again." : "This page opens a read link. The link that you got ends with a long part after #, and that part is missing here.");
      try {
        const { readLink } = await api<{ readLink: { collectionId: string; expiresAt: string } }>("GET", "/me", { bearer });
        const collection = await api<CollectionDetail>("GET", `/collections/${readLink.collectionId}`, { bearer });
        const items: ItemSummary[] = [];
        for (let cursor: string | null = ""; cursor !== null; ) {
          const page: Listed<ItemSummary> = await api("GET", "/items", { bearer, query: { collection: collection.id, sort: "name", limit: "100", ...(cursor ? { cursor } : {}) } });
          items.push(...page.data);
          cursor = page.nextCursor;
        }
        setFound({ collection, items, expiresAt: readLink.expiresAt });
      } catch (problem) {
        const gone = (problem as { code?: string }).code === "invalid_credential";
        setError(gone ? "This read link does not work any more. It has ended, or somebody revoked it. Ask for a new one." : textOf(problem));
      }
    };
    void start();
    window.addEventListener("hashchange", start);
    return () => window.removeEventListener("hashchange", start);
  }, []);

  const show = useCallback(async (item: ItemSummary) => {
    setError(null);
    try {
      const { files } = await filesOf(item.id, secret!);
      setOpen({ item, files, file: mainFile(item.kind, files)!.path, source: false });
      heading.current?.focus();
    } catch (problem) { setError(textOf(problem)); }
  }, [secret]);

  /** The browser goes back from an item to the list. */
  useEffect(() => {
    const back = () => { if (!history.state?.item) setOpen(null); };
    window.addEventListener("popstate", back);
    return () => window.removeEventListener("popstate", back);
  }, []);
  const enter = (item: ItemSummary) => { history.pushState({ item: item.id }, ""); void show(item); };

  async function download(item: ItemSummary) {
    setError(null);
    try {
      const url = URL.createObjectURL(await (await ask("GET", `/items/${item.id}/archive`, { bearer: secret! })).blob());
      const link = Object.assign(document.createElement("a"), { href: url, download: `${item.id}-${item.version}.zip` });
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (problem) { setError(textOf(problem)); }
  }

  if (!found) return <><h1 ref={heading} tabIndex={-1}>Shared with you</h1>{error ? <Notice tone="error">{error}</Notice> : <p role="status">Opening the read link…</p>}</>;
  const { collection, items, expiresAt } = found;
  return (
    <>
      <p className="crumbs">Shared with you, {ago(expiresAt, now) === "in a moment" ? "ends in a moment" : `ends ${ago(expiresAt, now)}`}</p>
      <h1 ref={heading} tabIndex={-1}><Name>{open ? open.item.name : collection.name}</Name></h1>
      {(open ? open.item.description : collection.description) && <p className="muted plain-text"><Shown>{(open ? open.item.description : collection.description)!}</Shown></p>}
      {error && <Notice tone="error">{error}</Notice>}
      <section className="panel" aria-label="Install">
        <p>{open ? "Install this one" : "Install everything"} in the folder of your project:</p>
        <Command>{pullWithLink(origin, open ? open.item.id : collection.id, secret!)}</Command>
        <p className="hint">The command holds the secret of the link. Do not paste it where others can read it.</p>
        {open && <Findings findings={reviewOf(open.item.kind, open.files, { itemId: null, version: null }).findings} />}
      </section>
      {open ? (
        <>
          <div className="actions">
            <button type="button" onClick={() => history.back()}>Back to all items</button>
            <button type="button" onClick={() => download(open.item)}>Download the zip</button>
          </div>
          <br />
          <FileView files={open.files} open={open.file} source={open.source} pick={({ file, source }) => setOpen({ ...open, file, source: source === "1" })} />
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
