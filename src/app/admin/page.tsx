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
      <p className="muted">Admins cannot see the names or contents of private items.</p>
      <section className="panel" aria-labelledby="server">
        <h2 id="server">Server</h2>
        <p>{bytes(settings.storedBytes)} of {bytes(settings.maxBytes)} used by all accounts</p>
        <meter min={0} max={settings.maxBytes} high={settings.maxBytes * 0.9} value={settings.storedBytes} aria-label="Storage of the server" />
        <div className="stack"><SignupOpen on={settings.signupOpen} closedByOperator={settings.signupClosedByOperator} /></div>
        <p className="hint">{settings.signupClosedByOperator ? "The operator closed sign-up with ALLOW_SIGNUP. Only the settings of the server can open it." : "While it is ticked, anyone who can open this site can create an account. To let in one person, clear it after their first sign-in."}</p>
      </section>
      <section aria-labelledby="accounts">
        <h2 id="accounts">Accounts</h2>
        <p className="hint">An admin needs the tick for publishing too. When you clear it, what the account has published is no longer public.</p>
        <form className="row" role="search">
          <div className="grow"><input type="search" name="q" defaultValue={q} aria-label="Search names and email addresses" placeholder="Search names and email addresses" pattern={`.{0,${LIMITS.searchCharacters}}`} title={`At most ${LIMITS.searchCharacters} characters`} /></div>
          <button type="submit">Search</button>
        </form>
        {users.data.length ? (
          <div className="table" tabIndex={0} role="group" aria-label="Accounts">
            <table>
              <thead><tr><th>Account</th><th>Items</th><th>Storage</th><th>Joined</th><th>Last sign-in</th><th>Publishing</th></tr></thead>
              <tbody>
                {users.data.map((u) => (
                  <tr key={u.id}>
                    <td className="words">{(u.name || u.role === "admin") && <>{u.name && <Name>{u.name}</Name>} {u.role === "admin" && <span className="kind">Admin</span>}<br /></>}<small className="muted">{u.email ? <Email>{u.email}</Email> : "no email address"}</small></td>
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
        ) : <p>{q ? "No matches. Try a part of the name or email address." : "There are no more."}</p>}
        {users.nextCursor && <p className="more"><a className="button" href={address("/admin", { q, cursor: users.nextCursor })}>Next page</a></p>}
      </section>
    </Shell>
  );
}
