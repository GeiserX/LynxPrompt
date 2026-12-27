import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { LIMITS } from "../../packages/core/src/limits";
import { Filters, NoMatches } from "@/components/filters";

it("the search field takes every character, up to the limit of the server", () => {
  render(<Filters />);
  const pattern = new RegExp(`^(?:${screen.getByRole<HTMLInputElement>("searchbox").pattern})$`, "v");
  const max = LIMITS.searchCharacters;
  expect(["", "one\u2028two\u2029three", "\u{1f600}".repeat(max), "a".repeat(max + 1)].map((text) => pattern.test(text))).toEqual([true, true, true, false]);
});

it("a search without a result says where it looked", () => {
  const { rerender } = render(<NoMatches q="DATABASE_URL" all="/library" />);
  expect(screen.getByText(/^Every word has to be in the name or the description, not only in a file\. Try fewer words/)).toBeTruthy();
  rerender(<NoMatches all="/library" />);
  expect(screen.queryByText(/Every word/)).toBeNull();
});
