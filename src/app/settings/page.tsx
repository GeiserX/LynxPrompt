import { Shell } from "@/components/shell";
import { Download, SignOut } from "@/components/controls";
import { DeleteAccount, EverywhereOut, NameForm, Tokens } from "@/components/settings";
import { Email } from "@/components/text";
import { bytes, day } from "@/lib/format";
import { all, allCollections } from "@/server/lists";
import { listTokens } from "@/server/tokens";
import { signedIn } from "@/server/web";

export default async function Settings() {
  const { rt, who, me, storage } = await signedIn("/settings");
  const { contact } = rt.site;
  const [tokens, collections] = await Promise.all([all((paging) => listTokens(rt, who, true, paging)), allCollections(rt, who)]);
  return (
    <Shell title="Settings" current="settings" size="narrow">
      <h1>Settings</h1>
      <section className="panel" aria-labelledby="account">
        <h2 id="account">Account</h2>
        <p className="muted">{me.email ? <Email>{me.email}</Email> : "No email address"}, since {day(me.createdAt)}. {me.canPublish ? "You can publish collections." : <>You cannot publish until an admin of this server allows it.{contact && <> Write to <a href={`mailto:${contact}`}><Email>{contact}</Email></a>.</>}</>}</p>
        <NameForm name={me.name ?? ""} />
        <div className="actions"><SignOut className="" /><EverywhereOut /></div>
      </section>
      <section className="panel" aria-labelledby="storage">
        <h2 id="storage">Storage</h2>
        <p><label htmlFor="used">{bytes(storage.usedBytes)} of {bytes(storage.maxBytes)} used</label></p>
        <meter id="used" min={0} max={storage.maxBytes} high={storage.maxBytes * 0.9} value={storage.usedBytes} />
        <p className="hint">Every kept version counts. To make room, delete old versions in the history of an item.</p>
      </section>
      <section className="panel" aria-labelledby="tokens">
        <h2 id="tokens">Tokens and read links</h2>
        <p className="hint">A token is for a program. Everyone who has a read link can read its collection.</p>
        <Tokens origin={rt.origin} first={tokens} now={Date.now()} places={collections.map((c) => ({ id: c.id, name: c.name }))} />
      </section>
      <section className="panel" aria-labelledby="export">
        <h2 id="export">Export</h2>
        <p>A zip with one folder per item, as plain files. You can take it anywhere.</p>
        <p className="hint">Your copy is complete when the download finishes without an error and the zip opens. If it stops early, start again.</p>
        <div className="actions">
          <Download account={me.id} first="/me" links={[{ path: "/me/export", label: "Export with all versions" }, { path: "/me/export", query: { versions: "current" }, label: "Export current versions" }]} />
        </div>
      </section>
      <section className="panel" aria-labelledby="delete">
        <h2 id="delete">Delete the account</h2>
        <p>This deletes your account and everything in it from this server.</p>
        <DeleteAccount confirm={me.email ?? me.id} items={collections.reduce((sum, c) => sum + c.itemCount, 0)} />
      </section>
    </Shell>
  );
}
