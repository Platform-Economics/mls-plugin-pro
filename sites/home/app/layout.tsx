import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "MLS Plugin Pro — the association marketplace for MCP vendors",
  description:
    "An association brings its verified members and their rights. An agent selects the MCP vendors it needs, verifies membership, accepts the contracts, and pays for each active connection. The marketplace generates the plugin.",
  metadataBase: new URL("https://mlsplugin.pro"),
  openGraph: {
    title: "MLS Plugin Pro — the association marketplace for MCP vendors",
    description:
      "Verified association members, approved MCP vendors, and a plugin generated from the connections an agent chooses.",
    url: "https://mlsplugin.pro",
    siteName: "MLS Plugin Pro",
    type: "website",
  },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
