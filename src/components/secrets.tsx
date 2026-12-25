import type { Finding } from "../../packages/core/src/findings";
import { Findings, looksSecret } from "./review";
import { Notice } from "./text";

/** The question before a save that may send a password or a key. The clients ask it for the same facts. `texts` names what else looks like one. */
export function SecretsAsk({ findings, texts, save, disabled }: { findings: Finding[]; texts: string[]; save: () => void; disabled: boolean }) {
  const found = findings.filter(looksSecret);
  return (
    <Notice tone="error" title="This may hold a password or a key">
      {found.length > 0 && <Findings findings={found} />}
      {texts.map((text) => <p key={text}>{text} looks like one.</p>)}
      <p>Nothing is saved yet. What you save stays in the history and in backups, also after you take it out of the files. Change it above, or save it when it is no secret.</p>
      <button type="button" disabled={disabled} onClick={save}>It is no secret, save it</button>
    </Notice>
  );
}
