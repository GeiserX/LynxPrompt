"use client";

import { explain } from "@/lib/problems";

/** What the server could not show. `digest` is a code of src/server/web.ts, or a number that stands in the log. */
export default function PageFailed({ error }: { error: Error & { digest?: string } }) {
  const [code, seconds] = (error.digest ?? "").split(" ");
  const known = ["rate_limited", "unavailable", "invalid_credential"].includes(code);
  return (
    <main className="frame narrow" id="main">
      <title>This page did not load</title>
      <h1>This page did not load</h1>
      <p>{known ? explain(code, { retryAfterSeconds: Number(seconds) || 60 }) : "The server failed while it made this page. Nothing was changed."}</p>
      {!known && error.digest && <p className="muted">If it stays like this, give this number to the admin: <code>{error.digest}</code></p>}
      <div className="actions">
        <button type="button" className="primary" onClick={() => location.reload()}>Try again</button>
        <a className="button quiet" href="/">Go to the first page</a>
      </div>
    </main>
  );
}
