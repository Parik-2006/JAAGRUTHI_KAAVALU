import type { Metadata, Viewport } from "next";
import { NextIntlClientProvider } from "next-intl";
import { getLocale, getMessages, getTranslations } from "next-intl/server";
import { Toaster } from "sonner";
import "@fontsource/noto-sans/400.css";
import "@fontsource/noto-sans/600.css";
import "@fontsource/noto-sans/700.css";
import "@fontsource/noto-sans-kannada/400.css";
import "@fontsource/noto-sans-kannada/600.css";
import "@fontsource/noto-sans-kannada/700.css";
import "@fontsource/noto-sans-devanagari/400.css";
import "@fontsource/noto-sans-devanagari/600.css";
import "@fontsource/noto-sans-devanagari/700.css";
import "./globals.css";
import { getCurrentUser } from "@/lib/server/auth";
import { preferences } from "@/lib/server/queries";
import { Pwa } from "@/components/Pwa";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("meta");
  return { title: { default: t("name"), template: `%s · ${t("name")}` }, description: t("tagline"), applicationName: t("name"),
    appleWebApp: { capable: true, title: t("name"), statusBarStyle: "default" }, icons: { icon: [{ url: "/icons/icon.svg", type: "image/svg+xml" }], apple: [{ url: "/pwa/apple-touch-icon.png", sizes: "180x180" }] },
    formatDetection: { telephone: false } };
}
// viewport-fit=cover lets the layout use env(safe-area-inset-*) on notched phones.
export const viewport: Viewport = { themeColor: "#F5F0E4", width: "device-width", initialScale: 1, viewportFit: "cover", colorScheme: "light" };

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const locale = await getLocale();
  const messages = await getMessages();
  const t = await getTranslations("common");
  const user = await getCurrentUser().catch(() => null);
  const prefs = user ? await preferences(user.id).catch(() => null) : null;
  const cls = [prefs?.largeText ? "large-text" : "", prefs?.reducedMotion ? "reduce-motion" : ""].join(" ").trim();
  return (
    <html lang={locale} className={cls || undefined}>
      <body>
        <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[70] focus:rounded-xl focus:bg-bg-2 focus:p-3 focus:font-semibold focus:shadow-raised">{t("skipToContent")}</a>
        <NextIntlClientProvider locale={locale} messages={messages}>
          <Pwa />
          {children}
          <Toaster position="top-center" richColors closeButton offset={{ top: "calc(var(--safe-top) + 12px)" }} mobileOffset={{ top: "calc(var(--safe-top) + 12px)" }}
            toastOptions={{ style: { fontFamily: "var(--font-sans)", borderRadius: "16px", boxShadow: "var(--shadow-lg)" } }} />
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
