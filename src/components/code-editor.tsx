"use client";

import { useEffect, useLayoutEffect, useRef } from "react";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { highlightSelectionMatches, search, searchKeymap } from "@codemirror/search";
import { Compartment, EditorState } from "@codemirror/state";
import { drawSelection, EditorView, highlightActiveLine, highlightActiveLineGutter, highlightSpecialChars, keymap, lineNumbers } from "@codemirror/view";
import spec from "../../spec/findings.json";
import { codeOf } from "@/lib/hidden";

/** The nonce of this response: the editor makes its own style sheet. */
const nonce = () => document.querySelector<HTMLScriptElement>("script[nonce]")?.nonce ?? "";

/** While the bar with the save button covers the end of the editor, the line with the cursor stays above it. */
const aboveTheBar = EditorView.scrollMargins.of((view) => {
  const top = document.querySelector(".savebar")?.getBoundingClientRect().top ?? Infinity;
  return top < view.dom.getBoundingClientRect().bottom ? { bottom: window.innerHeight - top } : null;
});

/** The words of the search, as the rest of the site writes them. */
const WORDS = EditorState.phrases.of({
  next: "Next", previous: "Previous", all: "Select all", "match case": "Match case", regexp: "Regular expression", "by word": "Whole words",
  replace: "Replace", "replace all": "Replace all", close: "Close", go: "Go",
});

/** A file keeps the line ends that it came with. When they are mixed, each `\r` stays where it is and is shown. */
const lineEnd = (text: string) => (/\r\n/.test(text) && !/(^|[^\r])\n|\r(?!\n)/.test(text) ? "\r\n" : "\n");
// The end of a line too, not only what is hidden inside of one
const SPECIAL = new RegExp(`\\r|${spec.hiddenInText}`, "gu");

type Props = { path: string; value: string; /** Shown, and closed for changes. */ frozen: boolean; onChange: (text: string) => void; onSave: () => void };

/** One text file. The caller gives each path a `key`. A value from outside gets a new editor too, with its own undo steps. */
export function CodeEditor({ path, value, frozen, onChange, onSave }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView>(null);
  const calls = useRef({ onChange, onSave });
  const known = useRef(value);
  const lock = useRef(new Compartment());
  const isFrozen = useRef(frozen);
  // Before the next key: a save takes what stands here, and nothing is written after it
  useLayoutEffect(() => { calls.current = { onChange, onSave }; });
  useLayoutEffect(() => {
    isFrozen.current = frozen;
    view.current?.dispatch({ effects: lock.current.reconfigure(EditorState.readOnly.of(frozen)) });
  }, [frozen]);
  // In the same commit as the text, so that no key comes in between
  useLayoutEffect(() => {
    if (view.current && known.current === value) return;
    view.current?.destroy();
    known.current = value;
    const end = lineEnd(value);
    view.current = new EditorView({
      parent: box.current!,
      state: EditorState.create({
        doc: value,
        extensions: [
          EditorView.cspNonce.of(nonce()),
          EditorState.lineSeparator.of(end),
          EditorView.clipboardInputFilter.of((text) => text.replace(/\r\n?|\n/g, end)),
          lock.current.of(EditorState.readOnly.of(isFrozen.current)),
          lineNumbers(), highlightActiveLine(), highlightActiveLineGutter(), drawSelection(), history(), search({ top: true }), WORDS, highlightSelectionMatches(),
          highlightSpecialChars({
            specialChars: SPECIAL,
            render: (code) => Object.assign(document.createElement("span"), { className: "cm-specialChar", textContent: codeOf(String.fromCodePoint(code)), title: code === 13 ? "A Windows line ending" : "A character that is not visible" }),
          }),
          EditorView.lineWrapping, aboveTheBar,
          EditorView.contentAttributes.of({ "aria-label": `Text of ${path}`, spellcheck: "false", autocapitalize: "off", autocorrect: "off" }),
          // Tab moves on to the next control, as everywhere else. Escape first, then Tab, also leaves the search.
          keymap.of([{ key: "Mod-s", preventDefault: true, run: () => { calls.current.onSave(); return true; } }, ...searchKeymap, ...historyKeymap, ...defaultKeymap]),
          EditorView.updateListener.of((update) => {
            if (!update.docChanged) return;
            known.current = update.state.sliceDoc();
            calls.current.onChange(known.current);
          }),
        ],
      }),
    });
    // `path` stays the same as long as the editor does
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  useEffect(() => () => { view.current?.destroy(); view.current = null; }, []);
  return <div className="editor" ref={box} />;
}
