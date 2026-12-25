import type { Metadata, Viewport } from "next";
import { IBM_Plex_Mono, IBM_Plex_Sans } from "next/font/google";
import { themeNow } from "@/components/shell";
import "./globals.css";

// Every page depends on who asks and on the settings of the container, so none
// may keep the values of the image build.
export const dynamic = "force-dynamic";

const sans = IBM_Plex_Sans({ subsets: ["latin", "latin-ext"], weight: ["400", "500", "600"], variable: "--sans" });
const mono = IBM_Plex_Mono({ subsets: ["latin", "latin-ext"], weight: ["400", "500"], variable: "--mono" });

export const metadata: Metadata = {
  icons: {
    icon: [{ url: "/favicon.ico", sizes: "any" }, { url: "/favicon.svg", type: "image/svg+xml" }],
    apple: [{ url: "/apple-touch-icon.png", sizes: "180x180" }],
  },
  manifest: "/site.webmanifest",
};
export const viewport: Viewport = { colorScheme: "dark light" };

/** The document. The frame of a page is in `Shell`, so that `error.tsx` can stand in for it. */
export default async function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" data-theme={await themeNow()} className={`${sans.variable} ${mono.variable}`}>
      <body>{children}</body>
    </html>
  );
}
