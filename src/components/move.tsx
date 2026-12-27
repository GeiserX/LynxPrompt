"use client";

import { useId, useState } from "react";
import { LIMITS } from "../../packages/core/src/limits";
import { api } from "@/lib/api";
import { count, minute } from "@/lib/format";
import { visible } from "@/lib/hidden";
import type { CollectionDetail, CollectionSummary, ItemSummary } from "@/lib/types";
import { SameName } from "./collection-forms";
import { Limit } from "./limit";
import { stateOf } from "./review";
import { Reviewed } from "./reviewed";

/** `shared`: a read link opens it. `hidden`: it is marked public, but others cannot see it while the account cannot publish. */
export type MoveTarget = { id: string; name: string; public: boolean; shared?: boolean; hidden?: boolean; items?: number; createdAt?: Date | string };
export const placeOf = (c: CollectionSummary): MoveTarget => ({ id: c.id, name: c.name, public: c.visibility === "public", items: c.itemCount, createdAt: c.createdAt });
/** A collection in a list to choose from, with who else can read it. */
const choiceOf = (p: MoveTarget) => visible(p.name) + (p.public ? " (public)" : p.shared ? " (has a read link)" : "");
/** The same. Two collections can have one name: then the rest tells them apart, and a number does when the rest is equal too. */
export function labelOf(place: MoveTarget, all: MoveTarget[]): string {
  const same = all.filter((p) => p.name === place.name);
  if (same.length < 2) return choiceOf(place);
  const long = (p: MoveTarget) => [choiceOf(p), p.items !== undefined && count(p.items, "item"), p.createdAt && `created ${minute(p.createdAt)}`].filter(Boolean).join(", ");
  const time = (p: MoveTarget) => new Date(p.createdAt ?? 0).getTime();
  const equal = same.filter((p) => long(p) === long(place)).sort((a, b) => time(a) - time(b));
  return long(place) + (equal.length > 1 ? ` (${equal.findIndex((p) => p.id === place.id) + 1} of ${equal.length}, oldest first)` : "");
}

/** The choice of a collection that does not exist yet, as on the page for new items. */
const NEW_PLACE = "+";

/** Moves items to another collection, also to one that it makes. For a public one, everything that everyone will see comes first. */
export function Move({ items, places, close }: { items: ItemSummary[]; places: MoveTarget[]; close: () => void }) {
  const id = useId();
  const [made, setMade] = useState<MoveTarget[]>([]);
  const all = [...places, ...made];
  const open = all.filter((p) => items.some((item) => item.collectionId !== p.id));
  const [to, setTo] = useState(open[0]?.id ?? NEW_PLACE);
  const [name, setName] = useState("");
  const fresh = to === NEW_PLACE;
  // What lies there already stays where it is
  const going = items.filter((item) => item.collectionId !== to);
  const target = open.find((p) => p.id === to);
  const them = going.length === 1 ? "it" : "them";
  const from = all.filter((p) => going.some((item) => item.collectionId === p.id));
  const [wasPublic, wasShared] = [from.some((p) => p.public && !p.hidden), from.some((p) => p.shared)];
  // Others can lose it only when not everyone can read it there
  const loses = !target?.public && (wasPublic || wasShared);
  async function make(): Promise<string> {
    const created = await api<CollectionDetail>("POST", "/collections", { json: { name }, unclear: "The server's answer got lost, so it is not clear whether the collection was created. Nothing was moved. Check your library before you try again." });
    // When the move fails, the next try goes there and makes no second one
    setMade((old) => [...old, placeOf(created)]);
    setTo(created.id);
    return created.id;
  }
  return (
    <Reviewed
      close={close} about={to} action={fresh ? "Create it and move" : `Move to ${visible(target?.name ?? "")}`} texts={fresh ? { "The name of the collection": name } : undefined}
      href={(itemId) => { const item = items.find((i) => i.id === itemId); return item && `/c/${item.collectionId}/${item.id}`; }}
      act={async (seen) => {
        const place = fresh ? await make() : to;
        await api("POST", "/items/move", { json: { items: going.map((i) => ({ itemId: i.id, baseVersion: i.version, baseCollectionId: i.collectionId })), toCollectionId: place, ...(seen ? { reviewed: seen.map(stateOf) } : {}) } });
        location.assign(items.length === 1 ? `/c/${place}/${items[0].id}` : `/c/${place}`);
      }}
    >
      <label htmlFor={`${id}to`}>To</label>
      <select id={`${id}to`} value={to} onChange={(e) => setTo(e.target.value)}>
        {open.map((p) => <option key={p.id} value={p.id}>{labelOf(p, all)}</option>)}
        <option value={NEW_PLACE}>A new collection…</option>
      </select>
      {fresh && <div><label htmlFor={`${id}name`}>Name of the collection</label><input id={`${id}name`} value={name} onChange={(e) => setName(e.target.value)} required /><Limit of={name} max={LIMITS.nameCharacters} /><SameName name={name} names={all.map((p) => p.name)} /></div>}
      {going.length < items.length && <p className="hint">{count(items.length - going.length, "item")} of the selection {items.length - going.length === 1 ? "is" : "are"} already there.</p>}
      {loses && <p>{wasPublic ? "Everyone" : "Everyone with a read link"} can read {going.length === 1 || from.length === 1 ? them : "some of them"} now. After the move, only you{target?.shared ? " and people with a read link to the new collection" : ""} can.</p>}
      {!loses && target?.shared && !target.public && <p>After the move, everyone with a read link to the new collection can read {them}.</p>}
    </Reviewed>
  );
}
