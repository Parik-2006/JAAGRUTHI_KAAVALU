"use client";
import { useTranslations } from "next-intl";
import { Printer } from "lucide-react";

/** Opens the browser's print dialog for the A4 print document ("Save as PDF" is available
 *  offline, at no cost). */
export function PrintButton() {
  const t = useTranslations("an");
  return <button className="btn btn-primary btn-sm" onClick={() => window.print()} data-print-button><Printer size={16} aria-hidden />{t("print")}</button>;
}
