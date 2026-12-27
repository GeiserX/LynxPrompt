import { readFileSync } from "node:fs";
import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { FileView } from "@/components/file-view";
import type { FileContent } from "../../packages/core/src/paths";

const file = (path: string, text: string): FileContent => ({ path, data: new TextEncoder().encode(text), executable: false });

it("a tap on a file leads a phone to the file", () => {
  render(<FileView files={[file("SKILL.md", "# a"), file("a.txt", "a")]} open="SKILL.md" source={false} link={({ file: path }) => `/c/c/i?file=${path}`} />);
  for (const name of ["a.txt", "Source"]) {
    const { hash } = screen.getByRole<HTMLAnchorElement>("link", { name });
    expect(document.querySelector(`${hash}.phone`)!.parentElement!.className).toBe("sheet");
  }
  // What is not displayed is no place to go to, so a wide window stays at the top
  const css = readFileSync("src/app/globals.css", "utf8");
  const [wide, narrow] = css.split("@media (max-width: 40rem)");
  expect([wide.includes(".phone { display: none; }"), narrow.includes(".phone { display: block; }")]).toEqual([true, true]);
});
