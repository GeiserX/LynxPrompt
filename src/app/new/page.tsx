import { NewItems } from "@/components/new-items";
import { Shell } from "@/components/shell";
import { asSkill, textsOf } from "@/lib/files";
import { downloadItem, getItem } from "@/server/items";
import { allCollections } from "@/server/lists";
import { filesIn, one, shown, visitor } from "@/server/web";
import { asText } from "../../../packages/core/src";

/** A command of an older version, or any single text, as the skill that it would become. */
async function converted(itemId: string) {
  const { rt, who } = await visitor();
  const item = await shown(getItem(rt, who, itemId));
  const [file] = filesIn((await shown(downloadItem(rt, who, itemId))).zip, item.size);
  const text = item.kind === "skill" || !file ? null : asText(file.data);
  if (text === null) return undefined;
  const files = asSkill(file.path, text);
  return { kind: "skill" as const, files, ...textsOf("skill", files) };
}

export default async function NewPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const query = await searchParams;
  const { rt, who, me } = await visitor();
  const from = one(query, "convert");
  const ready = from && (await converted(from));
  const places = me ? (await allCollections(rt, who)).map((c) => ({ id: c.id, name: c.name, public: c.visibility === "public" })) : [];
  const wanted = one(query, "collection");
  return (
    <Shell title="New" current="new" size="narrow">
      <h1>{ready ? "Convert to a skill" : "Add to your library"}</h1>
      <p className="muted">
        {ready
          ? "This is the skill that the text would become. Change the name and the description, then save it as a new item. The old one stays as it is."
          : "Files are read in your browser first. Nothing is sent before you save."}
      </p>
      <NewItems origin={rt.origin} signedIn={me !== null} places={places} place={places.some((p) => p.id === wanted) ? wanted : undefined} ready={ready || undefined} title="Drop a folder, a zip or a file" />
    </Shell>
  );
}
