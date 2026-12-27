/**
 * The only way the server writes to its log. An error is named by its class and
 * code: its message can quote a row, an address or a token.
 */
export function logError(where: string, error?: unknown): void {
  const { name, code, column, rowId } = (error ?? {}) as { name?: string; code?: string; column?: string; rowId?: string };
  console.error(["[lynxprompt]", where, name ?? (error ? typeof error : undefined), code, column, rowId].filter((part) => typeof part === "string").join(" "));
}
