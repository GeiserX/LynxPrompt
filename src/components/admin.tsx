"use client";

import { useState } from "react";
import { api, Refusal } from "@/lib/api";
import { useWork } from "./controls";
import { Notice } from "./text";

const GONE = "Nothing was changed. You are no longer an admin, or the account was deleted. Reload the page.";

/** A switch that shows what the server has stored, not what was clicked. */
function Switch({ on, label, whom, disabled, change }: { on: boolean; label: string; whom?: string; disabled?: boolean; change: (on: boolean) => Promise<boolean> }) {
  const [now, setNow] = useState(on);
  const [saved, setSaved] = useState(false);
  const { busy, error, run } = useWork();
  return (
    <>
      <label className="check"><input type="checkbox" checked={now} disabled={disabled || busy} onChange={(e) => { const next = e.target.checked; setSaved(false); void run(async () => { setNow(await change(next).catch((problem) => {
        // Only an admin gets this far, so what is gone is the role, or the account in this row
        throw problem instanceof Refusal && problem.code === "not_found" ? new Refusal("not_found", { text: GONE }) : problem;
      })); setSaved(true); }); }} /> <span>{label}{whom && <span className="sr">: {whom}</span>}</span></label>
      <p className="hint later" role="status">{saved && "Saved."}</p>
      {error && <Notice tone="error">{error}</Notice>}
    </>
  );
}

export const MayPublish = ({ id, on, whom }: { id: string; on: boolean; whom: string }) => (
  <Switch on={on} whom={whom} label="Can publish" change={async (canPublish) => (await api<{ canPublish: boolean }>("PATCH", `/admin/users/${id}`, { json: { canPublish } })).canPublish} />
);
export const SignupOpen = ({ on, closedByOperator }: { on: boolean; closedByOperator: boolean }) => (
  <Switch on={on} disabled={closedByOperator} label="Allow new accounts" change={async (signupOpen) => (await api<{ signupOpen: boolean }>("PATCH", "/admin/settings", { json: { signupOpen } })).signupOpen} />
);
