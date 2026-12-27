import { DeleteCollection, Publish, ReadLinks, Unpublish } from "@/components/collection-actions";
import { EditCollection } from "@/components/collection-forms";
import { Command, Copy } from "@/components/controls";
import { Filters, NoMatches } from "@/components/filters";
import { InstallNote } from "@/components/install";
import { LibraryList } from "@/components/library-list";
import { ItemRow } from "@/components/list";
import { Shell } from "@/components/shell";
import { Email, Empty, Name, Notice, Shown, When } from "@/components/text";
import { login, pull } from "@/lib/commands";
import { count } from "@/lib/format";
import { getCollection } from "@/server/collections";
import { listItems } from "@/server/items";
import { all, allCollections, placesOf } from "@/server/lists";
import { withoutPlace } from "@/server/placement";
import { listTokens } from "@/server/tokens";
import { address, listQuery, one, shown, visitor } from "@/server/web";

export default async function CollectionPage({ params, searchParams }: { params: Promise<{ collection: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [{ collection: id }, query] = await Promise.all([params, searchParams]);
  const { rt, who, me } = await visitor();
  const collection = await shown(getCollection(rt, who, id));
  const { mine } = collection;
  const { q, kind, sort, cursor } = listQuery(query);
  const first = await shown(listItems(rt, who, { collection: id, q, kind, sort }, { limit: 50, cursor: mine ? undefined : cursor }));
  const [places, tokens] = mine ? await Promise.all([allCollections(rt, who), all((paging) => listTokens(rt, who, true, paging))]) : [[], []];
  const readLinks = tokens.filter((t) => t.collectionId === id && t.role === "read_link");
  const homeless = await shown(withoutPlace(rt, who, id));
  const isPublic = collection.visibility === "public";
  const here = `/c/${id}`;
  const now = Date.now();
  const asked = { collection: id, sort, ...(q ? { q } : {}), ...(kind ? { kind } : {}) };
  return (
    <Shell title={collection.name} open={isPublic && !q && !kind && !cursor ? { path: here, description: collection.description ?? `${collection.name}, ${count(collection.itemCount, "item")}` } : undefined}>
      <p className="crumbs">{mine ? <a href="/library">Library</a> : <a href="/public">Public</a>}</p>
      <div className="head">
        <div>
          <h1><Name>{collection.name}</Name></h1>
          {collection.description && <p className="muted plain-text"><Shown>{collection.description}</Shown></p>}
          <ul className="facts">
            <li>{count(collection.itemCount, "item")}</li>
            <li>{isPublic ? (mine && !me?.canPublish ? "Marked public, but only you and people with a read link can see it while your account cannot publish" : "Public") : "Private"}</li>
            <li>Details changed <When at={collection.updatedAt} now={now} /></li>
            {collection.repositoryRoot && <li>Belongs to <span className="mono"><Name>{collection.repositoryRoot}</Name></span></li>}
          </ul>
        </div>
        {mine && (
          <div className="actions">
            <a className="button primary" href={`/new?collection=${id}`}>Add files</a>
            <EditCollection collection={collection} />
            {!collection.personal && (isPublic ? <Unpublish collection={collection} /> : me?.canPublish && <Publish collection={collection} />)}
            {!collection.personal && <DeleteCollection collection={collection} />}
          </div>
        )}
      </div>
      {one(query, "published") && isPublic && me?.canPublish && <Notice tone="good" title="This collection is public"><p>Everyone with this address can read it, and it is listed under <a href="/public">Public</a>.</p><div className="command secret"><code tabIndex={0}>{rt.origin + here}</code><Copy text={rt.origin + here} what="the address" /></div></Notice>}
      {one(query, "deleted") && mine && <Notice tone="good" title="The item was deleted" />}
      {one(query, "private") && !isPublic && <Notice tone="good" title="This collection is private again" />}

      {collection.itemCount > 0 && (
        <section className="panel" aria-labelledby="install">
          <h2 id="install">Install everything in it</h2>
          {homeless.length ? (
            <>
              <p>There is no single command for this collection, because no agent looks for {homeless.length === 1 ? "a file with this name" : "files with these names"}. Open an item for its own command or its download.</p>
              <ul className="plain">{homeless.slice(0, 20).map((item) => <li key={item.id}><a href={`${here}/${item.id}`}><Name>{item.name}</Name></a></li>)}</ul>
              {homeless.length > 20 && <p className="hint">And {homeless.length - 20} more.</p>}
            </>
          ) : (
            <>
              <Command>{pull(rt.origin, id)}</Command>
              <InstallNote login={isPublic && (!mine || me?.canPublish) ? undefined : login(rt.origin)} others={!mine} />
            </>
          )}
        </section>
      )}
      <section aria-label="Items">
        {(collection.itemCount > 5 || q || kind) && <Filters q={q} kind={kind} sort={sort} />}
        {first.data.length ? (
          mine ? <LibraryList key={JSON.stringify(asked)} first={first} query={asked} now={now} names={false} places={placesOf(places)} />
            : <ul className="list">{first.data.map((item) => <ItemRow key={item.id} item={item} now={now} />)}</ul>
        ) : q || kind ? <NoMatches q={q} all={here} />
          : cursor ? <p>There are no more.</p>
          : <Empty title="Nothing in here yet">{mine && <p>Add files to it, or select items in the <a href="/library">library</a> and move them here.</p>}</Empty>}
        {!mine && first.nextCursor && <p className="more"><a className="button" href={address(here, { q, kind, sort, cursor: first.nextCursor })}>Next page</a></p>}
      </section>

      {mine && !collection.personal && <ReadLinks collection={collection} first={readLinks} now={now} />}
      {mine && !collection.personal && !isPublic && !me?.canPublish && (
        <section className="panel" aria-labelledby="publish">
          <h2 id="publish">Publishing is off for your account</h2>
          <p>An admin of this server switches it on, one account at a time. {rt.site.contact ? <>Write to <a href={`mailto:${rt.site.contact}`}><Email>{rt.site.contact}</Email></a>, name the email address of your account and say what you want to share.</> : "Ask an admin of this server, and name the email address of your account."} A read link works without it.</p>
        </section>
      )}
      {mine && collection.personal && <p className="hint">Personal is always private. To share something, move it to another collection.</p>}
    </Shell>
  );
}
