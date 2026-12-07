import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { SupportProjectCard } from "@/components/support-project-card";

// The hosting links are affiliate links: the disclosure must come before them,
// each must say what the user gets, and each must carry rel="sponsored".

describe("SupportProjectCard", () => {
  it("discloses the affiliate links before the first one", () => {
    const { container } = render(<SupportProjectCard />);
    const html = container.innerHTML;
    const disclosure = html.indexOf("Disclosure.");
    const firstAffiliate = html.indexOf("REFERRALCODE=");
    expect(disclosure).toBeGreaterThan(-1);
    expect(firstAffiliate).toBeGreaterThan(disclosure);
  });

  it("leads each hosting link with the user's offer and marks it sponsored", () => {
    render(<SupportProjectCard />);
    expect(screen.getByText("Up to 20% off your first plan")).toBeTruthy();
    expect(screen.getByText("$20 of credit")).toBeTruthy();
    expect(screen.getByText(/once you upgrade to a paid plan/)).toBeTruthy();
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
        "https://www.patreon.com/geiser",
        "https://www.buymeacoffee.com/geiser",
      ]),
    );
  });
});
