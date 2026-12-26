import { MayPublish, SignupOpen } from "@/components/admin";
import { Shell } from "@/components/shell";
import { Email, Name, When } from "@/components/text";
import { bytes, number } from "@/lib/format";
import { visible } from "@/lib/hidden";
import { getSettings, listUsers } from "@/server/admin";
import { address, listQuery, shown, signedIn } from "@/server/web";
import { LIMITS } from "../../../packages/core/src";

export default async function Admin({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { rt, who } = await signedIn("/admin");
  const { q, cursor } = listQuery(await searchParams);
  const [settings, users] = await shown(Promise.all([getSettings(rt, who), listUsers(rt, who, q, { limit: 50, cursor })]));
  const now = Date.now();
  return (
    <Shell title="Admin" current="admin">
      <h1>Admin</h1>
      <p className="muted">Accounts and two switches. An admin sees no name and no content of an item.</p>
      <section className="panel" aria-labelledby="server">
        <h2 id="server">Server</h2>
        <p>{bytes(settings.storedBytes)} of {bytes(settings.maxBytes)} used by all accounts</p>
        <meter min={0} max={settings.maxBytes} high={settings.maxBytes * 0.9} value={settings.storedBytes} aria-label="Storage of the server" />
        <div className="stack"><SignupOpen on={settings.signupOpen} closedByOperator={settings.signupClosedByOperator} /></div>
        {settings.signupClosedByOperator && <p className="hint">The operator closed sign-up with ALLOW_SIGNUP. Only the settings of the server can open it.</p>}
      </section>
      <section aria-labelledby="accounts">
        <h2 id="accounts">Accounts</h2>
        <form className="row" role="search">
          <div className="grow"><input type="search" name="q" defaultValue={q} aria-label="Search names and mail addresses" placeholder="Search names and mail addresses" maxLength={LIMITS.searchCharacters} /></div>
          <button type="submit">Search</button>
        </form>
        {users.data.length ? (
          <div className="table" tabIndex={0} role="region" aria-label="Accounts">
            <table>
              <thead><tr><th>Account</th><th>Items</th><th>Storage</th><th>Joined</th><th>Last sign-in</th><th>Publishing</th></tr></thead>
              <tbody>
                {users.data.map((u) => (
                  <tr key={u.id}>
                    <td>{u.name && <Name>{u.name}</Name>} {u.role === "admin" && <span className="kind">Admin</span>}<br /><small className="muted">{u.email ? <Email>{u.email}</Email> : "no mail address"}</small></td>
                    <td>{number(u.itemCount)}</td>
                    <td className="nowrap">{bytes(u.storedBytes)}</td>
                    <td className="nowrap"><When at={u.createdAt} now={now} /></td>
                    <td className="nowrap">{u.lastLoginAt ? <When at={u.lastLoginAt} now={now} /> : "never"}</td>
                    <td className="nowrap"><MayPublish key={`${u.id}${u.canPublish}`} id={u.id} on={u.canPublish} whom={visible(u.name ?? u.email ?? u.id)} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p>{q ? "Nobody fits. Try a part of the name or address." : "That was the last one."}</p>}
        {users.nextCursor && <p className="more"><a className="button" href={address("/admin", { q, cursor: users.nextCursor })}>Next page</a></p>}
      </section>
    </Shell>
  );
}
