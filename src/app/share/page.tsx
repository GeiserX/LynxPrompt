import { Shared } from "@/components/shared";
import { Shell } from "@/components/shell";
import { visitor } from "@/server/web";

/** The server learns nothing about the link from this page: its secret stands after #. */
export default async function Share() {
  const { rt } = await visitor();
  return <Shell title="Shared with you"><noscript><p>A read link needs JavaScript, because its secret part never reaches the server by itself.</p></noscript><Shared origin={rt.origin} /></Shell>;
}
