"use client";

import { useEffect, useRef } from "react";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { highlightSelectionMatches, search, searchKeymap } from "@codemirror/search";
import { EditorState } from "@codemirror/state";
import { drawSelection, EditorView, highlightActiveLine, highlightActiveLineGutter, highlightSpecialChars, keymap, lineNumbers } from "@codemirror/view";
import spec from "../../spec/findings.json";
import { codeOf } from "@/lib/hidden";

/** The nonce of this response: the editor makes its own style sheet. */
const nonce = () => document.querySelector<HTMLScriptElement>("script[nonce]")?.nonce ?? "";

type Props = { path: string; value: string; onChange: (text: string) => void; onSave: () => void };

/** One text file. Each path and each value from outside gets a new editor, with its own undo steps. */
export function CodeEditor({ path, value, onChange, onSave }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView>(null);
  const calls = useRef({ onChange, onSave });
  const known = useRef(value);
  useEffect(() => { calls.current = { onChange, onSave }; });
  useEffect(() => {
    if (view.current && known.current === value) return;
    view.current?.destroy();
    known.current = value;
    view.current = new EditorView({
      parent: box.current!,
      state: EditorState.create({
        doc: value,
        extensions: [
          EditorView.cspNonce.of(nonce()),
          // A file keeps the line ends that it came with
          /\r\n/.test(value) && !/[^\r]\n/.test(value) ? EditorState.lineSeparator.of("\r\n") : [],
          lineNumbers(), highlightActiveLine(), highlightActiveLineGutter(), drawSelection(), history(), search({ top: true }), highlightSelectionMatches(),
          highlightSpecialChars({
            specialChars: new RegExp(spec.hiddenInText, "gu"),
            render: (code) => Object.assign(document.createElement("span"), { className: "cm-specialChar", textContent: codeOf(String.fromCodePoint(code)), title: "A character that is not visible" }),
          }),
          EditorView.lineWrapping,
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
  }, [path, value]);
  useEffect(() => () => { view.current?.destroy(); view.current = null; }, []);
  return <div className="editor" ref={box} />;
}
