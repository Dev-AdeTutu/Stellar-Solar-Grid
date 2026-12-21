import type { Metadata, Viewport } from "next";
import { ToastProvider } from "@/components/ToastProvider";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { OfflineBanner } from "@/components/OfflineBanner";
import { ServiceWorkerRegister } from "@/components/ServiceWorkerRegister";
import { I18nProvider } from "@/components/I18nProvider";
import { ContractPauseBanner } from "@/components/ContractPauseBanner";
import { MaintenanceBanner } from "@/components/MaintenanceBanner";
import { Footer } from "@/components/Footer";
import { SkipToContent } from "@/components/SkipToContent";
import { WidgetSync } from "@/components/WidgetSync";
import ChatWidget from "@/components/ChatWidget";
import { branding, brandingCssVars } from "@/lib/branding";
import "./globals.css";

export const metadata: Metadata = {
  title: branding.name,
  description: "Pay-as-you-go solar energy on the Stellar blockchain",
  manifest: "/manifest.json",
};

export const viewport: Viewport = {
  themeColor: "#f5b300",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" data-theme="dark" style={brandingCssVars() as React.CSSProperties}>
      <head>
        <script
          dangerouslySetInnerHTML={{
            __html: `
              try {
                const saved = localStorage.getItem('theme') || 'dark';
                document.documentElement.setAttribute('data-theme', saved);
                if (saved === 'dark') {
                  document.documentElement.classList.add('dark');
                } else {
                  document.documentElement.classList.remove('dark');
                }
              } catch (e) {}
            `,
          }}
        />
      </head>
      <body>
        <SkipToContent />
        <ErrorBoundary>
          <I18nProvider>
            <ServiceWorkerRegister />
            <WidgetSync />
            <OfflineBanner />
            <ContractPauseBanner />
            <ToastProvider>
              <div id="app-content" tabIndex={-1} className="outline-none">
                {children}
              </div>
              <ChatWidget />
            </ToastProvider>
            <Footer />
          </I18nProvider>
        </ErrorBoundary>
      </body>
    </html>
  );
}
