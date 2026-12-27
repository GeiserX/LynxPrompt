"use client";

import { useId, useState } from "react";
import { LIMITS } from "../../packages/core/src/limits";
import { api } from "@/lib/api";
import type { CollectionDetail } from "@/lib/types";
import { Dialog, Form, useWork } from "./controls";
import { Limit } from "./limit";
import { Notice } from "./text";

/** Two collections can have one name. Nobody makes the second one without knowing it. */
export const SameName = ({ name, names }: { name: string; names: string[] }) =>
  names.includes(name.trim()) && <p className="hint" role="alert">You already have a collection with this name.</p>;

/** The texts of a collection. Personal keeps its name. */
function Fields({ from, names, close, action, save }: { from?: CollectionDetail; /** Those of the collections that there are. */ names?: string[]; close: () => void; action: string; save: (texts: Record<string, string | null>) => Promise<void> }) {
  const id = useId();
  const [name, setName] = useState(from?.name ?? "");
  const [about, setAbout] = useState(from?.description ?? "");
  const [root, setRoot] = useState(from?.repositoryRoot ?? "");
  const { busy, error, run } = useWork();
  const texts = { ...(from?.personal ? {} : { name }), description: about.trim() || null, repositoryRoot: root.trim() || null };
  return (
    <Form busy={busy} texts={{ "The name": from?.personal ? "" : name, "The description": about, "The repository": root }} onSubmit={() => run(() => save(texts))}>
      <div className="stack">
        {!from?.personal && <div><label htmlFor={`${id}n`}>Name</label><input id={`${id}n`} value={name} onChange={(e) => setName(e.target.value)} required /><Limit of={name} max={LIMITS.nameCharacters} />{names && <SameName name={name} names={names} />}</div>}
        <div><label htmlFor={`${id}a`}>Description <span className="hint">optional</span></label><textarea id={`${id}a`} rows={3} value={about} onChange={(e) => setAbout(e.target.value)} /><Limit of={about} max={LIMITS.descriptionCharacters} /></div>
        <div>
          <label htmlFor={`${id}r`}>Repository <span className="hint">optional</span></label>
          <input id={`${id}r`} value={root} onChange={(e) => setRoot(e.target.value)} placeholder="github.com/example/project" spellCheck={false} />
          <p className="hint">A note for you: which repository these files belong to. Others never see it.</p>
        </div>
      </div>
      {error && <Notice tone="error">{error}</Notice>}
      <div className="actions">
        <button type="submit" className="primary">{action}</button>
        <button type="button" onClick={close}>Cancel</button>
      </div>
    </Form>
  );
}

export const NewCollection = ({ names }: { names: string[] }) => (
  <Dialog title="New collection" open="New collection" openClass="small">
    {(close) => (
      <Fields names={names} close={close} action="Create collection" save={async (texts) => {
        const made = await api<CollectionDetail>("POST", "/collections", { json: texts, unclear: "The server's answer got lost, so it is not clear whether the collection was created. Check your library before you try again." });
        location.assign(`/c/${made.id}`);
      }} />
    )}
  </Dialog>
);

export const EditCollection = ({ collection }: { collection: CollectionDetail }) => (
  <Dialog title="Edit details" open="Edit details">
    {(close) => (
      <Fields from={collection} close={close} action="Save" save={async (texts) => {
        await api("PATCH", `/collections/${collection.id}`, { json: { ...texts, baseUpdatedAt: collection.updatedAt } });
        location.reload();
      }} />
    )}
  </Dialog>
);
