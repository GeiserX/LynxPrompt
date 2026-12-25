"use client";

import { useEffect, useRef, useState } from "react";
import { readEntries, readPicked, type Dropped } from "@/lib/drop";
import { useWork } from "./controls";
import { Notice } from "./text";

/** Takes a folder, a zip or files, dropped anywhere on the page or picked with a button. */
export function DropZone({ title, onFiles }: { title: string; onFiles: (dropped: Dropped) => void }) {
  const { busy, error, run } = useWork();
  const [over, setOver] = useState(false);
  const folder = useRef<HTMLInputElement>(null);
  const files = useRef<HTMLInputElement>(null);
  const take = useRef((_: () => Promise<Dropped>) => {});
  // It reads only what it takes: one at a time
  useEffect(() => {
    take.current = (reading) => void run(async () => onFiles(await reading()));
  });
  useEffect(() => {
    folder.current?.setAttribute("webkitdirectory", "");
    const isFiles = (event: DragEvent) => event.dataTransfer?.types.includes("Files");
    const drag = (event: DragEvent) => {
      if (!isFiles(event)) return;
      event.preventDefault();
      setOver(event.type !== "dragleave" || event.relatedTarget !== null);
    };
    const drop = (event: DragEvent) => {
      if (!isFiles(event)) return;
      event.preventDefault();
      setOver(false);
      // The browser empties the list as soon as this function waits
      const entries = [...event.dataTransfer!.items].map((item) => item.webkitGetAsEntry()).filter((entry) => entry !== null);
      const list = [...event.dataTransfer!.files];
      take.current(() => (entries.length ? readEntries(entries) : readPicked(list)));
    };
    const events = ["dragenter", "dragover", "dragleave"] as const;
    events.forEach((name) => document.addEventListener(name, drag));
    document.addEventListener("drop", drop);
    return () => {
      events.forEach((name) => document.removeEventListener(name, drag));
      document.removeEventListener("drop", drop);
    };
  }, []);
  const picked = (event: React.ChangeEvent<HTMLInputElement>) => {
    const list = [...(event.target.files ?? [])];
    event.target.value = "";
    if (list.length) take.current(() => readPicked(list));
  };
  return (
    <section className={over ? "drop over" : "drop"} aria-label="Add files">
      <h2>{title}</h2>
      <p role="status">{busy && "Reading the files…"}</p>
      <p className="muted">A folder with one skill or many, a zip, or a single file such as AGENTS.md.</p>
      <div className="actions">
        <button type="button" className="primary" disabled={busy} onClick={() => folder.current?.click()}>Choose a folder</button>
        <button type="button" disabled={busy} onClick={() => files.current?.click()}>Choose files or a zip</button>
      </div>
      <input ref={folder} type="file" multiple hidden onChange={picked} data-testid="folder" />
      <input ref={files} type="file" multiple hidden onChange={picked} data-testid="files" />
      {error && <Notice tone="error">{error}</Notice>}
    </section>
  );
}
