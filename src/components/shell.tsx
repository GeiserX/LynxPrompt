import { cookies, headers } from "next/headers";
import { NOBODY } from "@/lib/api";
import { analytics } from "@/lib/env";
import { visible } from "@/lib/hidden";
import { visitor } from "@/server/web";
import { Menu, SignOut, ThemeButton, Tidy, Visit } from "./controls";
import { Terms } from "./terms";
import { Email, Name } from "./text";

export const MANUAL = "https://geiserx.github.io/LynxPrompt/";
export const SOURCE = "https://github.com/GeiserX/LynxPrompt";

export const themeNow = async () => ((await cookies()).get("theme")?.value === "light" ? "light" : "dark");

type Place = "library" | "new" | "public" | "settings" | "admin" | "signin";
type Props = {
  title: string;
  current?: Place;
  /** A page that search engines may list. */
  open?: { path: string; description: string };
  /** For forms and text. Lists and files take the whole width. */
  size?: "narrow";
  children: React.ReactNode;
};

/**
 * The frame of a page whose address holds a secret: no link to another server,
 * nothing that counts, and no look into the database.
 */
export const Bare = ({ name, title, children }: { name: string; title: string; children: React.ReactNode }) => (
  <>
    <title>{`${title} · ${name}`}</title>
    <meta name="robots" content="noindex" />
    <header className="top">
      <div className="frame">
        <a className="brand" href="/">
          <img src="/lynx-mark.png" width="26" height="26" alt="" />
          <span>{name}</span>
        </a>
      </div>
    </header>
    <main id="main" className="frame narrow">{children}</main>
  </>
);

/** The frame of every other page. Links are plain ones: each page is a document of its own. */
export async function Shell({ title, current, open, size, children }: Props) {
  const { rt, me } = await visitor();
  const { name } = rt.site;
  const head = await headers();
  // The page of a mail link, whose address holds the token, asks no other server
  const counted = open && !me && head.get("x-own-only") !== "1" ? analytics(head.get("host"), open.path) : null;
  const link = (place: Place, label: string) => <a href={`/${place}`} aria-current={current === place ? "page" : undefined}>{label}</a>;
  const full = title === name ? title : `${visible(title)} · ${name}`;
  return (
    <>
      <title>{full}</title>
      {open ? (
        <>
          <meta name="description" content={open.description} />
          <link rel="canonical" href={rt.origin + open.path} />
          <meta property="og:title" content={full} />
          <meta property="og:description" content={open.description} />
          <meta property="og:type" content="website" />
          <meta property="og:url" content={rt.origin + open.path} />
          <meta property="og:image" content={`${rt.origin}/og-image.png`} />
          <meta name="twitter:card" content="summary_large_image" />
        </>
      ) : (
        <meta name="robots" content="noindex" />
      )}
      {/* Umami takes visits beside its script */}
      {counted && <Visit endpoint={new URL("api/send", counted.script).href} website={counted.id} />}
      <Tidy account={me?.id ?? null} />
      <a className="skip" href="#main">Skip to the content</a>
      <header className="top">
        <div className="frame">
          <a className="brand" href={me ? "/library" : "/"}>
            <img src="/lynx-mark.png" width="26" height="26" alt="" />
            <span>{name}</span>
          </a>
          <nav aria-label="Main">
            {me && link("library", "Library")}
            {link("public", "Public")}
            {link("new", "New")}
          </nav>
          {me ? (
            <Menu label="Account">
              <p className="who">{me.name && <Name>{me.name}</Name>}{me.email && <small><Email>{me.email}</Email></small>}</p>
              {link("settings", "Settings")}
              {me.role === "admin" && link("admin", "Admin")}
              <SignOut className="plain" />
            </Menu>
          ) : (
            <span className="account">{link("signin", "Sign in")}</span>
          )}
        </div>
      </header>
      <main id="main" tabIndex={-1} className={`frame ${size ?? ""}`} data-account={me?.id ?? NOBODY}><Terms exist={!!rt.site.terms}>{children}</Terms></main>
      <footer className="bottom">
        <div className="frame">
          <a href={`${MANUAL}usage/`}>Manual</a>
          <a href="/security">Security</a>
          {rt.site.privacy && <a href="/privacy">Privacy</a>}
          {rt.site.terms && <a href="/terms">Terms</a>}
          <a href={SOURCE}>Source code</a>
          <ThemeButton theme={await themeNow()} />
        </div>
      </footer>
    </>
  );
}
