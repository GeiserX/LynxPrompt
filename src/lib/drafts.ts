import type { FileContent } from "../../packages/core/src/paths";
import type { Found } from "./files";

// Drafts stay in this browser, in IndexedDB. They hold the texts of a person,
// so signing out throws them away.

export type EditDraft = { savedAt: number; baseVersion: number; files: FileContent[] };
export type NewDraft = { savedAt: number; items: Found[] };

const NAME = "lynxprompt-drafts";

function open(): Promise<IDBDatabase> {
  return new Promise((done, failed) => {
    const request = indexedDB.open(NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore("drafts");
    request.onsuccess = () => {
      // Another tab signs out
      request.result.onversionchange = () => request.result.close();
      done(request.result);
    };
    request.onerror = () => failed(request.error);
  });
}

async function run<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((done, failed) => {
      const transaction = db.transaction("drafts", mode);
      const request = work(transaction.objectStore("drafts"));
      transaction.oncomplete = () => done(request.result);
      transaction.onerror = transaction.onabort = () => failed(transaction.error);
    });
  } finally {
    db.close();
  }
}

/** A browser without storage has no drafts, and everything else works. */
export const readDraft = <T>(key: string): Promise<T | undefined> => run<T | undefined>("readonly", (s) => s.get(key)).catch(() => undefined);
/** Whether the draft was kept. */
export const keepDraft = (key: string, draft: EditDraft | NewDraft): Promise<boolean> => run("readwrite", (s) => s.put(draft, key)).then(() => true, () => false);
export const dropDraft = (key: string): Promise<void> => run("readwrite", (s) => s.delete(key)).catch(() => undefined);
export const dropAllDrafts = (): Promise<void> => run("readwrite", (s) => s.clear()).catch(() => undefined);

export const editKey = (accountId: string, itemId: string) => `edit ${accountId} ${itemId}`;
export const NEW = "new";
