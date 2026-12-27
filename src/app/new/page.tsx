import { NewItems } from "@/components/new-items";
import { Shell } from "@/components/shell";
import { asSkill, textsOf } from "@/lib/files";
import { ApiError } from "@/server/api/errors";
import { readItem } from "@/server/items";
import { allCollections, placesOf } from "@/server/lists";
import { one, shown, visitor } from "@/server/web";
import { asText } from "../../../packages/core/src";

/** A command of an older version, or any single text, as the skill that it would become. */
async function converted(itemId: string) {
  const { rt, who } = await visitor();
  // A draft can be here still when the item is gone, so then this is the page for any new item
  const found = await shown(readItem(rt, who, itemId).catch((error) => {
    if (error instanceof ApiError && error.code === "not_found") return null;
    throw error;
  }));
  if (!found) return undefined;
  const { item, files: [file] } = found;
  const text = item.kind === "skill" || !file ? null : asText(file.data);
  if (text === null) return undefined;
  const files = asSkill(file.path, text, item.name);
  return { kind: "skill" as const, files, ...textsOf("skill", files) };
}

export default async function NewPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const query = await searchParams;
  const { rt, who, me } = await visitor();
  const from = one(query, "convert");
  const ready = from && (await converted(from));
  const places = me ? placesOf(await allCollections(rt, who)) : [];
  const wanted = one(query, "collection");
  return (
    <Shell title="New" current="new" size="narrow">
      <h1>{ready ? "Convert to a skill" : "Add to your library"}</h1>
      {ready && <p className="muted">This is the skill that the text would become. Change the name and the description, then save it as a new item. The old one stays as it is.</p>}
      <NewItems accountId={me?.id ?? null} places={places} place={places.some((p) => p.id === wanted) ? wanted : undefined} ready={ready || undefined} title="Drop a folder, a zip or a file" />
    </Shell>
  );
}
