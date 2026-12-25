import { NewCollection } from "@/components/collection-forms";
import { Filters } from "@/components/filters";
import { LibraryList } from "@/components/library-list";
import { Shell } from "@/components/shell";
import { Empty, Name } from "@/components/text";
import { isKind } from "@/lib/kinds";
import { listItems } from "@/server/items";
import { allCollections } from "@/server/lists";
import { one, page, shown, signedIn } from "@/server/web";

export default async function Library({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { rt, who } = await signedIn("/library");
  const query = await searchParams;
  const { q } = page(query);
  const wanted = one(query, "kind");
  const kind = isKind(wanted) ? wanted : undefined;
  const sort = one(query, "sort") === "name" ? "name" : "updated";
  const [collections, first] = await Promise.all([allCollections(rt, who), shown(listItems(rt, who, { q, kind, sort }, { limit: 50 }))]);
  const total = collections.reduce((sum, c) => sum + c.itemCount, 0);
  const asked = { sort, ...(q ? { q } : {}), ...(kind ? { kind } : {}) };
  return (
    <Shell title="Library" current="library">
      <div className="head"><h1>Library</h1><div className="actions"><a className="button primary" href="/new">Add files</a></div></div>
      <div className="with-side">
        <aside>
          <nav aria-label="Collections">
            <ul className="places">
              <li><a href="/library" aria-current="page"><span>Everything</span><span className="count">{total}</span></a></li>
              {collections.map((c) => <li key={c.id}><a href={`/c/${c.id}`}><span><Name>{c.name}</Name></span><span className="count">{c.visibility === "public" && "public · "}{c.itemCount}</span></a></li>)}
            </ul>
          </nav>
          <div><NewCollection /></div>
        </aside>
        <section aria-label="Items">
          {total > 0 && <Filters q={q} kind={kind} sort={sort} />}
          {first.data.length ? (
            <LibraryList key={JSON.stringify(asked)} first={first} query={asked} now={Date.now()} names places={collections.map((c) => ({ id: c.id, name: c.name, public: c.visibility === "public" }))} />
          ) : total ? (
            <Empty title="Nothing fits"><p>Try fewer words or another kind. <a href="/library">Show everything</a></p></Empty>
          ) : (
            <Empty title="Your library is empty">
              <p>Drop a folder of skills, a zip or a single AGENTS.md. You get a page for each item with the command that installs it.</p>
              <p><a className="button primary" href="/new">Add your first files</a></p>
            </Empty>
          )}
        </section>
      </div>
    </Shell>
  );
}
