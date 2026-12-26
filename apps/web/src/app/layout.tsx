import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "PolyPulse AI — Code Audit",
  description: "Autonomous code review powered by Rust and AI.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
