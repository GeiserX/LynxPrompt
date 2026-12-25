import { notFound, redirect } from "next/navigation";
import { Editor } from "@/components/editor";
import { Shell } from "@/components/shell";
import { Name } from "@/components/text";
import { getItem } from "@/server/items";
import { shown, signedIn } from "@/server/web";

export default async function EditPage({ params }: { params: Promise<{ collection: string; item: string }> }) {
  const { collection, item: itemId } = await params;
  const { rt, who, me } = await signedIn(`/c/${collection}/${itemId}/edit`);
  const item = await shown(getItem(rt, who, itemId));
  if (!item.mine) notFound();
  if (collection !== item.collectionId) redirect(`/c/${item.collectionId}/${item.id}/edit`);
  return (
    <Shell title={`Edit ${item.name}`}>
      <p className="crumbs"><a href="/library">Library</a> / <a href={`/c/${item.collectionId}/${item.id}`}><Name>{item.name}</Name></a></p>
      <h1>Edit <Name>{item.name}</Name></h1>
      <noscript><p>The editor needs JavaScript.</p></noscript>
      <Editor item={item} accountId={me.id} />
    </Shell>
  );
}
