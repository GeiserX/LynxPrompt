import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { SupportProjectCard } from "@/components/support-project-card";

// The hosting links are referral links: one short note must come before them,
// each must say what the user gets, and each must carry rel="sponsored".

describe("SupportProjectCard", () => {
  it("says the links are referral links before the first link", () => {
    const { container } = render(<SupportProjectCard />);
    const html = container.innerHTML;
    const note = html.indexOf("Some links below are referral links");
    expect(note).toBeGreaterThan(-1);
    expect(html.indexOf("<a ")).toBeGreaterThan(note);
    expect(html).not.toContain("Disclosure.");
  });

  it("leads each hosting link with the user's offer and marks it sponsored", () => {
    render(<SupportProjectCard />);
    expect(screen.getByText("Up to 20% off your first 12+ month plan")).toBeTruthy();
    expect(screen.getByText("$20 credit")).toBeTruthy();
    expect(screen.getByText(/when you upgrade to a paid plan/)).toBeTruthy();
    for (const name of ["Hostinger VPS", "Railway"]) {
      const link = screen.getByRole("link", { name: new RegExp(name) });
      expect(link.getAttribute("rel")).toContain("sponsored");
    }
  });

  it("links the referrals hub, CashPilot and the direct sponsors", () => {
    render(<SupportProjectCard />);
    const hrefs = screen.getAllByRole("link").map((a) => a.getAttribute("href"));
    expect(hrefs).toEqual(
      expect.arrayContaining([
        "https://geiserx.github.io/referrals/",
        "https://github.com/GeiserX/CashPilot",
        "https://github.com/sponsors/geiserx",
        "https://www.buymeacoffee.com/geiser",
      ]),
    );
    expect(hrefs.some((h) => h?.includes("patreon"))).toBe(false);
  });
});
