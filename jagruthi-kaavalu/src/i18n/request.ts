import { getRequestConfig } from "next-intl/server";
import { cookies } from "next/headers";
import { LOCALES, LOCALE_COOKIE, type Locale } from "./config";

export default getRequestConfig(async () => {
  const c = (await cookies()).get(LOCALE_COOKIE)?.value as Locale | undefined;
  const locale: Locale = c && LOCALES.includes(c) ? c : "en";
  return {
    locale,
    messages: (await import(`../messages/${locale}.json`)).default,
    timeZone: "Asia/Kolkata",
    now: new Date(),
  };
});
