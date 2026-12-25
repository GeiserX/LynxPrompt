import { DeleteCollection, Publish, ReadLinks, Unpublish } from "@/components/collection-actions";
import { EditCollection } from "@/components/collection-forms";
import { Command } from "@/components/controls";
import { Filters } from "@/components/filters";
import { LibraryList } from "@/components/library-list";
import { ItemRow } from "@/components/list";
import { Shell } from "@/components/shell";
import { Email, Empty, Name, Notice, Shown, When } from "@/components/text";
import { login, pull } from "@/lib/commands";
import { count } from "@/lib/format";
import { isKind } from "@/lib/kinds";
import { getCollection } from "@/server/collections";
import { listItems } from "@/server/items";
import { all, allCollections } from "@/server/lists";
import { withoutPlace } from "@/server/placement";
import { listTokens } from "@/server/tokens";
import { address, one, page, shown, visitor } from "@/server/web";

export default async function CollectionPage({ params, searchParams }: { params: Promise<{ collection: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [{ collection: id }, query] = await Promise.all([params, searchParams]);
  const { rt, who, me } = await visitor();
  const collection = await shown(getCollection(rt, who, id));
  const { mine } = collection;
  const { q, cursor } = page(query);
  const wanted = one(query, "kind");
  const kind = isKind(wanted) ? wanted : undefined;
  const sort = one(query, "sort") === "name" ? "name" : "updated";
  const first = await shown(listItems(rt, who, { collection: id, q, kind, sort }, { limit: 50, cursor: mine ? undefined : cursor }));
  const [places, tokens] = mine ? await Promise.all([allCollections(rt, who), all((paging) => listTokens(rt, who, true, paging))]) : [[], []];
  const own = tokens.filter((t) => t.collectionId === id);
  const readLinks = own.filter((t) => t.role === "read_link");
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
            <li>{isPublic ? (mine && !me?.canPublish ? "Marked public, but nobody else sees it while your account may not publish" : "Public") : "Private"}</li>
            <li>Changed <When at={collection.updatedAt} now={now} /></li>
            {collection.repositoryRoot && <li>Belongs to <span className="mono"><Name>{collection.repositoryRoot}</Name></span></li>}
          </ul>
        </div>
        {mine && (
          <div className="actions">
            <a className="button primary" href={`/new?collection=${id}`}>Add files</a>
            <EditCollection collection={collection} />
            {!collection.personal && (isPublic ? <Unpublish collection={collection} links={readLinks.length} /> : me?.canPublish && <Publish collection={collection} />)}
            {!collection.personal && <DeleteCollection collection={collection} links={own.length} />}
          </div>
        )}
      </div>
      {one(query, "published") && isPublic && <Notice tone="good" title="This collection is public"><p>Everyone with this address can read it, and it is listed under <a href="/public">Public</a>.</p></Notice>}
      {one(query, "private") && !isPublic && <Notice tone="good" title="This collection is private again" />}

      {collection.itemCount > 0 && (
        <section className="panel" aria-labelledby="install">
          <h2 id="install">Install everything in it</h2>
          {homeless.length ? (
            <>
              <p>One command cannot do it, because no agent reads {homeless.length === 1 ? "this file" : "these files"} by {homeless.length === 1 ? "its name" : "their names"}. Open an item for its own command or its download.</p>
              <ul className="plain">{homeless.slice(0, 20).map((item) => <li key={item.id}><a href={`${here}/${item.id}`}><Name>{item.name}</Name></a></li>)}</ul>
              {homeless.length > 20 && <p className="hint">And {homeless.length - 20} more.</p>}
            </>
          ) : (
            <>
              <Command>{pull(rt.origin, id)}</Command>
              {!isPublic && <p className="hint">A computer that is new to this account needs <code>{login(rt.origin)}</code> once before.</p>}
            </>
          )}
        </section>
      )}
      <section aria-label="Items">
        {(collection.itemCount > 5 || q || kind) && <Filters q={q} kind={kind} sort={sort} />}
        {first.data.length ? (
          mine ? <LibraryList key={JSON.stringify(asked)} first={first} query={asked} now={now} names={false} places={places.map((c) => ({ id: c.id, name: c.name, public: c.visibility === "public" }))} />
            : <ul className="list">{first.data.map((item) => <ItemRow key={item.id} item={item} now={now} />)}</ul>
        ) : q || kind ? <Empty title="Nothing fits"><p>Try fewer words or another kind. <a href={here}>Show everything</a></p></Empty>
          : cursor ? <p>That was the last one.</p>
          : <Empty title="Nothing in here yet">{mine && <p>Add files to it, or select items in the <a href="/library">library</a> and move them here.</p>}</Empty>}
        {!mine && first.nextCursor && <p className="more"><a className="button" href={address(here, { q, kind, sort, cursor: first.nextCursor })}>Next page</a></p>}
      </section>

      {mine && !collection.personal && <ReadLinks collection={collection} first={readLinks} />}
      {mine && !collection.personal && !isPublic && !me?.canPublish && (
        <section className="panel" aria-labelledby="publish">
          <h2 id="publish">Publishing is off for your account</h2>
          <p>An admin of this server switches it on, one account at a time. {rt.site.contact ? <>Write to <a href={`mailto:${rt.site.contact}`}><Email>{rt.site.contact}</Email></a> and say what you want to share.</> : "Ask the person who runs this server."} A read link works without it.</p>
        </section>
      )}
      {mine && collection.personal && <p className="hint">Personal is always private. To share something, move it to another collection.</p>}
    </Shell>
  );
}
