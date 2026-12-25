/** Files or an edit that a rule refuses: `code` and `details` as errors.json has them. */
export class Refused extends Error {
  constructor(
    readonly code: "path_refused" | "archive_refused" | "junk_files" | "kind_refused" | "edit_refused" | "limit_exceeded",
    readonly details: Record<string, unknown>
  ) {
    // The message has no path in it: messages reach logs, and a path is content.
    super(code);
    this.name = "Refused";
  }
}
