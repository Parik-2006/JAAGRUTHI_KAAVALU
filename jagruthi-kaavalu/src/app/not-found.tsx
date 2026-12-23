import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { BrandLogo } from "@/components/branding/BrandLogo";

/** Phase 5.1: a branded, translated "not found" page (previously the bare framework default). Used for
 *  unknown addresses and for records the user may not see (an incident of another household answers
 *  exactly like one that does not exist, so nothing is revealed). */
export default async function NotFound() {
  const t = await getTranslations("common");
  return (
    <main id="main" className="mx-auto flex min-h-[70vh] max-w-md flex-col items-center justify-center gap-4 p-6 text-center">
      <BrandLogo size={72} />
      <h1 className="section-title text-2xl">{t("notFoundTitle")}</h1>
      <p className="muted">{t("notFoundBody")}</p>
      <Link href="/" className="btn btn-primary">{t("goHome")}</Link>
    </main>
  );
}
