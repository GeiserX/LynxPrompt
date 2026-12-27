"use client";

import { useEffect, useRef, useState } from "react";
import { isZip, readEntries, readPicked, type Drop } from "@/lib/drop";
import type { Left } from "@/lib/files";
import { count } from "@/lib/format";
import { visible } from "@/lib/hidden";
import { useWork } from "./controls";
import { Name, Notice } from "./text";

/** Takes a folder, a zip or files, dropped anywhere on the page or picked with a button. */
export function DropZone({ title, onFiles }: { title: string; onFiles: (dropped: Drop) => void }) {
  const { busy, error, run } = useWork();
  const [over, setOver] = useState(false);
  const folder = useRef<HTMLInputElement>(null);
  const files = useRef<HTMLInputElement>(null);
  const take = useRef((_: () => Promise<Drop>) => {});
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

/** What the drop held and no item has, so nothing goes away unseen. */
export function LeftOut({ left: { junk, rest, zipped = [] }, open = false, saveFirst = false }: { left: Left; /** Shows the names at once. */ open?: boolean; /** The page has no room for more files before the save. */ saveFirst?: boolean }) {
  const isExport = rest.some((path) => /(^|\/)account\.json$/.test(path)) && rest.some((path) => /(^|\/)items\/[^/]+\/item\.json$/.test(path));
  const inZip = new Set(zipped);
  const loose = rest.filter((path) => !inZip.has(path));
  return (
    <>
      {junk.length > 0 && (
        <Notice title={`${count(junk.length, "file or folder", "files and folders")} left out`}>
          <p>Created by the operating system, git or a package manager: <span className="mono small">{junk.slice(0, 20).map(visible).join(", ")}{junk.length > 20 && ` and ${junk.length - 20} more`}</span></p>
        </Notice>
      )}
      {rest.length > 0 && (
        <Notice title={`${count(rest.length, "file")} not used`}>
          {isExport ? (
            <p>This is an export of LynxPrompt. The page cannot read it back in as a whole, and takes every old version for an item of its own. To bring one item back, unzip the export and choose the files of one version alone: the folder with the highest number in <span className="mono">versions</span> of that item, or the file in it.</p>
          ) : (
            <>
              {(zipped.length > 0 || loose.some((path) => path.includes("/"))) && <p>Not part of a skill, and in a place where no agent looks.</p>}
              {loose.some((path) => !path.includes("/")) && <p>A file that is not text can only be saved as a part of a skill.</p>}
              {loose.some((path) => path.includes("/") && !isZip(path)) && <p>To add a text file, {saveFirst && "save first, then "}choose the file itself.</p>}
              {loose.some(isZip) && <p>A zip in a folder is not opened. To add it, {saveFirst && "save first, then "}choose the zip itself.</p>}
              {zipped.length > 0 && <p>To add a file that came in a zip, {saveFirst && "save first, then "}unzip it and choose the file itself.</p>}
            </>
          )}
          <details open={open || undefined}><summary>Show them</summary><ul className="mono small">{rest.slice(0, 500).map((path) => <li key={path}><Name>{path}</Name></li>)}{rest.length > 500 && <li>and {rest.length - 500} more</li>}</ul></details>
        </Notice>
      )}
    </>
  );
}
