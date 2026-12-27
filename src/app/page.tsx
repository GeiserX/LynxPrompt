import { Ended } from "@/components/controls";
import { Lines } from "@/components/lines";
import { NewItems } from "@/components/new-items";
import { Shell } from "@/components/shell";
import { pull } from "@/lib/commands";
import { starter } from "@/lib/kinds";
import { allCollections, placesOf } from "@/server/lists";
import { visitor } from "@/server/web";

export default async function Home() {
  const { rt, who, me } = await visitor();
  const { name } = rt.site;
  const places = me ? placesOf(await allCollections(rt, who)) : [];
  const [skill] = starter("skill");
  return (
    <Shell title={name} open={{ path: "/", description: "Keep, edit, version and share the skills, instructions, agents and MCP configs that steer coding agents." }}>
      <Ended />
      <div className="hero">
        <h1>One place for the files that steer your coding agents</h1>
        <p>{name} keeps your skills, AGENTS.md files, agents and MCP configs with every version, and puts them into any project with one command.</p>
      </div>
      <NewItems home accountId={me?.id ?? null} places={places} title="Drop a skill here" />
      <div className="halves">
        <section>
          <h2>A saved skill looks like this</h2>
          <div className="sheet">
            <header><span className="mono">release-notes / SKILL.md</span><span className="muted">version 1</span></header>
            <Lines text={new TextDecoder().decode(skill.data)} label="Example of a skill" />
          </div>
        </section>
        <section>
          <h2>And this puts it into a project</h2>
          <p>The files land where your agents look for them. The command lists them, and asks before it replaces files that you have.</p>
          {/* No button to copy it: these names lead nowhere */}
          <div className="command"><code>{pull(rt.origin, "your-collection", "your-skill")}</code></div>
          <h2>What you get</h2>
          <ul>
            <li>A new version with every save. Compare any two, and restore an older one.</li>
            <li>Private by default. A read link opens one collection to someone without an account.</li>
            <li>Before you install or publish, a list of the scripts, hooks, commands and hidden characters in the files.</li>
            <li>An export of everything, at any time.</li>
          </ul>
          <h2>When git is better</h2>
          <p>Rules that belong to one repository should live in that repository. {name} is for what you use in many of them, and for sharing with people who do not work in your code.</p>
          <p>See what others share under <a href="/public">Public</a>, or read <a href="/security">how your files are protected</a>.</p>
        </section>
      </div>
    </Shell>
  );
}
