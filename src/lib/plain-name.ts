import { HIDDEN } from "../../packages/core/src/paths";

/** The name for a person in a file name that every system takes: letters and digits only, with hyphens between them. Empty when nothing is left. */
export function plainName(name: string): string {
  const plain = name.normalize("NFC").replace(new RegExp(HIDDEN, "gu"), "").replace(/[^\p{L}\p{M}\p{N}]+/gu, "-");
  return [...plain].slice(0, 40).join("").split("-").filter(Boolean).join("-");
}
