import ConnectionNotice from "@/components/ConnectionNotice";
import OfflineOrderSync from "@/components/OfflineOrderSync";
import { Suspense } from "react";
import type { Metadata, Viewport } from "next";
import { Figtree, Young_Serif } from "next/font/google";
import { SHOP_NAME } from "@/lib/shop";
import { Analytics } from "@vercel/analytics/next";
import "./globals.css";

const figtree = Figtree({
  variable: "--font-figtree",
  subsets: ["latin"],
  display: "swap",
});

const youngSerif = Young_Serif({
  variable: "--font-young-serif",
  weight: "400",
  subsets: ["latin"],
  display: "swap",
});

export const metadata: Metadata = {
  title: SHOP_NAME,
  description: `Point of sale for ${SHOP_NAME}`,
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${figtree.variable} ${youngSerif.variable} min-h-full font-sans antialiased`}>
      <body className="flex min-h-full flex-col"><ConnectionNotice /><Suspense fallback={null}><OfflineOrderSync /></Suspense>{children}<Analytics /></body>
    </html>
  );
}
