import { redirect } from "next/navigation";
import { Changes } from "@/components/changes";
import { Command } from "@/components/controls";
import { FileView } from "@/components/file-view";
import { DeleteItem, DeleteVersion, EditItem, MoveItem, Restore } from "@/components/item-actions";
import { Findings } from "@/components/review";
import { Shell } from "@/components/shell";
import { KindMark, Name, Notice, Shown, Size, When } from "@/components/text";
import { login, pull } from "@/lib/commands";
import { mainFile } from "@/lib/files";
import { count } from "@/lib/format";
import { getCollection } from "@/server/collections";
import { reviewOf } from "@/server/findings";
import { downloadItem, downloadVersion, getItem, getVersion, listVersions } from "@/server/items";
import { allCollections } from "@/server/lists";
import { address, filesIn, one, page, shown, visitor } from "@/server/web";

type Query = Record<string, string | string[] | undefined>;
type Item = Awaited<ReturnType<typeof getItem>>;

const versionIn = (query: Query, key: string): number | undefined => {
  const text = one(query, key);
  return text && /^[1-9]\d{0,8}$/.test(text) ? Number(text) : undefined;
};

/** The files of one version. Another version than the current one is for the owner only, and the service says so. */
async function filesAt(item: Item, number: number) {
  const { rt, who } = await visitor();
  if (number === item.version) return filesIn((await shown(downloadItem(rt, who, item.id))).zip, item.size);
  const { size } = await shown(getVersion(rt, who, item.id, number));
  return filesIn((await shown(downloadVersion(rt, who, item.id, number))).zip, size);
}

export default async function ItemPage({ params, searchParams }: { params: Promise<{ collection: string; item: string }>; searchParams: Promise<Query> }) {
  const [{ collection, item: itemId }, query] = await Promise.all([params, searchParams]);
  const { rt, who, me } = await visitor();
  const item = await shown(getItem(rt, who, itemId));
  const here = `/c/${item.collectionId}/${item.id}`;
  // An old link, from before the item was moved
  if (collection !== item.collectionId) redirect(address(here, Object.fromEntries(Object.keys(query).map((key) => [key, one(query, key)]))));
  const place = await shown(getCollection(rt, who, item.collectionId));
  const view = item.mine ? one(query, "view") : undefined;
  const places = item.mine ? (await allCollections(rt, who)).map((c) => ({ id: c.id, name: c.name, public: c.visibility === "public" })) : [];
  const isPublic = place.visibility === "public";
  const [restored, same] = [versionIn(query, "restored"), versionIn(query, "same")];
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
            {item.mine && <li>{isPublic ? "Public" : "Private"}</li>}
            {item.repositoryPath && <li>Goes to <span className="mono"><Name>{item.repositoryPath}</Name></span></li>}
          </ul>
        </div>
        {item.mine && (
          <div className="actions">
            <a className="button primary" href={`${here}/edit`}>Edit files</a>
            <EditItem item={item} />
            <MoveItem item={item} places={places} />
            <DeleteItem item={item} versions={item.version === 1 ? "its one version" : "every version of the item"} />
          </div>
        )}
      </div>
      {one(query, "saved") && <Notice tone="good" title={item.version === 1 ? "Saved" : `Saved as version ${item.version}`} />}
      {restored && <Notice tone="good" title={`Version ${restored} is back, as version ${item.version}`} />}
      {same && <Notice title="Nothing changed"><p>Version {same} has the same files as the current one, so no new version was made.</p></Notice>}

      {view !== "history" && view !== "compare" && !versionIn(query, "v") && <Install item={item} isPublic={isPublic} signedIn={me !== null} />}

      {item.mine && (
        <nav className="tabs" aria-label="Views of this item">
          <a href={here} aria-current={view === undefined ? "page" : undefined}>Files</a>
          <a href={`${here}?view=history`} aria-current={view === "history" ? "page" : undefined}>History</a>
          {item.version > 1 && <a href={`${here}?view=compare`} aria-current={view === "compare" ? "page" : undefined}>Compare</a>}
        </nav>
      )}
      {view === "history" ? <History item={item} here={here} query={query} now={now} /> : view === "compare" ? <Compare item={item} here={here} query={query} /> : <Files item={item} here={here} query={query} />}
    </Shell>
  );
}

async function Install({ item, isPublic, signedIn }: { item: Item; isPublic: boolean; signedIn: boolean }) {
  const { rt } = await visitor();
  const { findings } = reviewOf(item.kind, await filesAt(item, item.version), { itemId: item.id, version: item.version });
  return (
    <section className="panel" aria-labelledby="install">
      <div className="head">
        <h2 id="install">Install</h2>
        <a className="button small" href={`/api/v2/items/${item.id}/archive`} download>Download the zip</a>
      </div>
      <p>In the folder of your project:</p>
      <Command>{pull(rt.origin, item.id)}</Command>
      {(item.kind === "skill" || item.kind === "agent") && (
        <>
          <p>Or for yourself, in every project:</p>
          <Command what="the command for every project">{pull(rt.origin, item.id, true)}</Command>
        </>
      )}
      {!isPublic && <p className="hint">A computer that is new to this account needs <code>{login(rt.origin)}</code> once before.</p>}
      <details open={!item.mine && findings.length > 0}>
        <summary>{findings.length ? "What these files can do" : "Nothing special was found in these files"}</summary>
        <Findings findings={findings} />
      </details>
      {item.mine && signedIn && (item.kind === "instructions" || item.kind === "agent") && <p className="hint"><a href={`/new?convert=${item.id}&collection=${item.collectionId}`}>Convert to a skill</a>. You see the result before anything is saved.</p>}
    </section>
  );
}

async function Files({ item, here, query }: { item: Item; here: string; query: Query }) {
  const number = versionIn(query, "v") ?? item.version;
  const files = await filesAt(item, number);
  const old = number !== item.version;
  const v = old ? number : undefined;
  return (
    <>
      {old && <Notice title={`This is version ${number}. The current one is version ${item.version}.`}><p><a href={here}>Go to the current one</a> or <a href={address(here, { view: "compare", from: number, to: item.version })}>compare the two</a>.</p></Notice>}
      <FileView files={files} open={one(query, "file") ?? mainFile(item.kind, files)!.path} source={one(query, "source") === "1"} link={(more) => address(here, { v, ...more })} />
    </>
  );
}

async function History({ item, here, query, now }: { item: Item; here: string; query: Query; now: number }) {
  const { rt, who } = await visitor();
  const { data, nextCursor } = await shown(listVersions(rt, who, item.id, { limit: 25, cursor: page(query).cursor }));
  const notes = new Map<number, string | null>();
  for (const v of data) if (v.hasNote) notes.set(v.number, (await shown(getVersion(rt, who, item.id, v.number))).note);
  return (
    <>
      <ul className="list" aria-label="Versions">
        {data.map((v, i) => (
          <li key={v.id}>
            <div><a className="title" href={v.current ? here : address(here, { v: v.number })}>Version {v.number}</a>{v.current && <span className="kind">Current</span>}</div>
            <div className="side">{count(v.fileCount, "file")} · <Size>{v.size}</Size> · <When at={v.createdAt} now={now} /></div>
            {notes.get(v.number) && <p className="about"><Shown>{notes.get(v.number)!}</Shown></p>}
            {(data[i + 1] || !v.current) && (
              <div className="actions">
                {data[i + 1] && <a className="button quiet small" href={address(here, { view: "compare", from: data[i + 1].number, to: v.number })}>What changed</a>}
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

async function Compare({ item, here, query }: { item: Item; here: string; query: Query }) {
  const { rt, who } = await visitor();
  const { data } = await shown(listVersions(rt, who, item.id, { limit: 100 }));
  const to = versionIn(query, "to") ?? item.version;
  const from = versionIn(query, "from") ?? data.find((v) => v.number < to)?.number ?? to;
  const numbers = [...new Set([...data.map((v) => v.number), from, to])].sort((a, b) => b - a);
  const [before, after] = [await filesAt(item, from), await filesAt(item, to)];
  const options = numbers.map((n) => <option key={n} value={n}>Version {n}{n === item.version && " (current)"}</option>);
  return (
    <>
      <form className="row" action={here}>
        <input type="hidden" name="view" value="compare" />
        <div><label htmlFor="from">Earlier</label><select id="from" name="from" defaultValue={from}>{options}</select></div>
        <div><label htmlFor="to">Later</label><select id="to" name="to" defaultValue={to}>{options}</select></div>
        <button type="submit">Compare</button>
      </form>
      <Changes kind={item.kind} before={before} after={after} />
    </>
  );
}
