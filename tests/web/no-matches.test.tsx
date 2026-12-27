import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { NoMatches } from "@/components/filters";

it("a search without a result says where it looked", () => {
  const { rerender } = render(<NoMatches q="DATABASE_URL" all="/library" />);
  expect(screen.getByText(/^Every word has to be in the name or the description, not only in a file\. Try fewer words/)).toBeTruthy();
  rerender(<NoMatches all="/library" />);
  expect(screen.queryByText(/Every word/)).toBeNull();
});
