import { LIMITS } from "../../packages/core/src/limits";
import type { FileContent } from "../../packages/core/src/paths";
import type { Found } from "./files";

// Drafts stay in this browser, in IndexedDB. Each editing session has one of its
// own, so two tabs never write over each other. They hold the texts of a person:
// they go away with the sign-out, and when somebody else signs in.

export type EditDraft = { savedAt: number; baseVersion: number; files: FileContent[]; note: string };
/** Files that wait for a sign-in. `open` marks one that was written here, not dropped. */
export type NewDraft = { savedAt: number; items: (Found & { open?: boolean })[] };
/** `rev` changes with every write, so a tab sees that another one wrote. */
type Row = (EditDraft | NewDraft) & { rev: string };

const NAME = "lynxprompt-drafts";
/** Long enough for a mail link. Whoever comes later adds the files again. */
export const NEW_MINUTES = LIMITS.mailLinkMinutes + 5;

/** Works without https too, where `randomUUID` is missing. */
const random = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), (byte) => byte.toString(16).padStart(2, "0")).join("");

function open(): Promise<IDBDatabase> {
  return new Promise((done, failed) => {
    const request = indexedDB.open(NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore("drafts");
    request.onsuccess = () => {
      request.result.onversionchange = () => request.result.close();
      done(request.result);
    };
    request.onerror = () => failed(request.error);
  });
}

/** One transaction. `work` may ask again inside its own requests, and hands its result to `give`. */
async function within<T>(mode: IDBTransactionMode, first: T, work: (store: IDBObjectStore, give: (result: T) => void) => void): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((done, failed) => {
      let result = first;
      const transaction = db.transaction("drafts", mode);
      work(transaction.objectStore("drafts"), (value) => { result = value; });
      transaction.oncomplete = () => done(result);
      transaction.onerror = transaction.onabort = () => failed(transaction.error);
    });
  } finally {
    db.close();
  }
}

// ---- the end of a session

let closed = false;
const tabs = () => (typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel(NAME));
// After a sign-out in any tab, no tab writes a draft any more
if (typeof window !== "undefined") tabs()?.addEventListener("message", () => { closed = true; });

/** Only after a sign-out that has worked. A draft that still waits to be written stays out. */
export async function forgetDrafts(): Promise<void> {
  closed = true;
  const channel = tabs();
  channel?.postMessage("signed out");
  channel?.close();
  await within("readwrite", undefined, (store) => { store.clear(); }).catch(() => undefined);
}

export const countDrafts = (): Promise<number> =>
  within<number>("readonly", 0, (store, give) => { const all = store.count(IDBKeyRange.bound("edit ", "edit!")); all.onsuccess = () => give(all.result); }).catch(() => 0);

/** Drops what another account left here, and files whose sign-in never came. */
export const tidyDrafts = (account: string | null): Promise<void> =>
  within("readwrite", undefined, (store) => {
    const cursor = store.openCursor();
    cursor.onsuccess = () => {
      const at = cursor.result;
      if (!at) return;
      const [kind, owner] = String(at.key).split(" ");
      if (kind === "edit" ? account !== null && owner !== account : isOver(at.value)) at.delete();
      at.continue();
    };
  }).catch(() => undefined);
const isOver = ({ savedAt }: { savedAt?: number }) => !savedAt || Math.abs(Date.now() - savedAt) > NEW_MINUTES * 60_000;

// ---- edits

export type OtherDraft = { id: string; rev: string; savedAt: number };

/** The draft of one editing session: of this tab and this item, for one account. */
export class Session {
  private id: string;
  /** The last state that this tab wrote or read. */
  private rev: string | null = null;
  private readonly start: string;
  /** One write after the other, so that this tab never takes itself for another one. */
  private last: Promise<unknown> = Promise.resolve();

  constructor(account: string, private readonly item: string) {
    this.start = `edit ${account} ${item} `;
    this.id = this.remembered() ?? random();
  }
  // A reload of the tab finds its own draft again
  private remembered(): string | null {
    try { return sessionStorage.getItem(`draft ${this.item}`); } catch { return null; }
  }
  use(id: string): void {
    this.id = id;
    this.rev = null;
    try { sessionStorage.setItem(`draft ${this.item}`, id); } catch { /* This tab finds it among the others then */ }
  }

  private rows(): Promise<[string, EditDraft & Row][]> {
    return within<[string, EditDraft & Row][]>("readonly", [], (store, give) => {
      const out: [string, EditDraft & Row][] = [];
      const cursor = store.openCursor(IDBKeyRange.bound(this.start, `${this.start}\uffff`));
      cursor.onsuccess = () => {
        if (!cursor.result) return give(out);
        out.push([String(cursor.result.key).slice(this.start.length), cursor.result.value]);
        cursor.result.continue();
      };
    }).catch(() => []);
  }
  /** The draft that this tab wrote before it was loaded again. */
  async read(): Promise<EditDraft | null> {
    const mine = (await this.rows()).find(([id]) => id === this.id)?.[1] ?? null;
    this.rev = mine?.rev ?? null;
    return mine;
  }
  /** What other tabs wrote or left, the newest first. */
  async others(): Promise<OtherDraft[]> {
    const others = (await this.rows()).filter(([id]) => id !== this.id).map(([id, { rev, savedAt }]) => ({ id, rev, savedAt }));
    return others.sort((a, b) => b.savedAt - a.savedAt);
  }

  /** Whether the draft was kept. What another tab wrote since stays, and this one goes on under its own name. */
  keep(draft: EditDraft): Promise<boolean> {
    const kept = this.last.then(() => this.write(draft));
    this.last = kept;
    return kept;
  }
  private async write(draft: EditDraft): Promise<boolean> {
    if (closed) return false;
    const rev = random();
    const fresh = random();
    try {
      const id = await within("readwrite", this.id, (store, give) => {
        const known = store.get(this.start + this.id);
        known.onsuccess = () => {
          const theirs = known.result && known.result.rev !== this.rev;
          give(theirs ? fresh : this.id);
          store.put({ ...draft, rev }, this.start + (theirs ? fresh : this.id));
        };
      });
      this.use(id);
      this.rev = rev;
      return true;
    } catch {
      return false;
    }
  }

  /** Drops the state that this tab knows, and nothing newer. */
  async drop(): Promise<void> {
    await this.last;
    if (this.rev !== null) await this.dropOther({ id: this.id, rev: this.rev });
  }
  dropOther = ({ id, rev }: Omit<OtherDraft, "savedAt">): Promise<void> =>
    within("readwrite", undefined, (store) => {
      const known = store.get(this.start + id);
      known.onsuccess = () => { if (known.result?.rev === rev) store.delete(this.start + id); };
    }).catch(() => undefined);
}

/** For an item that is gone. */
export const dropDraftsOf = (account: string, item: string): Promise<void> =>
  within("readwrite", undefined, (store) => { store.delete(IDBKeyRange.bound(`edit ${account} ${item} `, `edit ${account} ${item} \uffff`)); }).catch(() => undefined);

// ---- files that wait for a sign-in

/** Keeps them under a name that only the address after the sign-in has. Null when the browser keeps nothing. */
export async function keepForSignIn(items: NewDraft["items"]): Promise<string | null> {
  const name = random();
  return within("readwrite", undefined, (store) => { store.put({ savedAt: Date.now(), items, rev: random() }, `new ${name}`); }).then(() => name, () => null);
}
/** Hands them out once. */
export const takeAfterSignIn = (name: string): Promise<NewDraft | null> =>
  within<NewDraft | null>("readwrite", null, (store, give) => {
    const kept = store.get(`new ${name}`);
    kept.onsuccess = () => {
      store.delete(`new ${name}`);
      if (kept.result && !isOver(kept.result)) give(kept.result);
    };
  }).catch(() => null);
