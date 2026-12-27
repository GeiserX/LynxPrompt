import { LIMITS } from "../../packages/core/src/limits";
import { KIND, KINDS, type Kind } from "@/lib/kinds";
import { Empty } from "./text";

/** A plain form: it works without scripts, and the address holds the search. */
export function Filters({ q, kind, sort }: { q?: string; kind?: Kind; sort?: "updated" | "name" }) {
  return (
    <form className="filters" role="search">
      <input type="search" name="q" defaultValue={q} placeholder="Search names and descriptions" aria-label="Search names and descriptions" pattern={`[\\s\\S]{0,${LIMITS.searchCharacters}}`} title={`At most ${LIMITS.searchCharacters} characters`} />
      <select name="kind" defaultValue={kind ?? ""} aria-label="Kind">
        <option value="">All kinds</option>
        {KINDS.map((k) => <option key={k} value={k}>{KIND[k].many}</option>)}
      </select>
      {sort && (
        <select name="sort" defaultValue={sort} aria-label="Order">
          <option value="updated">Last changed</option>
          <option value="name">Name</option>
        </select>
      )}
      <button type="submit">Search</button>
    </form>
  );
}

export const NoMatches = ({ q, all }: { q?: string; all: string }) => (
  <Empty title="No matches">
    <p>{q && "Every word has to be in the name or the description, not only in a file. "}Try fewer words or another kind. <a href={all}>Show everything</a></p>
  </Empty>
);
