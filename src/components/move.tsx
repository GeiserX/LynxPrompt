"use client";

import { useId, useState } from "react";
import { api } from "@/lib/api";
import { count } from "@/lib/format";
import type { ItemSummary } from "@/lib/types";
import { Reviewed } from "./reviewed";
import { Name } from "./text";

export type MoveTarget = { id: string; name: string; public: boolean };

/** Moves items to another collection. For a public one, everything that everyone will see comes first. */
export function Move({ items, places, close }: { items: ItemSummary[]; places: MoveTarget[]; close: () => void }) {
  const id = useId();
  const open = places.filter((p) => items.some((item) => item.collectionId !== p.id));
  const [to, setTo] = useState(open[0]?.id ?? "");
  // What lies there already stays where it is
  const going = items.filter((item) => item.collectionId !== to);
  if (!open.length) return <><p>There is no other collection yet. Make one in the library first.</p><div className="actions"><button type="button" onClick={close}>Close</button></div></>;
  return (
    <Reviewed
      close={close} about={to} action={`Move to ${open.find((p) => p.id === to)?.name ?? ""}`}
      heading={(itemId) => { const item = items.find((i) => i.id === itemId); return item && <a href={`/c/${item.collectionId}/${item.id}`} target="_blank"><Name>{item.name}</Name></a>; }}
      act={async (publicReviewed) => {
        await api("POST", "/items/move", { json: { items: going.map((i) => ({ itemId: i.id, baseVersion: i.version, baseCollectionId: i.collectionId })), toCollectionId: to, publicReviewed } });
        location.assign(items.length === 1 ? `/c/${to}/${items[0].id}` : `/c/${to}`);
      }}
    >
      <label htmlFor={`${id}to`}>To</label>
      <select id={`${id}to`} value={to} onChange={(e) => setTo(e.target.value)}>
        {open.map((p) => <option key={p.id} value={p.id}>{p.name}{p.public ? " (public)" : ""}</option>)}
      </select>
      {going.length < items.length && <p className="hint">{count(items.length - going.length, "item")} of the selection {items.length - going.length === 1 ? "is" : "are"} there already.</p>}
    </Reviewed>
  );
}
