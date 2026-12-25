import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { findOldPage } from "@/server/old-clients";
import { runtime } from "@/server/runtime";

/** The address of an item in 4.x. It leads whoever may read the item to its page. */
export default async function OldItemPage({ params }: { params: Promise<{ id: string }> }) {
  const page = await findOldPage(await runtime(), { headers: await headers() }, (await params).id);
  if (!page) notFound();
  redirect(page);
}
