import { useEffect, useRef } from "react";
import type { Secrets } from "@/lib/secrets";
import { Findings } from "./review";
import { Notice } from "./text";

/** The question before a save that may send a password or a key. The clients ask it for the same facts. */
export function SecretsAsk({ found: { findings, texts }, save, disabled = false }: { found: Secrets; save: () => void; disabled?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  // It stands before the button that brought it, so the keyboard would pass it
  useEffect(() => box.current?.focus(), []);
  return (
    <div ref={box} tabIndex={-1} role="group" aria-label="This may contain a password or key">
      <Notice tone="error" title="This may contain a password or key">
        {findings.length > 0 && <Findings findings={findings} />}
        {texts.map((text) => <p key={text}>{text} looks like a password or key.</p>)}
        <p>Nothing is saved yet. What you save stays in the history and in backups, even after you remove it. Change it, or save it if it is not a secret.</p>
        <button type="button" disabled={disabled} onClick={save}>It is not a secret, save it</button>
      </Notice>
    </div>
  );
}
