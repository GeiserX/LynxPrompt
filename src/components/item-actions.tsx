"use client";

import { useId, useState } from "react";
import { LIMITS } from "../../packages/core/src/limits";
import { api } from "@/lib/api";
import { count } from "@/lib/format";
import type { ItemDetail } from "@/lib/types";
import { Confirm, Dialog, useWork } from "./controls";
import { Move, type MoveTarget } from "./move";
import { Reviewed } from "./reviewed";
import { Notice } from "./text";

const base = (item: ItemDetail) => ({ baseVersion: item.version, baseCollectionId: item.collectionId });
const page = (item: ItemDetail) => `/c/${item.collectionId}/${item.id}`;

export function EditItem({ item }: { item: ItemDetail }) {
  return (
    <Dialog title="Edit details" open="Edit details">
      {(close) => <Fields item={item} close={close} />}
    </Dialog>
  );
}

function Fields({ item, close }: { item: ItemDetail; close: () => void }) {
  const id = useId();
  const [name, setName] = useState(item.name);
  const [about, setAbout] = useState(item.description ?? "");
  const [folder, setFolder] = useState(item.repositoryPath ?? "");
  const { busy, error, run } = useWork();
  return (
    <form onSubmit={(event) => {
      event.preventDefault();
      void run(async () => {
        await api("PATCH", `/items/${item.id}`, { json: { baseUpdatedAt: item.updatedAt, name, description: about.trim() || null, ...(item.kind === "skill" ? {} : { repositoryPath: folder.trim() || null }) } });
        location.assign(page(item));
      });
    }}>
      <div className="stack">
        <div><label htmlFor={`${id}n`}>Name in the library</label><input id={`${id}n`} value={name} onChange={(e) => setName(e.target.value)} required maxLength={LIMITS.nameCharacters} /></div>
        <div><label htmlFor={`${id}a`}>Description <span className="hint">optional</span></label><textarea id={`${id}a`} rows={4} value={about} onChange={(e) => setAbout(e.target.value)} maxLength={LIMITS.descriptionCharacters} /></div>
        {item.kind !== "skill" && (
          <div>
            <label htmlFor={`${id}f`}>Folder in the repository <span className="hint">optional</span></label>
            <input id={`${id}f`} className="mono" value={folder} onChange={(e) => setFolder(e.target.value)} placeholder="packages/web" spellCheck={false} />
            <p className="hint">Where the file goes when it is installed. Empty means the top folder. Others never see it.</p>
          </div>
        )}
        {item.kind === "skill" && <p className="hint">This changes the library only. Agents read the name and description in SKILL.md.</p>}
      </div>
      {error && <Notice tone="error">{error}</Notice>}
      <div className="actions"><button type="submit" className="primary" disabled={busy}>Save</button><button type="button" className="quiet" onClick={close}>Cancel</button></div>
    </form>
  );
}

export const MoveItem = ({ item, places }: { item: ItemDetail; places: MoveTarget[] }) => (
  <Dialog title={`Move ${item.name}`} open="Move" wide>{(close) => <Move items={[item]} places={places} close={close} />}</Dialog>
);

/** `versions` is the number of versions that are kept, not the number of the newest one. */
export const DeleteItem = ({ item, versions }: { item: ItemDetail; versions: string }) => (
  <Confirm title={`Delete ${item.name}?`} open="Delete" openClass="danger" action="Delete the item" act={async () => {
    await api("DELETE", `/items/${item.id}`, { query: { baseVersion: String(item.version), baseCollectionId: item.collectionId } });
    location.assign(`/c/${item.collectionId}`);
  }}>
    <p>This deletes {count(item.fileCount, "file")} and {versions}. Nobody can bring them back. Copies that were installed on a computer stay there.</p>
  </Confirm>
);

export const Restore = ({ item, number }: { item: ItemDetail; number: number }) => (
  <Dialog title={`Restore version ${number}`} open="Restore" openClass="quiet small" wide>
    {(close) => (
      <Reviewed close={close} action={`Restore version ${number}`} act={async (publicReviewed) => {
        const { created } = await api<{ created: boolean }>("POST", `/items/${item.id}/versions/${number}/restore`, { json: { ...base(item), note: `Restored from version ${number}`, publicReviewed } });
        location.assign(`${page(item)}?${created ? "restored" : "same"}=${number}`);
      }}>
        <p>The files of version {number} become version {item.version + 1}. Version {item.version} and all others stay in the history.</p>
      </Reviewed>
    )}
  </Dialog>
);

export const DeleteVersion = ({ item, number }: { item: ItemDetail; number: number }) => (
  <Confirm title={`Delete version ${number}?`} open="Delete" openClass="quiet small" action={`Delete version ${number}`} act={async () => {
    await api("DELETE", `/items/${item.id}/versions/${number}`, { query: { baseVersion: String(item.version) } });
    location.reload();
  }}>
    <p>Its files and its note go, and nobody can bring them back. The other versions keep their numbers.</p>
  </Confirm>
);
