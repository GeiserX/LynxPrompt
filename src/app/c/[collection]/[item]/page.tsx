import { redirect } from "next/navigation";
import { Changes } from "@/components/changes";
import { Command, Download } from "@/components/controls";
import { FileView } from "@/components/file-view";
import { ByHand, InstallNote } from "@/components/install";
import { DeleteItem, DeleteVersion, EditItem, MoveItem, Restore } from "@/components/item-actions";
import { Findings } from "@/components/review";
import { Shell } from "@/components/shell";
import { KindMark, Name, Notice, OldTexts, Shown, Size, When } from "@/components/text";
import { everywhere, hasPlace, login, pull, suchAs } from "@/lib/commands";
import { mainFile } from "@/lib/files";
import { count } from "@/lib/format";
import { OPEN_FILE } from "@/lib/tree";
import { ApiError } from "@/server/api/errors";
import { getCollection } from "@/server/collections";
import { reviewOf } from "../../../../../packages/core/src/findings";
import { downloadVersion, filesIn, getVersion, listVersions, readItem } from "@/server/items";
import { allCollections, placesOf } from "@/server/lists";
import { address, listQuery, one, shown, versionIn, visitor, type Query } from "@/server/web";

type Current = Awaited<ReturnType<typeof readItem>>;
type Item = Current["item"];

/** The files of one version. Another version than the current one is for the owner only, and the service says so. */
async function filesAt({ item, files }: Current, number: number) {
  const { rt, who } = await visitor();
  if (number === item.version) return files;
  const { size } = await shown(getVersion(rt, who, item.id, number));
  return filesIn(await shown(downloadVersion(rt, who, item.id, number)), size);
}

export default async function ItemPage({ params, searchParams }: { params: Promise<{ collection: string; item: string }>; searchParams: Promise<Query> }) {
  const [{ collection, item: itemId }, query] = await Promise.all([params, searchParams]);
  const { rt, who, me } = await visitor();
  const current = await shown(readItem(rt, who, itemId));
  const { item } = current;
  const here = `/c/${item.collectionId}/${item.id}`;
  // An old link, from before the item was moved
  if (collection !== item.collectionId) redirect(address(here, Object.fromEntries(Object.keys(query).map((key) => [key, one(query, key)]))));
  const place = await shown(getCollection(rt, who, item.collectionId));
  const view = item.mine ? one(query, "view") : undefined;
  const places = item.mine ? placesOf(await allCollections(rt, who)) : [];
  const isPublic = place.visibility === "public";
  // A collection that is marked public is open to others only while its owner may publish
  const isOpen = isPublic && (!item.mine || me!.canPublish);
  const shared = places.some((p) => p.id === place.id && p.shared);
  // The address of a success stays in the history of the browser. Later it says nothing about the version that is current then
  const done = (key: string) => (versionIn(query, key) === item.version && query.view === undefined ? item.version : undefined);
  const [saved, restored, same] = [done("saved"), done("as") && versionIn(query, "restored"), done("same")];
  const now = Date.now();

  return (
    <Shell title={item.name} open={isPublic && view === undefined && !one(query, "v") ? { path: here, description: item.description ?? `${item.name}, ${count(item.fileCount, "file")}` } : undefined}>
      <p className="crumbs">{item.mine ? <a href="/library">Library</a> : <a href="/public">Public</a>} / <a href={`/c/${place.id}`}><Name>{place.name}</Name></a></p>
      <div className="head">
        <div>
          <h1><Name>{item.name}</Name></h1>
          {item.description && <p className="muted"><Shown>{item.description}</Shown></p>}
          <ul className="facts">
            <li><KindMark kind={item.kind} /></li>
            <li>Version {item.version}</li>
            <li>{count(item.fileCount, "file")}, <Size>{item.size}</Size></li>
            <li>Changed <When at={item.updatedAt} now={now} /></li>
            {item.mine && <li>{isOpen ? "Public" : isPublic ? "Marked public, but only you and people with a read link can see it while your account cannot publish" : shared ? "Private, but people with a read link can read it" : "Private"}</li>}
            {typeof item.repositoryPath === "string" && <li>Installs into {item.repositoryPath ? <span className="mono"><Name>{item.repositoryPath}</Name></span> : "the top folder"}</li>}
          </ul>
          {view === undefined && !versionIn(query, "v") && <p className="phone"><a href="#files">Go to the files</a></p>}
        </div>
        {item.mine && (
          <div className="actions">
            <a className="button primary" href={`${here}/edit`}>Edit files</a>
            <EditItem item={item} visibility={place.visibility} />
            <MoveItem item={item} places={places} />
            <DeleteItem item={item} versions={item.version === 1 ? "its one version" : "every version of the item"} accountId={me!.id} readers={isOpen ? "everyone" : shared ? "everyone with a read link" : undefined} />
          </div>
        )}
      </div>
      {saved && <Notice tone="good" title={saved === 1 ? "Saved" : `Saved as version ${saved}`} />}
      {restored && <Notice tone="good" title={`Version ${restored} is back, as version ${item.version}`} />}
      {done("texts") && <OldTexts />}
      {same && <Notice title="Nothing changed"><p>The current version, {same}, already has these files, so no new version was saved.</p></Notice>}

      {view !== "history" && view !== "compare" && !versionIn(query, "v") && <Install current={current} isOpen={isOpen} accountId={me?.id} />}

      {item.mine && (
        <nav className="tabs" aria-label="Views of this item">
          <a href={here} aria-current={view === undefined ? "page" : undefined}>Files</a>
          <a href={`${here}?view=history`} aria-current={view === "history" ? "page" : undefined}>History</a>
          {item.version > 1 && <a href={`${here}?view=compare`} aria-current={view === "compare" ? "page" : undefined}>Compare</a>}
        </nav>
      )}
      {view === "history" ? <History item={item} here={here} query={query} now={now} /> : view === "compare" ? <Compare current={current} here={here} query={query} accountId={me?.id} /> : <Files current={current} here={here} query={query} accountId={me?.id} />}
    </Shell>
  );
}

/** `isOpen`: everybody can read it, also without an account. */
async function Install({ current: { item, files }, isOpen, accountId }: { current: Current; isOpen: boolean; accountId?: string }) {
  const { rt } = await visitor();
  const { findings } = reviewOf(item.kind, files, { itemId: item.id, version: item.version });
  const kind = { kind: item.kind, file: item.manifest.files[0].path, repositoryPath: item.repositoryPath };
  const [placed, user] = [hasPlace(kind), everywhere(kind)];
  return (
    <section className="panel" aria-labelledby="install">
      <div className="head">
        <h2 id="install">Install</h2>
        <Download className="small" account={accountId} first={`/items/${item.id}`} links={[{ path: `/items/${item.id}/archive`, label: "Download the zip" }]} />
      </div>
      {placed ? (
        <>
          <p>In the folder of your project:</p>
          <Command>{pull(rt.origin, item.collectionId, item.id)}</Command>
          {user !== null && (
            <>
              <p>Or for yourself, in every project{user.includes("--for") && <>, for <span className="mono">{user.split(" ").at(-1)}</span></>}:</p>
              <Command what="the command for every project">{pull(rt.origin, item.collectionId, item.id, user)}</Command>
            </>
          )}
          <InstallNote login={isOpen ? undefined : login(rt.origin)} others={!item.mine} kind={item.kind} />
          {!item.mine && <ByHand kind={item.kind} files={files} repositoryPath={item.repositoryPath} />}
        </>
      ) : <p>No agent looks for a file with this name, so there is no install command. Download it and put it where your agent looks.{item.mine && ` Or give it another name in the editor${suchAs(kind)}, or a folder under Edit details.`}</p>}
      <details open={!item.mine && findings.length > 0}>
        <summary>{findings.length ? "What was found in these files" : "Nothing special was found in these files"}</summary>
        <Findings editable={item.mine} findings={findings} open={(path, name) => <a href={`${address(`/c/${item.collectionId}/${item.id}`, { file: path })}#${OPEN_FILE}`}>{name}</a>} />
      </details>
      {item.mine && (item.kind === "instructions" || item.kind === "agent") && <p className="hint"><a href={`/new?convert=${item.id}&collection=${item.collectionId}`}>Convert to a skill</a>. You see the result before anything is saved.</p>}
    </section>
  );
}

/** For the owner: whether there is no version with this number. */
async function isGone(id: string, number: number): Promise<boolean> {
  const { rt, who } = await visitor();
  return getVersion(rt, who, id, number).then(() => false, (error) => {
    if (error instanceof ApiError && error.code === "not_found") return true;
    throw error;
  });
}

/** For the versions of the owner. */
const Versions = ({ item, numbers, accountId }: { item: Item; numbers: number[]; accountId?: string }) => (
  <div className="actions">
    <Download className="small" account={accountId} first={`/items/${item.id}`} links={[...new Set(numbers)].map((n) => ({ path: `/items/${item.id}/versions/${n}/archive`, label: `Download version ${n}`, nameless: true }))} />
  </div>
);

async function Files({ current, here, query, accountId }: { current: Current; here: string; query: Query; accountId?: string }) {
  const { item } = current;
  const number = versionIn(query, "v") ?? item.version;
  const old = number !== item.version;
  if (old && item.mine && (await shown(isGone(item.id, number)))) return <Notice title={`There is no version ${number}`}><p>It was deleted, or never saved. <a href={here}>Go to the current version</a>.</p></Notice>;
  const files = await filesAt(current, number);
  const v = old ? number : undefined;
  return (
    <>
      {old && <Notice title={`This is version ${number}. The current one is version ${item.version}.`}><p><a href={here}>Go to the current one</a> or <a href={`${address(here, { view: "compare", from: number, to: item.version })}#changes`}>compare the two</a>.</p><Versions item={item} numbers={[number]} accountId={accountId} /></Notice>}
      <span id="files" className="phone" />
      <FileView files={files} open={one(query, "file") ?? mainFile(item.kind, files)!.path} source={one(query, "source") === "1"} link={(more) => address(here, { v, ...more })} />
    </>
  );
}

async function History({ item, here, query, now }: { item: Item; here: string; query: Query; now: number }) {
  const { rt, who } = await visitor();
  const { data, nextCursor } = await shown(listVersions(rt, who, item.id, { limit: 25, cursor: listQuery(query).cursor }));
  // The version before the last one here stands on the next page
  const before = nextCursor ? (await shown(listVersions(rt, who, item.id, { limit: 1, cursor: nextCursor }))).data[0] : undefined;
  const older = (i: number) => (data[i + 1] ?? before)?.number;
  const notes = new Map<number, string | null>();
  for (const v of data) if (v.hasNote) notes.set(v.number, (await shown(getVersion(rt, who, item.id, v.number))).note);
  return (
    <>
      <ul className="list" aria-label="Versions">
        {data.map((v, i) => (
          <li key={v.id}>
            <div><a className="title" href={v.current ? here : address(here, { v: v.number })}>Version {v.number}</a>{v.current && <span className="kind">Current</span>}</div>
            <div className="side">{count(v.fileCount, "file")} · <Size>{v.size}</Size> · <When at={v.createdAt} now={now} /></div>
            {notes.get(v.number) && <p className="about whole"><Shown>{notes.get(v.number)!}</Shown></p>}
            {(older(i) || !v.current) && (
              <div className="actions">
                {older(i) && <a className="button small" href={`${address(here, { view: "compare", from: older(i), to: v.number })}#changes`}>What changed<span className="sr"> in version {v.number}</span></a>}
                {!v.current && <><Restore item={item} number={v.number} /><DeleteVersion item={item} number={v.number} /></>}
              </div>
            )}
          </li>
        ))}
      </ul>
      {nextCursor && <p className="more"><a className="button" href={address(here, { view: "history", cursor: nextCursor })}>Older versions</a></p>}
    </>
  );
}

async function Compare({ current, here, query, accountId }: { current: Current; here: string; query: Query; accountId?: string }) {
  const { item } = current;
  const { rt, who } = await visitor();
  const { data, nextCursor } = await shown(listVersions(rt, who, item.id, { limit: 100 }));
  const numbers = data.map((v) => v.number);
  const to = versionIn(query, "to") ?? item.version;
  const from = versionIn(query, "from") ?? numbers.find((n) => n < to) ?? Math.max(to - 1, 1);
  const missing = async (n: number) => !numbers.includes(n) && (nextCursor === null || (await isGone(item.id, n)));
  const gone = (await missing(from)) ? from : (await missing(to)) ? to : undefined;
  // A long history is no list to choose from, so there the number is typed
  const choice = (name: string, label: string, value: number) => (
    <div>
      <label htmlFor={name}>{label}</label>
      {nextCursor === null ? (
        <select id={name} name={name} defaultValue={numbers.includes(value) ? value : undefined}>{numbers.map((n) => <option key={n} value={n}>Version {n}{n === item.version && " (current)"}</option>)}</select>
      ) : <input id={name} name={name} type="number" min={1} max={item.version} defaultValue={value} required />}
    </div>
  );
  return (
    <>
      <form className="row" action={`${here}#changes`}>
        <input type="hidden" name="view" value="compare" />
        {choice("from", "Earlier version", from)}
        {choice("to", "Later version", to)}
        <button type="submit">Compare</button>
      </form>
      {gone ? <Notice title={`There is no version ${gone}`}><p>It was deleted, or never saved. Choose another version.</p></Notice>
        : <><span id="changes" className="phone" /><Versions item={item} numbers={[from, to]} accountId={accountId} /><Changes kind={item.kind} before={await filesAt(current, from)} after={await filesAt(current, to)} /></>}
    </>
  );
}
