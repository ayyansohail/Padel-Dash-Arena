import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Padel Space • Multi-Sport Arena",
  description:
    "Book Padel, Futsal, Indoor Cricket & Tennis courts in Karachi with instant slot availability and FrontDesk cash settlement.",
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
