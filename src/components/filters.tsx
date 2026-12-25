import { LIMITS } from "../../packages/core/src/limits";
import { KIND, KINDS, type Kind } from "@/lib/kinds";

/** A plain form: it works without scripts, and the address holds the search. */
export function Filters({ q, kind, sort, keep = {} }: { q?: string; kind?: Kind; sort?: "updated" | "name"; keep?: Record<string, string | undefined> }) {
  return (
    <form className="filters" role="search">
      <input type="search" name="q" defaultValue={q} placeholder="Search names and descriptions" aria-label="Search names and descriptions" maxLength={LIMITS.searchCharacters} />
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
      {Object.entries(keep).map(([name, value]) => value && <input key={name} type="hidden" name={name} value={value} />)}
      <button type="submit">Search</button>
    </form>
  );
}
