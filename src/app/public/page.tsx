import { Filters } from "@/components/filters";
import { ItemRow } from "@/components/list";
import { Shell } from "@/components/shell";
import { Empty } from "@/components/text";
import { isKind } from "@/lib/kinds";
import { searchPublic } from "@/server/items";
import { address, one, page, shown, visitor } from "@/server/web";

export default async function PublicPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const query = await searchParams;
  const { rt } = await visitor();
  const { q, cursor } = page(query);
  const wanted = one(query, "kind");
  const kind = isKind(wanted) ? wanted : undefined;
  const { data, nextCursor } = await shown(searchPublic(rt, { q, kind }, { limit: 50, cursor }));
  const now = Date.now();
  return (
    <Shell title="Public" current="public" open={{ path: "/public", description: "Skills, instructions, agents and MCP configs that people share in public." }}>
      <div className="head">
        <div>
          <h1>Public</h1>
          <p className="muted">What people of this server share with everyone, last changed first. Nobody has checked these files. Read them before you install them.</p>
        </div>
      </div>
      <Filters q={q} kind={kind} />
      {data.length ? <ul className="list">{data.map((item) => <ItemRow key={item.id} item={item} now={now} from={item.collectionName} />)}</ul>
        : cursor ? <p>That was the last one.</p>
        : q || kind ? <Empty title="Nothing fits"><p>Try fewer words or another kind. <a href="/public">Show all</a></p></Empty>
        : <Empty title="Nothing is public yet"><p>People of this server can publish a collection when an admin has allowed it for their account.</p></Empty>}
      {nextCursor && <p className="more"><a className="button" href={address("/public", { q, kind, cursor: nextCursor })}>Next page</a></p>}
    </Shell>
  );
}
