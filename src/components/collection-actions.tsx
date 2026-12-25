"use client";

import { useEffect, useId, useState } from "react";
import { LIMITS } from "../../packages/core/src/limits";
import { api, textOf } from "@/lib/api";
import { count, day } from "@/lib/format";
import { visible } from "@/lib/hidden";
import type { CollectionDetail, ItemSummary, Listed, Review, Token } from "@/lib/types";
import { Confirm, Dialog, Form, useFocusAfter, useWork } from "./controls";
import { ReviewFiles } from "./review";
import { Secret, UNCLEAR_TOKEN } from "./settings";
import { BACKUPS, Name, Notice, Outside } from "./text";

export const Publish = ({ collection }: { collection: CollectionDetail }) => (
  <Dialog title={`Publish ${collection.name}`} open="Publish…" wide>{(close) => <PublishForm collection={collection} close={close} />}</Dialog>
);

function PublishForm({ collection, close }: { collection: CollectionDetail; close: () => void }) {
  const [found, setFound] = useState<{ item: ItemSummary; review: Review }[]>([]);
  const [state, setState] = useState<"reading" | "ready" | "failed">("reading");
  const [seen, setSeen] = useState(false);
  const { busy, error, setError, run } = useWork();
  useEffect(() => {
    let stopped = false;
    const read = async () => {
      let cursor: string | null = "";
      while (cursor !== null) {
        const list: Listed<ItemSummary> = await api("GET", "/items", { query: { collection: collection.id, sort: "name", limit: "100", ...(cursor ? { cursor } : {}) } });
        for (const item of list.data) {
          const review = await api<Review>("GET", `/items/${item.id}/review`);
          if (stopped) return;
          setFound((old) => [...old.filter((o) => o.item.id !== item.id), { item, review }]);
        }
        cursor = list.nextCursor;
      }
      setState("ready");
    };
    read().catch((problem) => { if (!stopped) { setState("failed"); setError(textOf(problem)); } });
    return () => { stopped = true; };
  }, [collection.id, setError]);
  return (
    <Form busy={busy} onSubmit={() => {
      void run(async () => {
        await api("POST", `/collections/${collection.id}/publish`, { json: { baseUpdatedAt: collection.updatedAt, reviewed: found.map(({ review }) => ({ itemId: review.itemId, version: review.version })) } });
        location.assign(`/c/${collection.id}?published=1`);
      });
    }}>
      <Notice title="Everyone will be able to read this collection">
        <p>Its name and description, every item, and the current version of all files. Old versions, notes and repository folders stay private. What others copy stays with them, also when you make it private again.</p>
      </Notice>
      <p role="status" className="muted">{state === "reading" ? `Reading the files… ${found.length} of ${collection.itemCount}` : `${count(found.length, "item")}. Look at each one, above all for passwords and private names.`}</p>
      {found.map(({ item, review }) => (
        <div className="panel" key={item.id}>
          <h3><Outside href={`/c/${item.collectionId}/${item.id}`}><Name>{item.name}</Name></Outside></h3>
          <ReviewFiles review={review} />
        </div>
      ))}
      <label className="check"><input type="checkbox" checked={seen} disabled={state !== "ready"} onChange={(e) => setSeen(e.target.checked)} /> I looked at the files, and everyone may read them</label>
      {error && <Notice tone="error">{error}</Notice>}
      <div className="actions">
        <button type="submit" className="primary" disabled={!seen || state !== "ready"}>Publish for everyone</button>
        <button type="button" className="quiet" onClick={close}>Cancel</button>
      </div>
    </Form>
  );
}

export const Unpublish = ({ collection, links }: { collection: CollectionDetail; links: number }) => (
  <Confirm title={`Make ${collection.name} private?`} open="Make private" action="Make it private" danger={false} act={async () => {
    await api("POST", `/collections/${collection.id}/unpublish`, { json: { baseUpdatedAt: collection.updatedAt } });
    location.assign(`/c/${collection.id}?private=1`);
  }}>
    <p>Only you can open its page then, and it leaves the public list. Copies that people already made stay with them.</p>
    {links > 0 && <p>{count(links, "read link")} to this collection {links === 1 ? "goes" : "go"} on working. To close {links === 1 ? "it" : "them"} too, revoke {links === 1 ? "it" : "them"} under Read links on this page.</p>}
  </Confirm>
);

export const DeleteCollection = ({ collection, links }: { collection: CollectionDetail; links: number }) => (
  <Confirm title={`Delete ${collection.name}?`} open="Delete" openClass="danger" action="Delete the collection" act={async () => {
    await api("DELETE", `/collections/${collection.id}`, { query: { baseUpdatedAt: new Date(collection.updatedAt).toISOString() } });
    location.assign("/library");
  }}>
    {collection.itemCount
      ? <p>It still holds {count(collection.itemCount, "item")}. Move or delete them first.</p>
      : <p>The collection is empty.{links > 0 && ` Its ${count(links, "token or read link", "tokens and read links")} stop working.`} This cannot be undone. {BACKUPS}</p>}
  </Confirm>
);

/** Lets somebody without an account read one collection. */
export function ReadLinks({ collection, first }: { collection: CollectionDetail; first: Token[] }) {
  const id = useId();
  const [links, setLinks] = useState(first);
  const [made, setMade] = useState<{ id: string; address: string } | null>(null);
  const [title, focusTitle] = useFocusAfter<HTMLHeadingElement>();
  const [name, setName] = useState("");
  const [days, setDays] = useState(LIMITS.tokenDaysDefault);
  const { busy, error, run } = useWork();
  return (
    <section className="panel" aria-labelledby={`${id}h`}>
      <h2 id={`${id}h`} ref={title} tabIndex={-1}>Read links</h2>
      <p className="muted">Whoever has the link can read and install the current files of this collection, without an account. They never see old versions.</p>
      {made && <Secret secret={made.address} label="Read link"><p>Send it only to the people who may read the collection.</p></Secret>}
      <Form busy={busy} className="row" onSubmit={() => {
        void run(async () => {
          const answer = await api<{ token: Token; secret: string }>("POST", "/tokens", { json: { name, role: "read_link", scope: "collection", collectionId: collection.id, expiresInDays: days }, unclear: UNCLEAR_TOKEN });
          // The part after # stays in the browser, so no server log has it
          setMade({ id: answer.token.id, address: `${location.origin}/share#${answer.secret}` });
          setLinks((old) => [answer.token, ...old]);
          setName("");
        });
      }}>
        <div className="grow"><label htmlFor={`${id}n`}>For whom</label><input id={`${id}n`} value={name} onChange={(e) => setName(e.target.value)} required maxLength={LIMITS.nameCharacters} placeholder="Design team" /></div>
        <div><label htmlFor={`${id}d`}>For how long</label><select id={`${id}d`} value={days} onChange={(e) => setDays(Number(e.target.value))}>{[1, 7, 30, 90, 365].map((n) => <option key={n} value={n}>{count(n, "day")}</option>)}</select></div>
        <button type="submit">Make a read link</button>
      </Form>
      {error && <Notice tone="error">{error}</Notice>}
      {links.length > 0 && (
        <ul className="list">
          {links.map((t) => (
            <li key={t.id}>
              <div><Name>{t.name}</Name> <span className="muted small">until {day(t.expiresAt)}</span></div>
              <Confirm title={`Revoke the link for ${t.name}?`} open={<>Revoke<span className="sr"> {visible(t.name)}</span></>} openClass="quiet small" action="Revoke" act={async () => {
                await api("DELETE", `/tokens/${t.id}`);
                setMade((old) => (old?.id === t.id ? null : old));
                setLinks((old) => old.filter((o) => o.id !== t.id));
                focusTitle();
              }}>
                <p>The link stops working at once, for everyone who has it.</p>
              </Confirm>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
