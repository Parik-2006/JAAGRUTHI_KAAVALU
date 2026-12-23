"use client";
import { useTranslations } from "next-intl";
import { ApiError } from "@/lib/client/api";

/** Maps API error codes to friendly, translated messages. Never shows raw server errors. */
export function useErrorText() {
  const t = useTranslations("errors");
  return (e: unknown) => {
    const code = e instanceof ApiError ? e.code : "default";
    return t.has(code) ? t(code) : t("default");
  };
}
