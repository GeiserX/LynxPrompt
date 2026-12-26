import type { Line } from "./text";

/** How a client talks to its person. Every line went through `visible`. */
export type Ui = {
  /** Yes or no, or null when nobody is there to answer. Null is never a yes. After an abort of `signal` nobody waits for the answer, so the question can go. */
  ask(question: Line, about: Line[], signal?: AbortSignal): Promise<boolean | null>;
  tell(line: Line): void;
};
