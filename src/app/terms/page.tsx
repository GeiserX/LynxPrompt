import { notFound } from "next/navigation";
import { Markdown } from "@/components/markdown";
import { Shell } from "@/components/shell";
import { visitor } from "@/server/web";

/** The text of the operator. Without `TERMS_FILE` there is no such page. */
export default async function Terms() {
  const { rt } = await visitor();
  if (!rt.site.terms) notFound();
  return (
    <Shell title="Terms" size="narrow" open={{ path: "/terms", description: "The terms of this server." }}>
      <h1>Terms</h1>
      <Markdown whole>{rt.site.terms}</Markdown>
    </Shell>
  );
}
