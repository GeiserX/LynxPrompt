import { notFound } from "next/navigation";
import { Markdown } from "@/components/markdown";
import { Shell } from "@/components/shell";
import { visitor } from "@/server/web";

/** The text of the operator. Without `PRIVACY_FILE` there is no such page. */
export default async function Privacy() {
  const { rt } = await visitor();
  if (!rt.site.privacy) notFound();
  return (
    <Shell title="Privacy" size="narrow" open={{ path: "/privacy", description: "What this server stores about people, and why." }}>
      <h1>Privacy</h1>
      <Markdown whole>{rt.site.privacy}</Markdown>
    </Shell>
  );
}
