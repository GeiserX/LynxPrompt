import { LIMITS } from "../../packages/core/src/limits";
import type { FileContent } from "../../packages/core/src/paths";
import { NOTHING_LEFT, type Found, type Left } from "./files";

// What a person typed and has not saved stays in this browser, in IndexedDB:
//
// - It is written before anything else happens to it, and it counts as kept only
//   after it was read back.
// - It goes away only after a save that the server has confirmed, or when the
//   person throws it away.
// - It belongs to one account and one tab. Two tabs never write over each other,
//   and nothing is written for an account that is not signed in here any more.
//
// The rows of the store, by the first word of their key:
//   account                  the account whose drafts may lie here, "" for none
//   turn                     a new value whenever that was written, or a draft
//   edit <account> <about> <tab>   one draft. `about` is an item, or NEW
//   sent <account> <about> <tab>   what became of its parts while they were sent
//   new <name>               files that wait for one sign-in

export type EditDraft = { baseVersion: number; files: FileContent[]; note: string };
/** Files that wait for a sign-in. `open` marks one that was written here, not dropped. */
export type Waiting = (Found & { open?: boolean; typed?: { name?: string; description?: string } })[];
/** `rev` changes with every write, so a tab sees that another one wrote. */
type Row<T> = T & { rev: string; savedAt: number };
/** What is known about each part that went out: on its way, or saved. `place` is the collection. */
export type Sent = Record<string, { is: "sent" | "saved"; place: string }>;

const NAME = "lynxprompt-drafts";
/** The draft of the page for new items. No item has this id. */
export const NEW = "+";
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

// ---- between tabs

const MEMORY = "draft ";
const WAITS = "waits for a sign-in";
/** Session storage names items, so it is emptied with the drafts. */
function forgetTab(): void {
  try { for (const key of Object.keys(sessionStorage)) if (key.startsWith(MEMORY)) sessionStorage.removeItem(key); } catch { /* There is none */ }
}
const memory = {
  get: (key: string) => { try { return sessionStorage.getItem(key); } catch { return null; } },
  set: (key: string, value: string) => { try { sessionStorage.setItem(key, value); } catch { /* This tab finds it among the others then */ } },
  drop: (key: string) => { try { sessionStorage.removeItem(key); } catch { /* There is none */ } },
};

/** The key of the draft that changed, or ALL after a sign-out. */
const ALL = "*";
const channel = typeof window === "undefined" || typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel(NAME);
const listeners = new Set<(key: string) => void>();
const tell = (key: string) => channel?.postMessage(key);
channel?.addEventListener("message", ({ data }) => {
  if (data === ALL) { forgetTab(); memory.drop(WAITS); }
  for (const hear of listeners) hear(String(data));
});

// ---- the account

/** Who the store belongs to from now on. The new turn says so also when the name is the same as before. */
function claim(store: IDBObjectStore, account: string): void {
  store.put(account, "account");
  store.put(random(), "turn");
}

/** Every row of one kind that belongs to the account. */
const rowsOf = (kind: "edit" | "sent", account: string) => IDBKeyRange.bound(`${kind} ${account} `, `${kind} ${account} \uffff`);

/**
 * Only after the session of this account has ended. A draft that still waits to
 * be written stays out. Somebody else can have signed in here since: that took
 * the drafts of this account away already, and what is there now is not touched.
 * Without a marker nobody knows whose the rest is, so only its own drafts go.
 * It fails when the browser does not let go of them. Then it can run again.
 */
export async function forgetDrafts(account: string): Promise<void> {
  const own = await within("readwrite", false, (store, give) => {
    const marked = store.get("account");
    marked.onsuccess = () => {
      if (marked.result !== undefined && marked.result !== account) return;
      if (marked.result === account) store.clear();
      else for (const kind of ["edit", "sent"] as const) store.delete(rowsOf(kind, account));
      claim(store, "");
      give(true);
    };
  });
  forgetTab();
  if (!own) return;
  memory.drop(WAITS);
  tell(ALL);
}

/** Without an account: all that lie here. Before a sign-in nobody knows yet whose they are. */
export const countDrafts = (account?: string): Promise<number> =>
  within<number>("readonly", 0, (store, give) => { const all = store.count(account === undefined ? IDBKeyRange.bound("edit ", "edit \uffff") : rowsOf("edit", account)); all.onsuccess = () => give(all.result); }).catch(() => 0);

/** The name in the address of a page that somebody comes to from a sign-in. It is read once, before the page takes it out of there. */
const arrived = typeof location === "undefined" ? null : new URLSearchParams(location.search).get("draft");

/** The browser went back to the page for new items. What it had handed over to the sign-in is not in it any more. */
const cameBack = (): boolean =>
  location.pathname === "/new" && performance.getEntriesByType("navigation").some((entry) => ["back_forward", "reload"].includes((entry as PerformanceNavigationTiming).type));
/** Between the drop and the sign-in: the page of the sign-in, and the texts that one agrees to there. Every other page gives the files up. */
const onTheWay = (): boolean => /^\/(signin|terms|privacy)$/.test(location.pathname) || cameBack();

/** Whether this account is the one that is signed in here. No answer is no yes. */
const isHere = (account: string): Promise<boolean> =>
  fetch("/api/v2/me", { cache: "no-store", headers: { "X-For-Account": account }, signal: AbortSignal.timeout(10_000) }).then((answer) => answer.ok, () => false);

/** The last `tidyDrafts`. Until it is done, the store can still be marked for the account before this one. */
let tidied: Promise<void> = Promise.resolve();

/**
 * On every page. With an account: what another one left goes, and so do files
 * that wait for a sign-in which was not this one. Without one: files that wait
 * for a sign-in which this tab has left, so that the next person in it gets none.
 */
export const tidyDrafts = (account: string | null): Promise<void> => (tidied = tidy(account).catch(() => undefined));

async function tidy(account: string | null): Promise<void> {
  const left = account !== null || !onTheWay() ? memory.get(WAITS) : null;
  if (left) memory.drop(WAITS);
  // Again when something happened here while the server was asked: its answer can be too old then
  for (let tries = 0; tries < 3; tries++) {
    const before = account === null ? {} : await within<Owner>("readonly", {}, (store, give) => ownerIn(store, give));
    // The page of somebody who was signed in here earlier can come this far late, and then nothing here is its own
    if (account !== null && before.name !== undefined && before.name !== account && !(await isHere(account))) return;
    if (await sweep(account, before, left)) return;
  }
}

type Owner = { name?: string; turn?: string };
function ownerIn(store: IDBObjectStore, then: (owner: Owner) => void): void {
  const [name, turn] = [store.get("account"), store.get("turn")];
  turn.onsuccess = () => then({ name: name.result, turn: turn.result });
}

/** False, and nothing is changed, when the store is not as `before` any more and belongs to somebody else. */
async function sweep(account: string | null, before: Owner, left: string | null): Promise<boolean> {
  const gone: string[] = [];
  const swept = await within("readwrite", false, (store, give) => {
    ownerIn(store, (owner) => {
      // After a sign-out, also in a tab that did not hear of it
      if (account === null) { if (owner.name === "") forgetTab(); }
      else if (owner.name !== account && (owner.name !== before.name || owner.turn !== before.turn)) return;
      else claim(store, account);
      give(true);
      const cursor = store.openCursor();
      cursor.onsuccess = () => {
        const at = cursor.result;
        if (!at) return;
        const [kind, owner] = String(at.key).split(" ");
        if (kind === "new" ? isOver(at.value) || (owner !== arrived && (account !== null || owner === left)) : (kind === "edit" || kind === "sent") && account !== null && owner !== account) {
          at.delete();
          gone.push(String(at.key));
        }
        at.continue();
      };
    });
  });
  // A page of the other account that is still open must not go on saying that its draft is kept
  gone.forEach(tell);
  return swept;
}
const isOver = ({ savedAt }: { savedAt?: number }) => !savedAt || Math.abs(Date.now() - savedAt) > NEW_MINUTES * 60_000;

// ---- one draft

/** For what a draft holds: plain values, lists and bytes. */
function equal(a: unknown, b: unknown): boolean {
  if (a instanceof Uint8Array && b instanceof Uint8Array) return a.length === b.length && a.every((byte, i) => byte === b[i]);
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return a === b;
  const [one, other] = [a as Record<string, unknown>, b as Record<string, unknown>];
  return [...new Set([...Object.keys(one), ...Object.keys(other)])].every((key) => equal(one[key], other[key]));
}

export type OtherDraft = { id: string; rev: string; savedAt: number };
/** What became of a draft that should go. `changed`: there is a newer state than the one that was meant, and it is still there. */
export type Dropped = "gone" | "changed" | "stays";
/** `elsewhere`: somebody else is signed in here now, or nobody. */
export type Kept = "kept" | "failed" | "elsewhere";

/** The draft of one page in one tab, for one account. `remembered` is what this tab knows it by, when that is more than what it is about. */
export class Session<T extends object> {
  private id: string;
  /** The last state that this tab wrote or read. */
  private rev: string | null = null;
  private readonly start: string;
  private readonly remembered: string;
  /** One write after the other, so that this tab never takes itself for another one. */
  private last: Promise<unknown> = Promise.resolve();

  constructor(private readonly account: string, about: string, remembered = about) {
    this.remembered = MEMORY + remembered;
    this.start = `${account} ${about} `;
    // A reload of the tab finds its own draft again
    this.id = memory.get(this.remembered) ?? random();
  }
  private get key() { return `edit ${this.start}${this.id}`; }
  private get sentKey() { return `sent ${this.start}${this.id}`; }
  use(id: string): void {
    this.id = id;
    this.rev = null;
    memory.set(this.remembered, id);
  }
  private queue<R>(work: () => Promise<R>): Promise<R> {
    const done = this.last.then(work);
    this.last = done.catch(() => undefined);
    return done;
  }

  /** The draft that this tab wrote before it was loaded again, and what was on its way then. */
  async read(): Promise<{ draft: Row<T>; sent: Sent } | null> {
    const found = await within<{ draft: Row<T>; sent: Sent } | null>("readonly", null, (store, give) => {
      const [draft, sent] = [store.get(this.key), store.get(this.sentKey)];
      sent.onsuccess = () => { if (draft.result) give({ draft: draft.result, sent: sent.result ?? {} }); };
    }).catch(() => null);
    this.rev = found?.draft.rev ?? null;
    return found;
  }
  /** What other tabs wrote or left, the newest first. */
  async others(): Promise<OtherDraft[]> {
    const others = await within<OtherDraft[]>("readonly", [], (store, give) => {
      const out: OtherDraft[] = [];
      const start = `edit ${this.start}`;
      const cursor = store.openCursor(IDBKeyRange.bound(start, `${start}\uffff`));
      cursor.onsuccess = () => {
        if (!cursor.result) return give(out);
        const { rev, savedAt } = cursor.result.value;
        out.push({ id: String(cursor.result.key).slice(start.length), rev, savedAt });
        cursor.result.continue();
      };
    }).catch(() => []);
    return others.filter(({ id }) => id !== this.id).sort((a, b) => b.savedAt - a.savedAt);
  }

  /**
   * What another tab wrote since stays, and this one goes on under its own name.
   * A draft that is there already is not written again: a second tab that has it
   * open would take that for a change.
   */
  keep = (draft: T): Promise<Kept> => this.queue(async () => {
    const fresh = random();
    let rev = random();
    await tidied;
    try {
      const id = await within<string | null>("readwrite", null, (store, give) => {
        const [marked, known] = [store.get("account"), store.get(this.key)];
        known.onsuccess = () => {
          if (marked.result !== undefined && marked.result !== this.account) return;
          if (known.result && known.result.rev === this.rev && equal({ ...known.result, rev: undefined, savedAt: undefined }, draft)) {
            rev = known.result.rev;
            return give(this.id);
          }
          const to = known.result && known.result.rev !== this.rev ? fresh : this.id;
          store.put({ ...draft, rev, savedAt: Date.now() }, `edit ${this.start}${to}`);
          store.put(random(), "turn");
          // The new state says for itself what is unclear
          store.delete(`sent ${this.start}${to}`);
          give(to);
        };
      });
      if (id === null) return "elsewhere";
      const changed = this.rev !== rev;
      this.use(id);
      this.rev = rev;
      const there = await this.stored();
      if (changed && there === rev) tell(this.key);
      return there === rev ? "kept" : "failed";
    } catch {
      return "failed";
    }
  });
  private stored = () => within<string | null>("readonly", null, (store, give) => { const row = store.get(this.key); row.onsuccess = () => give(row.result?.rev ?? null); });

  /** Whether the store belongs to another account by now, or to nobody after a sign-out. */
  private isElsewhere = () => within("readonly", false, (store, give) => {
    const marked = store.get("account");
    marked.onsuccess = () => give(marked.result !== undefined && marked.result !== this.account);
  }).catch(() => false);

  /** Says what becomes of the parts of a kept draft while they go out, without writing all of it again. */
  mark = (sent: Sent): Promise<void> => this.queue(() => within("readwrite", undefined, (store) => {
    const known = store.get(this.key);
    known.onsuccess = () => { if (known.result && known.result.rev === this.rev) store.put(sent, this.sentKey); };
  }).catch(() => undefined));

  /** Drops the state that this tab knows, and nothing newer. False when it may still be there. */
  drop = (): Promise<boolean> => this.queue(async () => {
    if (this.rev === null) return true;
    const gone = (await this.remove(this.id, this.rev)) !== "stays";
    if (gone) this.rev = null;
    return gone;
  });
  dropOther = ({ id, rev }: Omit<OtherDraft, "savedAt">): Promise<Dropped> => this.remove(id, rev);
  private async remove(id: string, rev: string): Promise<Dropped> {
    const key = `${this.start}${id}`;
    const how = await within<Dropped>("readwrite", "gone", (store, give) => {
      const known = store.get(`edit ${key}`);
      known.onsuccess = () => {
        if (known.result?.rev === rev) { store.delete(`edit ${key}`); store.delete(`sent ${key}`); }
        else if (known.result) give("changed");
      };
    }).catch(() => "stays" as const);
    if (how === "gone") tell(`edit ${key}`);
    return how;
  }

  /** Tells when the kept state is not the one of this tab any more: somebody threw it away, it went with the end of the sign-in here, or a doubled tab wrote over it. */
  watch(changed: (what: "removed" | "elsewhere" | "replaced") => void): () => void {
    const look = () => this.queue(async () => {
      if (this.rev === null) return;
      const there = await this.stored().catch(() => this.rev);
      if (there === this.rev) return;
      if (there !== null) return changed("replaced");
      this.rev = null;
      changed((await this.isElsewhere()) ? "elsewhere" : "removed");
    });
    const hear = (key: string) => { if (key === ALL || key === this.key) void look(); };
    const back = () => { if (document.visibilityState === "visible") void look(); };
    listeners.add(hear);
    document.addEventListener("visibilitychange", back);
    return () => { listeners.delete(hear); document.removeEventListener("visibilitychange", back); };
  }

  /** The files that waited for the sign-in which led here become a draft of this account. They are there once. */
  adopt(waiting: (items: Waiting, left: Left) => T): Promise<boolean> {
    memory.drop(WAITS);
    if (!arrived) return Promise.resolve(false);
    const id = random();
    return within("readwrite", false, (store, give) => {
      const kept = store.get(`new ${arrived}`);
      kept.onsuccess = () => {
        store.delete(`new ${arrived}`);
        if (!kept.result || isOver(kept.result)) return;
        store.put({ ...waiting(kept.result.items, kept.result.left), rev: random(), savedAt: Date.now() }, `edit ${this.start}${id}`);
        give(true);
      };
    }).then((taken) => { if (taken) this.use(id); return taken; }, () => false);
  }
}

/** For an item that is gone. */
export const dropDraftsOf = (account: string, item: string): Promise<void> =>
  within<string[]>("readwrite", [], (store, give) => {
    const drafts = IDBKeyRange.bound(`edit ${account} ${item} `, `edit ${account} ${item} \uffff`);
    const keys = store.getAllKeys(drafts);
    keys.onsuccess = () => give(keys.result.map(String));
    store.delete(drafts);
  // An editor that is still open must not go on saying that its draft is kept
  }).then((gone) => gone.forEach(tell), () => undefined);

// ---- files that wait for a sign-in

/**
 * They belong to the one sign-in that is started for them in this tab. Their name
 * is in no address before it: `startSignIn` hands it to the server, and it comes
 * back only on the way from the provider or in the mail. `left` is what the drop
 * did not use, so that the page can say it again.
 */
export const WAITING = "/new?draft";
export async function keepForSignIn(items: Waiting, left = NOTHING_LEFT): Promise<boolean> {
  const name = random();
  const kept = await within("readwrite", undefined, (store) => { store.put({ savedAt: Date.now(), items, left }, `new ${name}`); }).then(() => true, () => false);
  if (kept) memory.set(WAITS, name);
  return kept && memory.get(WAITS) === name;
}
/** For the page for new items, when the person goes back to it instead of signing in. The files are there once. */
export function takeBack(): Promise<{ items: Waiting; left: Left } | null> {
  const name = cameBack() ? memory.get(WAITS) : null;
  if (!name) return Promise.resolve(null);
  memory.drop(WAITS);
  return within<{ items: Waiting; left: Left } | null>("readwrite", null, (store, give) => {
    const kept = store.get(`new ${name}`);
    kept.onsuccess = () => {
      store.delete(`new ${name}`);
      if (kept.result && !isOver(kept.result)) give({ items: kept.result.items, left: kept.result.left });
    };
  }).catch(() => null);
}
/** Where a sign-in of this tab leads. `again` is for one that goes on after a failed try. */
export function afterSignIn(to: string, again: boolean): string {
  const name = memory.get(WAITS);
  if (name && (again || to === WAITING)) return `${WAITING}=${name}`;
  memory.drop(WAITS);
  // Without a name the page says that the files are not here any more
  return to;
}
