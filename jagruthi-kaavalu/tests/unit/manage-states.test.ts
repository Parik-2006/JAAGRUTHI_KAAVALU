import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it } from "vitest";
import en from "@/messages/en.json";
import kn from "@/messages/kn.json";
import ManageError from "@/app/app/manage/error";

/* The management error boundary renders an honest message and a retry in every language, and
 * never echoes the error's technical detail into the page. (The loading state is covered in the
 * browser by phase3-1-layout.spec.ts, which slows a navigation and expects the skeleton.) */
describe("management error state", () => {
  for (const [locale, messages] of [["en", en], ["kn", kn]] as const) {
    it(`renders an alert with a retry and no technical detail (${locale})`, () => {
      const children = createElement(ManageError, { error: Object.assign(new Error("relation secret_table does not exist"), { digest: "x" }), reset: () => {} });
      // children go in the third argument; the cast is needed because the props type requires them
      const props = { locale, messages, timeZone: "Asia/Kolkata" } as unknown as Parameters<typeof NextIntlClientProvider>[0];
      const html = renderToStaticMarkup(createElement(NextIntlClientProvider, props, children));
      expect(html).toContain('role="alert"');
      expect(html).toContain(messages.an.errorTitle);
      expect(html).toContain(messages.an.retry);
      expect(html).not.toContain("secret_table");
    });
  }
});
