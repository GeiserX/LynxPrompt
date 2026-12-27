"use client";

import { useId, useState } from "react";
import { LIMITS } from "../../packages/core/src/limits";
import { api } from "@/lib/api";
import { dropDraftsOf } from "@/lib/drafts";
import { count } from "@/lib/format";
import type { ItemDetail } from "@/lib/types";
import { Confirm, Dialog, Form, useWork } from "./controls";
import { Limit } from "./limit";
import { Move, type MoveTarget } from "./move";
import { Reviewed } from "./reviewed";
import { BACKUPS, Notice } from "./text";

const base = (item: ItemDetail) => ({ baseVersion: item.version, baseCollectionId: item.collectionId });
const page = (item: ItemDetail) => `/c/${item.collectionId}/${item.id}`;

/** `visibility` is the one that the person saw here: a text for one person is not saved where everyone reads it by now. */
export function EditItem({ item, visibility }: { item: ItemDetail; visibility: string }) {
  return (
    <Dialog title="Edit details" open="Edit details">
      {(close) => <Fields item={item} visibility={visibility} close={close} />}
    </Dialog>
  );
}

function Fields({ item, visibility, close }: { item: ItemDetail; visibility: string; close: () => void }) {
  const id = useId();
  const [name, setName] = useState(item.name);
  const [about, setAbout] = useState(item.description ?? "");
  // Nobody said it, the top folder, or a folder of its own: three different things for a client
  const was = item.repositoryPath ?? null;
  const [where, setWhere] = useState<"unknown" | "top" | "folder">(was === null ? "unknown" : was === "" ? "top" : "folder");
  const [folder, setFolder] = useState(was ?? "");
  const place = where === "unknown" ? null : where === "top" ? "" : folder.trim().normalize("NFC");
  const { busy, error, run } = useWork();
  return (
    <Form busy={busy} texts={{ "The name": name, "The description": about, "The folder": place }} onSubmit={() => {
      void run(async () => {
        await api("PATCH", `/items/${item.id}`, { json: { baseUpdatedAt: item.updatedAt, baseVisibility: visibility, name, description: about.trim() || null, ...(item.kind === "skill" || place === was ? {} : { repositoryPath: place }) } });
        location.assign(page(item));
      });
    }}>
      <div className="stack">
        <div><label htmlFor={`${id}n`}>Name in the library</label><input id={`${id}n`} value={name} onChange={(e) => setName(e.target.value)} required /><Limit of={name} max={LIMITS.nameCharacters} /></div>
        <div><label htmlFor={`${id}a`}>Description <span className="hint">optional</span></label><textarea id={`${id}a`} rows={4} value={about} onChange={(e) => setAbout(e.target.value)} /><Limit of={about} max={LIMITS.descriptionCharacters} /></div>
        {item.kind !== "skill" && (
          <div>
            <label htmlFor={`${id}w`}>Where it goes in a repository</label>
            <select id={`${id}w`} value={where} onChange={(e) => setWhere(e.target.value as typeof where)}>
              <option value="unknown">Not set, the CLI suggests a place</option>
              <option value="top">The top folder</option>
              <option value="folder">This folder</option>
            </select>
            {where === "folder" && <input className="mono" aria-label="Folder in the repository" value={folder} onChange={(e) => setFolder(e.target.value)} placeholder="packages/web" spellCheck={false} required pattern=".*\S.*" title="A folder, such as packages/web. For the top folder, choose it in the list above" />}
            <p className="hint">Others never see it.</p>
          </div>
        )}
        {item.kind === "skill" && <p className="hint">This changes the library only. Agents read the name and description in SKILL.md.</p>}
      </div>
      {error && <Notice tone="error">{error}</Notice>}
      <div className="actions"><button type="submit" className="primary">Save</button><button type="button" onClick={close}>Cancel</button></div>
    </Form>
  );
}

export const MoveItem = ({ item, places }: { item: ItemDetail; places: MoveTarget[] }) => (
  <Dialog title={`Move ${item.name}`} open="Move" wide>{(close) => <Move items={[item]} places={places} close={close} />}</Dialog>
);

/** `versions` is the number of versions that are kept, not the number of the newest one. */
export const DeleteItem = ({ item, versions, accountId, readers }: { item: ItemDetail; versions: string; accountId: string; /** Who can read it now, besides the owner. */ readers?: "everyone" | "everyone with a read link" }) => (
  <Confirm title={`Delete ${item.name}?`} open="Delete" openClass="danger" action="Delete the item" act={async () => {
    await api("DELETE", `/items/${item.id}`, { query: { baseVersion: String(item.version), baseCollectionId: item.collectionId } });
    await dropDraftsOf(accountId, item.id);
    location.assign(`/c/${item.collectionId}?deleted=1`);
  }}>
    <p>This deletes {count(item.fileCount, "file")} and {versions}{readers && `, also for ${readers}`}. This cannot be undone. If you may need it again, download the zip first{item.version > 1 && ", or export all versions in the settings"}. Copies that were installed on a computer stay there.</p>
    <p>{BACKUPS}</p>
  </Confirm>
);

export const Restore = ({ item, number }: { item: ItemDetail; number: number }) => (
  <Dialog title={`Restore version ${number}`} open={<>Restore<span className="sr"> version {number}</span></>} openClass="small" wide>
    {(close) => (
      <Reviewed close={close} action={`Restore version ${number}`} act={async (seen) => {
        const { created, item: now } = await api<{ created: boolean; item: ItemDetail }>("POST", `/items/${item.id}/versions/${number}/restore`, { json: { ...base(item), note: `Restored from version ${number}`, publicReviewed: seen !== null } });
        location.assign(`${page(item)}?${created ? `restored=${number}&as` : "same"}=${now.version}`);
      }}>
        <p>The files of version {number} become version {item.version + 1}. Version {item.version} and all others stay in the history.</p>
      </Reviewed>
    )}
  </Dialog>
);

export const DeleteVersion = ({ item, number }: { item: ItemDetail; number: number }) => (
  <Confirm title={`Delete version ${number}?`} open={<>Delete<span className="sr"> version {number}</span></>} openClass="small" action={`Delete version ${number}`} act={async () => {
    await api("DELETE", `/items/${item.id}/versions/${number}`, { query: { baseVersion: String(item.version) } });
    location.reload();
  }}>
    <p>Its files and its note are deleted. This cannot be undone. The other versions keep their numbers.</p>
    <p>{BACKUPS}</p>
  </Confirm>
);
