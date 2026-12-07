import { ExternalLink, Heart, Server } from "lucide-react";

// Ways to host LynxPrompt and to back the project. The hosting links are
// affiliate links, so the disclosure sits right above them in normal text.
// Live links and policy: GeiserX/referrals (geiserx.github.io/referrals).

const HOSTING = [
  {
    name: "Hostinger VPS",
    href: "https://www.hostinger.com/vps-hosting?REFERRALCODE=ZETQINFOOMAB",
    offer: "Up to 20% off your first plan",
    note: "a VPS to run LynxPrompt with Docker Compose (new customers, plans of 12 months or more)",
  },
  {
    name: "Railway",
    href: "https://railway.com?referralCode=QfZlHJ",
    offer: "$20 of credit",
    note: "a managed service, no server to look after (the credit arrives once you upgrade to a paid plan)",
  },
] as const;

const SPONSORS = [
  { name: "GitHub Sponsors", href: "https://github.com/sponsors/geiserx" },
  { name: "Patreon", href: "https://www.patreon.com/geiser" },
  { name: "Buy Me a Coffee", href: "https://www.buymeacoffee.com/geiser" },
] as const;

const linkClass =
  "inline-flex items-center gap-1 font-medium text-primary hover:underline";

export function SupportProjectCard() {
  return (
    <section
      aria-labelledby="support-project-heading"
      className="mt-12 rounded-xl border bg-card p-6 text-sm"
    >
      <h2
        id="support-project-heading"
        className="flex items-center gap-2 text-base font-semibold"
      >
        <Heart className="h-4 w-4 text-primary" aria-hidden="true" />
        Host LynxPrompt, support the project
      </h2>
      <p className="mt-2 text-muted-foreground">
        LynxPrompt is free and open source, built and maintained by one
        developer.
      </p>

      <div className="mt-5 grid gap-6 md:grid-cols-2">
        <div>
          <h3 className="flex items-center gap-2 font-medium">
            <Server className="h-4 w-4" aria-hidden="true" />
            Run your own instance
          </h3>
          <p className="mt-2 text-muted-foreground">
            <strong className="text-foreground">Disclosure.</strong> These
            hosting links are affiliate links: if you sign up through them, the
            maintainer earns a commission at no extra cost to you.
          </p>
          <ul className="mt-3 space-y-2">
            {HOSTING.map((h) => (
              <li key={h.name}>
                <span className="font-medium text-foreground">{h.offer}</span>{" "}
                on{" "}
                <a
                  href={h.href}
                  target="_blank"
                  rel="sponsored noopener noreferrer"
                  className={linkClass}
                >
                  {h.name}
                  <ExternalLink className="h-3 w-3" aria-hidden="true" />
                </a>
                <span className="text-muted-foreground">: {h.note}.</span>
              </li>
            ))}
          </ul>
          <p className="mt-3 text-muted-foreground">
            Every offer and way to support GeiserX is listed at{" "}
            <a
              href="https://geiserx.github.io/referrals/"
              target="_blank"
              rel="noopener noreferrer"
              className={linkClass}
            >
              geiserx.github.io/referrals
            </a>
            .
          </p>
        </div>

        <div>
          <h3 className="font-medium">Back the work</h3>
          <p className="mt-2 text-muted-foreground">
            A star on{" "}
            <a
              href="https://github.com/GeiserX/LynxPrompt"
              target="_blank"
              rel="noopener noreferrer"
              className={linkClass}
            >
              GitHub
            </a>{" "}
            helps other people find LynxPrompt. You can also back it directly:
          </p>
          <ul className="mt-3 flex flex-wrap gap-x-4 gap-y-2">
            {SPONSORS.map((s) => (
              <li key={s.name}>
                <a
                  href={s.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={linkClass}
                >
                  {s.name}
                </a>
              </li>
            ))}
          </ul>
          <p className="mt-3 text-muted-foreground">
            <a
              href="https://github.com/GeiserX/CashPilot"
              target="_blank"
              rel="noopener noreferrer"
              className={linkClass}
            >
              CashPilot
            </a>{" "}
            is a self-hosted dashboard that runs passive-income apps on hardware
            you already have. What it earns depends on your country, ISP and
            hardware. Its sign-up links are referral links that also support
            these projects.
          </p>
        </div>
      </div>
    </section>
  );
}
