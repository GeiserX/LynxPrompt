"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { LIMITS } from "../../packages/core/src/limits";
import { api, apiAll, Refusal, textOf } from "@/lib/api";
import { ago, count, day } from "@/lib/format";
import { visible } from "@/lib/hidden";
import type { CollectionDetail, ItemSummary, Review, Token } from "@/lib/types";
import { Confirm, ConfirmBody, Days, Dialog, Form, useFocusAfter, useWork } from "./controls";
import { BeforePublic, Looked, NoSecret, ReviewItem, SecretTexts, stateOf } from "./review";
import { Limit } from "./limit";
import { Secret, UNCLEAR_TOKEN } from "./settings";
import { BACKUPS, Name, Notice, Shown } from "./text";

export const Publish = ({ collection }: { collection: CollectionDetail }) => (
  <Dialog title={`Publish ${collection.name}`} open="Publish…" wide>{(close) => <PublishForm collection={collection} close={close} />}</Dialog>
);

/** The collection as it is now. The page can be older than what somebody did in another tab, or further down on it. */
const present = (id: string) => api<CollectionDetail>("GET", `/collections/${id}`);
const OUTDATED = ["review_outdated", "changed_since_read"];

function PublishForm({ collection: { id, itemCount }, close }: { collection: CollectionDetail; close: () => void }) {
  const [now, setNow] = useState<CollectionDetail | null>(null);
  const [found, setFound] = useState<Review[]>([]);
  const [state, setState] = useState<"reading" | "ready" | "failed" | "public">("reading");
  const status = useRef<HTMLParagraphElement>(null);
  /** Which reading this is. A new one starts when something changed meanwhile. */
  const [round, setRound] = useState(0);
  const [seen, setSeen] = useState(false);
  const { busy, error, setError, run } = useWork();
  /** Somebody published it already. That can have been this person, when the answer got lost. */
  const goThere = useCallback(() => { setState("public"); location.assign(`/c/${id}?published=1`); }, [id]);
  const readAgain = () => { setSeen(false); setFound([]); setState("reading"); setRound((n) => n + 1); };
  useEffect(() => {
    let stopped = false;
    const read = async () => {
      const collection = await present(id);
      if (stopped) return;
      if (collection.visibility === "public") return goThere();
      setNow(collection);
      await apiAll<ItemSummary>("/items", { collection: id, sort: "name" }, {
        each: async (items) => {
          for (const item of items) {
            if (stopped) return;
            const review = await api<Review>("GET", `/items/${item.id}/review`);
            if (!stopped) setFound((old) => [...old.filter((o) => o.itemId !== item.id), review]);
          }
        },
      });
      if (!stopped) setState("ready");
    };
    read().catch((problem) => { if (!stopped) { setState("failed"); setError(textOf(problem)); } });
    return () => { stopped = true; };
  }, [id, round, setError, goThere]);
  return (
    <Form busy={busy} onSubmit={() => {
      void run(async () => {
        try {
          await api("POST", `/collections/${id}/publish`, { json: { baseUpdatedAt: now!.updatedAt, reviewed: found.map(stateOf) } });
          location.assign(`/c/${id}?published=1`);
        } catch (problem) {
          if (!(problem instanceof Refusal) || !OUTDATED.includes(problem.code)) throw problem;
          // What was looked at is out of date, also when nobody answers now. Only an answer says that nothing was published
          setSeen(false);
          const at = await present(id).catch((lost) => { setState("failed"); throw lost; });
          if (at.visibility === "public") return goThere();
          readAgain();
          throw new Refusal("review_outdated");
        }
      });
    }}>
      <BeforePublic links />
      <p>Everyone reads the name and description of the collection and of every item, and the current version of all files. Your name and email address, old versions, notes and repository folders stay private. What others copy stays with them, even after you make it private again.</p>
      {now && (
        <div className="panel">
          <h3>The collection: <Name>{now.name}</Name></h3>
          {now.description ? <p className="plain-text"><Shown>{now.description}</Shown></p> : <p className="muted">No description.</p>}
          <SecretTexts texts={{ "The name": now.name, "The description": now.description }} />
        </div>
      )}
      <p ref={status} tabIndex={-1} role="status" className="muted">{state === "public" ? "This collection is public already. Its page opens…" : state === "failed" ? "Not all files could be read, so you cannot publish them yet." : state === "reading" ? `Reading the files… ${found.length} of ${now?.itemCount ?? itemCount}` : `${count(found.length, "item")}. Look at each one, above all for passwords and private names.`}</p>
      {found.map((review) => <ReviewItem key={review.itemId} review={review} href={`/c/${id}/${review.itemId}`} />)}
      {state === "ready" && <NoSecret findings={found.flatMap((review) => review.findings)} />}
      <Looked checked={seen} disabled={state !== "ready"} set={setSeen} />
      {error && <Notice tone="error">{state !== "failed" ? error : <><p>{error}</p><p><button type="button" onClick={() => { setError(null); status.current?.focus(); readAgain(); }}>Try again</button></p></>}</Notice>}
      <div className="actions">
        <button type="submit" className="primary" disabled={!seen || state !== "ready"}>Publish for everyone</button>
        <button type="button" onClick={close}>Cancel</button>
      </div>
    </Form>
  );
}

type Present = { collection: CollectionDetail; tokens: Token[] };
/** Reads who can open the collection at the moment when the question opens. */
function usePresent(id: string) {
  const [now, setNow] = useState<Present | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    Promise.all([present(id), apiAll<Token>("/tokens", { live: "true" })]).then(
      ([collection, tokens]) => setNow({ collection, tokens: tokens.filter((t) => t.collectionId === id) }),
      (problem) => setError(textOf(problem))
    );
  }, [id]);
  return { now, wait: error ? <Notice tone="error">{error}</Notice> : <p role="status">Reading who can open it now…</p> };
}

export const Unpublish = ({ collection }: { collection: CollectionDetail }) => (
  <Dialog title={`Make ${collection.name} private?`} open="Make private">{(close) => <UnpublishForm id={collection.id} close={close} />}</Dialog>
);
function UnpublishForm({ id, close }: { id: string; close: () => void }) {
  const { now, wait } = usePresent(id);
  const links = now?.tokens.filter((t) => t.role === "read_link").length ?? 0;
  return (
    <ConfirmBody close={close} action="Make it private" danger={false} ready={now !== null} act={async () => {
      await api("POST", `/collections/${id}/unpublish`, { json: { baseUpdatedAt: now!.collection.updatedAt } });
      location.assign(`/c/${id}?private=1`);
    }}>
      {!now ? wait : (
        <>
          <p>{now.collection.visibility === "public" ? "Then only you and people with a read link can open it, and it leaves the public list." : "It is already private."} Copies that people already made stay with them.</p>
          {links > 0 && <p>{count(links, "read link")} to this collection still {links === 1 ? "works" : "work"}. To close {links === 1 ? "it" : "them"} too, revoke {links === 1 ? "it" : "them"} under Read links on this page.</p>}
        </>
      )}
    </ConfirmBody>
  );
}

export const DeleteCollection = ({ collection }: { collection: CollectionDetail }) => (
  <Dialog title={`Delete ${collection.name}?`} open="Delete" openClass="danger">{(close) => <DeleteForm id={collection.id} close={close} />}</Dialog>
);
function DeleteForm({ id, close }: { id: string; close: () => void }) {
  const { now, wait } = usePresent(id);
  const [items, links] = [now?.collection.itemCount ?? 0, now?.tokens.length ?? 0];
  return (
    <ConfirmBody close={close} action="Delete the collection" danger ready={now !== null && !items} act={async () => {
      await api("DELETE", `/collections/${id}`, { query: { baseUpdatedAt: new Date(now!.collection.updatedAt).toISOString() } });
      location.assign("/library");
    }}>
      {!now ? wait : items
        ? <p>It still holds {count(items, "item")}. Move or delete {items === 1 ? "it" : "them"} first.</p>
        : <p>The collection is empty.{links > 0 && ` Its ${count(links, "token or read link", "tokens and read links")} ${links === 1 ? "stops" : "stop"} working.`} This cannot be undone. {BACKUPS}</p>}
    </ConfirmBody>
  );
}

/** Lets somebody without an account read one collection. */
export function ReadLinks({ collection, first, now }: { collection: CollectionDetail; first: Token[]; now: number }) {
  const id = useId();
  const [links, setLinks] = useState(first);
  const [made, setMade] = useState<{ id: string; address: string } | null>(null);
  const [said, setSaid] = useState("");
  const [title, focusTitle] = useFocusAfter<HTMLHeadingElement>();
  const [name, setName] = useState("");
  const [days, setDays] = useState(LIMITS.tokenDaysDefault);
  const { busy, error, run } = useWork();
  return (
    <section className="panel" aria-labelledby={`${id}h`}>
      <h2 id={`${id}h`} ref={title} tabIndex={-1}>Read links</h2>
      <p className="muted">Whoever has the link can read and install the current files of this collection, without an account. They never see old versions.</p>
      {made && <Secret secret={made.address} label="Read link"><p>Send it only to the people who may read the collection.</p></Secret>}
      <Form busy={busy} className="row" texts={{ "The name": name }} onSubmit={() => {
        setSaid("");
        void run(async () => {
          const answer = await api<{ token: Token; secret: string }>("POST", "/tokens", { json: { name, role: "read_link", scope: "collection", collectionId: collection.id, expiresInDays: days }, unclear: UNCLEAR_TOKEN });
          // The part after # stays in the browser, so no server log has it
          setMade({ id: answer.token.id, address: `${location.origin}/share#${answer.secret}` });
          setLinks((old) => [answer.token, ...old]);
          setName("");
        });
      }}>
        <div className="grow"><label htmlFor={`${id}n`}>For whom</label><input id={`${id}n`} value={name} onChange={(e) => setName(e.target.value)} required placeholder="Design team" /><Limit of={name} max={LIMITS.nameCharacters} /></div>
        <div><label htmlFor={`${id}d`}>For how long</label><Days id={`${id}d`} value={days} set={setDays} /></div>
        <button type="submit">Create a read link</button>
      </Form>
      <p className="hint" role="status">{said}</p>
      {error && <Notice tone="error">{error}</Notice>}
      {links.length > 0 && (
        <ul className="list">
          {links.map((t) => (
            <li key={t.id}>
              <div><Name>{t.name}</Name> <span className="muted small"><span className="mono">…{t.lastFour}</span> until {day(t.expiresAt)}, {t.lastUsedAt ? `last used ${ago(t.lastUsedAt, now)}` : "not used yet"}</span></div>
              <Confirm title={`Revoke the link for ${t.name}?`} open={<>Revoke<span className="sr"> {visible(t.name)}</span></>} openClass="small" action="Revoke" act={async () => {
                await api("DELETE", `/tokens/${t.id}`);
                setMade((old) => (old?.id === t.id ? null : old));
                setLinks((old) => old.filter((o) => o.id !== t.id));
                setSaid(`The link for ${visible(t.name)} no longer works.`);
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
