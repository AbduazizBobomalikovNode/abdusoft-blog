import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { ThemeProvider, THEME_INIT_SCRIPT } from "@/components/theme-provider";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { site } from "@/lib/site";
import "./globals.css";
import "@/styles/prose.css";

const geistSans = Geist({
  variable: "--font-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

const SITE_DESCRIPTION =
  "Abduaziz Bobomalikovning o'zbekcha texnologik blogi: Telegram botlar, CRM tizimlar, AI agentlar, IoT va veb-ilovalar qanday qurilgani — kod, arxitektura va raqamlar bilan.";

export const metadata: Metadata = {
  metadataBase: new URL(site.url),
  title: {
    default: `${site.name} — IT, AI va dasturlash bo'yicha o'zbekcha blog`,
    template: `%s | ${site.name}`,
  },
  description: SITE_DESCRIPTION,
  applicationName: site.name,
  authors: [{ name: "Abduaziz Bobomalikov", url: `${site.url}/haqida` }],
  creator: "Abduaziz Bobomalikov",
  alternates: {
    types: { "application/rss+xml": `${site.url}/rss.xml` },
  },
  robots: { index: true, follow: true },
  openGraph: {
    type: "website",
    locale: "uz_UZ",
    siteName: site.name,
    title: site.name,
    description: SITE_DESCRIPTION,
  },
  twitter: {
    card: "summary_large_image",
  },
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="uz"
      suppressHydrationWarning
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <head>
        <script
          suppressHydrationWarning
          dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }}
        />
      </head>
      <body className="flex min-h-full flex-col">
        <ThemeProvider>
          <TooltipProvider>
            {children}
            <Toaster />
          </TooltipProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
