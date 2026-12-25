import type { OtherDraft, Session } from "@/lib/drafts";
import { Refusal } from "@/lib/api";
import { ago, count } from "@/lib/format";
import { Confirm } from "./controls";
import { Notice } from "./text";

type Props<T extends object> = {
  session: Session<T>; others: OtherDraft[]; setOthers: (others: OtherDraft[]) => void;
  what: string; now: number; busy: boolean; open: (other: OtherDraft) => void;
};

/** What other tabs wrote for the same page. */
export function MoreDrafts<T extends object>({ session, others, setOthers, what, now, busy, open }: Props<T>) {
  if (!others.length) return null;
  return (
    <Notice title={`${count(others.length, "more draft")} ${what}`}>
      <p>You wrote {others.length === 1 ? "it" : "them"} in another tab, which may still be open.</p>
      <ul className="plain">
        {others.map((other) => {
          const when = ago(new Date(other.savedAt), now);
          return (
            <li key={other.id} className="actions">
              <span>From {when}</span>
              <button type="button" className="small" disabled={busy} onClick={() => open(other)}>Open this draft<span className="sr"> from {when}</span></button>
              <Confirm title="Throw this draft away?" open={<>Throw it away<span className="sr">, the draft from {when}</span></>} openClass="quiet small" action="Throw it away" act={async () => {
                const how = await session.dropOther(other);
                if (how === "stays") throw new Refusal("draft_stays");
                setOthers(await session.others());
                if (how === "changed") throw new Refusal("not_found", { text: "The other tab changed this draft since you opened the page, so it is still here. Throw it away again if you do not need the new state either." });
              }}>
                <p>What is in it was never saved, and nobody can bring it back.</p>
              </Confirm>
            </li>
          );
        })}
      </ul>
    </Notice>
  );
}
