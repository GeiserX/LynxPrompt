"use client";

import { useState } from "react";
import { api } from "@/lib/api";
import { useWork } from "./controls";
import { Notice } from "./text";

/** A switch that shows what the server has stored, not what was clicked. */
function Switch({ on, label, whom, disabled, change }: { on: boolean; label: string; whom?: string; disabled?: boolean; change: (on: boolean) => Promise<boolean> }) {
  const [now, setNow] = useState(on);
  const { busy, error, run } = useWork();
  return (
    <>
      <label className="check"><input type="checkbox" checked={now} disabled={disabled || busy} onChange={(e) => { const next = e.target.checked; void run(async () => setNow(await change(next))); }} /> <span>{label}{whom && <span className="sr">: {whom}</span>}</span></label>
      {error && <Notice tone="error">{error}</Notice>}
    </>
  );
}

export const MayPublish = ({ id, on, whom }: { id: string; on: boolean; whom: string }) => (
  <Switch on={on} whom={whom} label="May publish" change={async (canPublish) => (await api<{ canPublish: boolean }>("PATCH", `/admin/users/${id}`, { json: { canPublish } })).canPublish} />
);
export const SignupOpen = ({ on, closedByOperator }: { on: boolean; closedByOperator: boolean }) => (
  <Switch on={on} disabled={closedByOperator} label="New people can make an account" change={async (signupOpen) => (await api<{ signupOpen: boolean }>("PATCH", "/admin/settings", { json: { signupOpen } })).signupOpen} />
);
