import { describe, it, expect } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { UsefulToolsCard } from "@/components/useful-tools-card";

// The tool links are referral links: each says how it helps a self-hoster,
// carries rel="sponsored", and a small muted note after them says so.
// "Support" holds only GitHub Sponsors and Buy Me a Coffee.

describe("UsefulToolsCard", () => {
  it("leads with useful tools and their offers, each marked sponsored", () => {
    render(<UsefulToolsCard />);
    expect(
      screen.getByRole("heading", { name: "Useful tools & hosting" }),
    ).toBeTruthy();
    expect(screen.getByText(/up to 20% off your first 12\+ month plan/)).toBeTruthy();
    expect(screen.getByText(/\$20 credit when you upgrade to a paid plan/)).toBeTruthy();
    const expected: Record<string, string> = {
      "Hostinger VPS": "https://www.hostinger.com/vps-hosting?REFERRALCODE=ZETQINFOOMAB",
      Railway: "https://railway.com?referralCode=QfZlHJ",
      "Better Stack": "https://betterstack.com/?ref=b-kcns",
    };
    for (const [name, href] of Object.entries(expected)) {
      const link = screen.getByRole("link", { name: new RegExp(name) });
      expect(link.getAttribute("href")).toBe(href);
      expect(link.getAttribute("rel")).toContain("sponsored");
    }
  });

  it("puts the affiliate note in small muted text after the last link", () => {
    const { container } = render(<UsefulToolsCard />);
    const note = screen.getByText(/Some links above are affiliate links/);
    expect(note.className).toContain("text-xs");
    expect(note.className).toContain("text-muted-foreground");
    const html = container.innerHTML;
    expect(html.indexOf("Some links above are affiliate links")).toBeGreaterThan(
      html.lastIndexOf("<a "),
    );
    expect(html).not.toContain("Disclosure.");
  });

  it("keeps Support to GitHub Sponsors and Buy Me a Coffee", () => {
    render(<UsefulToolsCard />);
    const support = screen.getByRole("heading", { name: "Support" }).nextElementSibling as HTMLElement;
    const supportHrefs = within(support)
      .getAllByRole("link")
      .map((a) => a.getAttribute("href"));
    expect(supportHrefs).toEqual([
      "https://github.com/GeiserX/LynxPrompt",
      "https://github.com/sponsors/geiserx",
      "https://www.buymeacoffee.com/geiser",
    ]);
  });

  it("links only the tools, CashPilot, the referrals hub and direct support", () => {
    render(<UsefulToolsCard />);
    const hrefs = screen.getAllByRole("link").map((a) => a.getAttribute("href"));
    expect(hrefs).toEqual([
      "https://www.hostinger.com/vps-hosting?REFERRALCODE=ZETQINFOOMAB",
      "https://railway.com?referralCode=QfZlHJ",
      "https://betterstack.com/?ref=b-kcns",
      "https://github.com/GeiserX/CashPilot",
      "https://geiserx.github.io/referrals/",
      "https://github.com/GeiserX/LynxPrompt",
      "https://github.com/sponsors/geiserx",
      "https://www.buymeacoffee.com/geiser",
    ]);
  });
});
