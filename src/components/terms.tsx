"use client";

import { createContext, useContext } from "react";
import { Outside } from "./text";

const HasTerms = createContext(false);

/** Tells every question on the page whether this server has terms. */
export const Terms = ({ exist, children }: { exist: boolean; children: React.ReactNode }) => <HasTerms.Provider value={exist}>{children}</HasTerms.Provider>;

/** Belongs to every question before something becomes public. What others may do is in the text of the operator, never here. */
export const OthersMayUse = () => useContext(HasTerms) && (
  <p>For how others may use it, see <Outside href="/terms">the terms of this server</Outside>.</p>
);
