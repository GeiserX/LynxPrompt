import { ExternalLink, Server } from "lucide-react";

// Tools that help someone run their own LynxPrompt instance, and the two ways
// to back the project directly. The tool links are referral links, so a small
// muted note at the end says so.
// Live links and policy: GeiserX/referrals (geiserx.github.io/referrals).

const TOOLS = [
  {
    name: "Hostinger VPS",
    href: "https://www.hostinger.com/vps-hosting?REFERRALCODE=ZETQINFOOMAB",
    helps: "a VPS to self-host LynxPrompt with Docker Compose",
    discount: "up to 20% off your first 12+ month plan for new customers (code ZETQINFOOMAB)",
  },
  {
    name: "Railway",
    href: "https://railway.com?referralCode=QfZlHJ",
    helps: "run the Docker image as a managed service",
    discount: "$20 credit when you upgrade to a paid plan",
  },
  {
    name: "Better Stack",
    href: "https://betterstack.com/?ref=b-kcns",
    helps: "uptime monitoring and alerts for your instance",
    discount: null,
  },
] as const;

const SPONSORS = [
  { name: "GitHub Sponsors", href: "https://github.com/sponsors/geiserx" },
  { name: "Buy Me a Coffee", href: "https://www.buymeacoffee.com/geiser" },
] as const;

const linkClass =
  "inline-flex items-center gap-1 font-medium text-foreground hover:underline";

export function UsefulToolsCard() {
  return (
    <section
      aria-labelledby="useful-tools-heading"
      className="mt-12 border-t pt-6 text-sm text-muted-foreground"
    >
      <h2
        id="useful-tools-heading"
        className="flex items-center gap-2 text-sm font-medium text-foreground"
      >
        <Server className="h-4 w-4" aria-hidden="true" />
        Useful tools &amp; hosting
      </h2>
      <p className="mt-2">
        Running your own LynxPrompt instance? These tools pair well with it:
      </p>

      <ul className="mt-3 space-y-1.5">
        {TOOLS.map((t) => (
          <li key={t.name}>
            <a
              href={t.href}
              target="_blank"
              rel="sponsored noopener noreferrer"
              className={linkClass}
            >
              {t.name}
              <ExternalLink className="h-3 w-3" aria-hidden="true" />
            </a>{" "}
            — {t.helps}
            {t.discount ? `; ${t.discount}` : ""}.
          </li>
        ))}
        <li>
          <a
            href="https://github.com/GeiserX/CashPilot"
            target="_blank"
            rel="noopener noreferrer"
            className={linkClass}
          >
            CashPilot
            <ExternalLink className="h-3 w-3" aria-hidden="true" />
          </a>{" "}
          — another project by the same author: a self-hosted dashboard that
          puts idle homelab hardware to work.
        </li>
        <li>
          More tools and discounts across GeiserX projects:{" "}
          <a
            href="https://geiserx.github.io/referrals/"
            target="_blank"
            rel="noopener noreferrer"
            className={linkClass}
          >
            geiserx.github.io/referrals
          </a>
          .
        </li>
      </ul>

      <h3 className="mt-5 font-medium text-foreground">Support</h3>
      <p className="mt-1">
        A star on{" "}
        <a
          href="https://github.com/GeiserX/LynxPrompt"
          target="_blank"
          rel="noopener noreferrer"
          className={linkClass}
        >
          GitHub
        </a>{" "}
        helps other people find LynxPrompt. You can also back it directly on{" "}
        {SPONSORS.map((s, i) => (
          <span key={s.name}>
            {i > 0 ? " or " : ""}
            <a
              href={s.href}
              target="_blank"
              rel="noopener noreferrer"
              className={linkClass}
            >
              {s.name}
            </a>
          </span>
        ))}
        .
      </p>

      <p className="mt-4 text-xs text-muted-foreground">
        Some links above are affiliate links: if you use them, the author may
        earn a small commission at no extra cost to you, which helps keep
        LynxPrompt maintained.
      </p>
    </section>
  );
}
