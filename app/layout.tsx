import type { Metadata, Viewport } from "next";
import "./globals.css";
import Navbar from "@/components/Navbar";
import PwaBoot from "@/components/PwaBoot";
import SwipeNav from "@/components/SwipeNav";

export const metadata: Metadata = {
  title: "صحبي | مساعدك المالي الشخصي",
  description: "قل لصحبي اللي حصل في يومك — يرتب دخلك ومصاريفك والتزاماتك بالعامية المصرية والذكاء الاصطناعي",
  applicationName: "صحبي",
  manifest: "/manifest.webmanifest",
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: "صحبي",
  },
  icons: {
    icon: [
      { url: "/favicon.ico", sizes: "48x48", type: "image/x-icon" },
      { url: "/favicon-32.png", sizes: "32x32", type: "image/png" },
      { url: "/favicon-16.png", sizes: "16x16", type: "image/png" },
      { url: "/logo.svg", type: "image/svg+xml" },
    ],
    apple: [{ url: "/apple-touch-icon.png", sizes: "180x180", type: "image/png" }],
  },
};

export const viewport: Viewport = {
  // Warm Arabic Editorial × Bento — sand paper, deep-green ink, quiet gold.
  themeColor: "#F6F1E7",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="ar" dir="rtl" className="dark h-full">
      <head>
        <link rel="preload" href="/fonts/UMBXrPdDqW66y0Y2usFeaijdA4M5.woff2" as="font" type="font/woff2" crossOrigin="anonymous" />
        <link rel="preload" href="/fonts/UMBXrPdDqW66y0Y2usFeai3dAw.woff2" as="font" type="font/woff2" crossOrigin="anonymous" />
        {/* Apply persisted theme before first paint (no light flash) */}
        <script
          dangerouslySetInnerHTML={{
            __html: `(function(){try{if(localStorage.getItem('sahby-theme')==='dark')document.documentElement.dataset.theme='dark';}catch(e){}})();`,
          }}
        />
      </head>
      <body className="font-sans min-h-screen flex flex-col antialiased relative">
        {/* 2px signature top accent line */}
        <div className="top-accent" />

        {/* Global calm ambient background gradient */}
        <div className="fixed inset-0 pointer-events-none z-0 overflow-hidden">
          <div className="absolute top-[-15%] left-[20%] w-[650px] h-[500px] bg-emerald-900/[0.05] rounded-full blur-[150px]" />
          <div className="absolute top-[-10%] right-[15%] w-[600px] h-[450px] bg-amber-600/[0.07] rounded-full blur-[150px]" />
        </div>

        {/* PWA: service worker registration, install prompt, offline status */}
        <PwaBoot />
        {/* Mobile: swipe right/left to move between main tabs */}
        <SwipeNav />

        {/* Main Content Area */}
        <div className="relative z-10 flex-1 flex flex-col max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 pb-24 md:pb-12 pt-3">
          <Navbar />
          <main className="flex-1 mt-3">{children}</main>
        </div>
      </body>
    </html>
  );
}
