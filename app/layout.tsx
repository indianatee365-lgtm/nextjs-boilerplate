import "./globals.css";
import type { ReactNode } from "react";
import type { Metadata } from "next";
import { headers } from "next/headers";
import { GoogleAnalytics } from "@next/third-parties/google";
import { Analytics } from "@vercel/analytics/next";
import { Clarity } from "@/app/components/Clarity";
import { AdSource } from "@/app/components/AdSource";

const LOCAL_BUSINESS_SCHEMA = {
  "@context": "https://schema.org",
  "@type": ["LocalBusiness", "SportsActivityLocation"],
  name: "Tee365",
  description:
    "24/7 indoor golf simulator bays in Mishawaka, Indiana near Notre Dame and the Michiana region.",
  url: "https://tee365.org",
  logo: "https://tee365.org/logo.png",
  image: "https://tee365.org/hero.jpg",
  telephone: "+15744449365",
  email: "info@tee365.org",
  priceRange: "$$",
  address: {
    "@type": "PostalAddress",
    streetAddress: "4615 Grape Rd, Unit A",
    addressLocality: "Mishawaka",
    addressRegion: "IN",
    postalCode: "46545",
    addressCountry: "US",
  },
  geo: {
    "@type": "GeoCoordinates",
    latitude: "41.7014",
    longitude: "-86.1876",
  },
  areaServed: [
    { "@type": "City", name: "South Bend" },
    { "@type": "City", name: "Mishawaka" },
    { "@type": "City", name: "Granger" },
    { "@type": "City", name: "Notre Dame" },
  ],
  openingHours: "Mo-Su 00:00-23:59",
  sameAs: [
    "https://www.instagram.com/tee365.mishawaka",
    "https://www.facebook.com/tee365.mishawaka",
    "https://www.tiktok.com/@tee365_mishawaka",
    "https://www.google.com/search?kgmid=/g/11yfybc3fk",
  ],
};

export const metadata: Metadata = {
  title: "Indoor Golf Simulator in Mishawaka Near Notre Dame | Tee365",
  description:
    "Book a private 24/7 indoor golf simulator bay in Mishawaka, IN, minutes from Notre Dame. Practice year-round, play full courses, and compete.",
  openGraph: {
    type: "website",
    title: "Indoor Golf Simulator in Mishawaka Near Notre Dame | Tee365",
    description:
      "Book a private 24/7 indoor golf simulator bay in Mishawaka, IN, minutes from Notre Dame. Practice year-round, play full courses, and compete.",
    url: "https://tee365.org",
    images: [{ url: "https://tee365.org/hero.jpg" }],
    siteName: "Tee365",
    locale: "en_US",
  },
  twitter: {
    card: "summary_large_image",
    title: "Indoor Golf Simulator in Mishawaka Near Notre Dame | Tee365",
    description:
      "Book a private 24/7 indoor golf simulator bay in Mishawaka, IN, minutes from Notre Dame. Practice year-round, play full courses, and compete.",
    images: ["https://tee365.org/hero.jpg"],
  },
  robots: {
    index: true,
    follow: true,
  },
};

export default async function RootLayout({
  children,
}: {
  children: ReactNode;
}) {
  const nonce = (await headers()).get("x-nonce") ?? undefined;

  return (
    <html lang="en">
      <head>
        <link rel="preconnect" href="https://www.googletagmanager.com" />
      </head>
      <body className="relative overflow-x-hidden">
        <script
          nonce={nonce}
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: JSON.stringify(LOCAL_BUSINESS_SCHEMA) }}
        />
        <div className="pointer-events-none fixed -top-40 left-1/2 h-[600px] w-[600px] -translate-x-1/2 rounded-full blur-3xl opacity-20" style={{ backgroundColor: "var(--brandGlow)", willChange: "transform" }} />
        {children}
        <Analytics />
        <AdSource />
        {process.env.NEXT_PUBLIC_CLARITY_ID && (
          <Clarity projectId={process.env.NEXT_PUBLIC_CLARITY_ID} nonce={nonce} />
        )}
      </body>
      <GoogleAnalytics gaId="G-LJZ2L1GD7Y" nonce={nonce} />
    </html>
  );
}
