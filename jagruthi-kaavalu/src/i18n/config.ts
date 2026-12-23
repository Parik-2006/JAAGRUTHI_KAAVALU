export const LOCALES = ["en", "kn", "hi"] as const;
export type Locale = (typeof LOCALES)[number];
export const LOCALE_COOKIE = "jk_locale";
export const INTL_LOCALE: Record<Locale, string> = { en: "en-IN", kn: "kn-IN", hi: "hi-IN" };
