"use client";

import { useEffect, useState } from "react";
import { Notice } from "@/components/text";
import { countDrafts } from "@/lib/drafts";
import { count } from "@/lib/format";

/**
 * A sign-in takes the drafts of every other account out of this browser, because
 * somebody else can sit here now. The page knows an address and the browser knows
 * ids, so nobody can tell yet whose the drafts are.
 */
export function DraftsHere() {
  const [drafts, setDrafts] = useState(0);
  useEffect(() => { void countDrafts().then(setDrafts); }, []);
  if (!drafts) return null;
  const [one, them] = drafts === 1 ? [true, "it"] : [false, "them"];
  return (
    <Notice title={`${count(drafts, "unsaved draft")} ${one ? "is" : "are"} kept in this browser`}>
      <p>{one ? "If another account wrote it, this sign-in deletes it." : "This sign-in deletes those that another account wrote."} To keep {them}, sign in as that account and save {them} first.</p>
    </Notice>
  );
}
