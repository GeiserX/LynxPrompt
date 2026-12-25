"use client";

import { useRef, useState } from "react";
import { api } from "@/lib/api";
import { count } from "@/lib/format";
import { visible } from "@/lib/hidden";
import type { ItemSummary, Listed } from "@/lib/types";
import { Dialog, useWork } from "./controls";
import { ItemRow } from "./list";
import { Move, type MoveTarget } from "./move";
import { Notice } from "./text";

type Props = { first: Listed<ItemSummary>; query: Record<string, string>; now: number; places: MoveTarget[]; names: boolean };

/** The items of a person: more of them on request, and several at once into another collection. */
export function LibraryList({ first, query, now, places, names }: Props) {
  const [items, setItems] = useState(first.data);
  const [cursor, setCursor] = useState(first.nextCursor);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const { busy, error, run } = useWork();
  const all = useRef<HTMLInputElement>(null);
  const more = () => run(async () => {
    const next = await api<Listed<ItemSummary>>("GET", "/items", { query: { ...query, limit: "100", cursor: cursor! } });
    // One that changed meanwhile can come twice
    setItems((old) => [...old, ...next.data.filter((item) => !old.some((o) => o.id === item.id))]);
    setCursor(next.nextCursor);
  });
  const pick = (id: string, on: boolean) => setPicked((old) => { const next = new Set(old); if (on) next.add(id); else next.delete(id); return next; });
  const chosen = items.filter((item) => picked.has(item.id));
  const every = chosen.length === items.length;
  const nameOf = new Map(places.map((p) => [p.id, p.name]));
  return (
    <>
      <label className="check"><input ref={all} type="checkbox" checked={every} onChange={() => setPicked(every ? new Set() : new Set(items.map((i) => i.id)))} /> {every ? "All shown items are selected" : `Select all ${items.length} shown`}</label>
      <ul className="list pick">
        {items.map((item) => (
          <ItemRow key={item.id} item={item} now={now} from={names ? nameOf.get(item.collectionId) : undefined}>
            <input type="checkbox" aria-label={`Select ${visible(item.name)}`} checked={picked.has(item.id)} onChange={(e) => pick(item.id, e.target.checked)} />
          </ItemRow>
        ))}
      </ul>
      {error && <Notice tone="error">{error}</Notice>}
      {cursor && <p className="more"><button type="button" onClick={more} disabled={busy}>{busy ? "Loading…" : "Show more"}</button></p>}
      {chosen.length > 0 && (
        <div className="bar" role="region" aria-label="Selected items">
          <span className="grow" role="status">{count(chosen.length, "item")} selected</span>
          <Dialog title={`Move ${count(chosen.length, "item")}`} open="Move…" openClass="primary" wide>
            {(close) => <Move items={chosen} places={places} close={close} />}
          </Dialog>
          <button type="button" className="quiet" onClick={() => { setPicked(new Set()); all.current?.focus(); }}>Clear</button>
        </div>
      )}
    </>
  );
}
