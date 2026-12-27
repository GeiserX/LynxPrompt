import { MANUAL, Shell, SOURCE } from "@/components/shell";
import { visitor } from "@/server/web";
import { LIMITS } from "../../../packages/core/src";

export default async function Security() {
  const { rt } = await visitor();
  return (
    <Shell title="Security" size="narrow" open={{ path: "/security", description: "How this server protects the files of its accounts, and what it cannot protect them from." }}>
      <div className="markdown">
        <h1>How your files are protected</h1>
        <h2>What it protects you from</h2>
        <ul>
          <li><strong>A stolen copy of the database.</strong> File contents, file names, notes and repository paths are encrypted before they are stored (AES-256-GCM). The key is not in the database.</li>
          <li><strong>Other accounts.</strong> What is private does not exist for others: an address that you cannot open answers like one that was never used. An admin inside the site cannot see the names or contents of private items.</li>
          <li><strong>A stolen token.</strong> A token ends after {LIMITS.tokenDaysDefault} days unless you choose otherwise, and after {LIMITS.tokenDaysMax} at the latest. It cannot publish, read old versions or change your settings.</li>
          <li><strong>Publishing by accident.</strong> Everything starts private. Before files become public, you see them with a list of what looks like a password.</li>
        </ul>
        <h2>What it does not protect you from</h2>
        <ul>
          <li><strong>Whoever runs this server.</strong> The running server holds the key, so its operator could read your files. Do not keep passwords or keys in them. If that is not enough for you, <a href={MANUAL}>run your own server</a>.</li>
          <li><strong>What is stored in the clear.</strong> A copy of the database shows these, and all dates:
            <ul>
              <li>your email address, the name of your account, and which GitHub or Google account you sign in with</li>
              <li>the names, descriptions and kinds of your items and collections</li>
              <li>the names, rights and last four characters of tokens and read links</li>
              <li>the name and network address of each computer that you signed in from with <code>lynxp</code></li>
              <li>the number and size of the files in each version, and how long its note and repository path are</li>
            </ul>
          </li>
          <li><strong>What a skill does on your computer.</strong> Nobody has checked the files that others share. This site lists scripts, hooks, commands and hidden characters, and that list can miss something. The install command runs none of the files. It asks before it writes those of someone else, and each new version of them, except for instructions such as <code>AGENTS.md</code>: it writes those without a question. Your agent can run or follow the files later, so read them first.</li>
        </ul>
        <h2>What leaves this server</h2>
        <p>Your files go nowhere. No text is sent to an AI service. The server talks to others only to send sign-in emails and, where it is set up, to GitHub, Google or Cloudflare during a sign-in. Pages inside your account load nothing from other hosts.</p>
        <h2>Deleting</h2>
        <p>What you delete is gone from the running server at once. Earlier backups keep a copy until the operator deletes them.</p>
        <h2>Found a problem?</h2>
        <p>Report it in private through <a href={`${SOURCE}/security/policy`}>the security policy of the project</a>{rt.site.contact && <>, or write to <a href={`mailto:${rt.site.contact}`}>the operator of this server</a></>}.</p>
      </div>
    </Shell>
  );
}
