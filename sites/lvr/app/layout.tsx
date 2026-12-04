import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "LVR | Las Vegas REALTORS",
  description: "The agent connection workspace for verified identity, authorized listing feeds, and client relationships.",
  icons: {
    icon: "/lvr-logo.png",
    shortcut: "/lvr-logo.png",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body className="antialiased">{children}</body>
    </html>
  );
}
