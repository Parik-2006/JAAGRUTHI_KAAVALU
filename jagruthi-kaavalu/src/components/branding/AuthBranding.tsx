import { BrandLogo } from "./BrandLogo";

/** Centred logo used at the top of authentication and onboarding screens. */
export function AuthBranding({ size = 112, tagline }: { size?: number; tagline?: string }) {
  return (
    <div className="flex flex-col items-center text-center">
      <BrandLogo size={size} priority />
      {tagline && <p className="mt-3 max-w-xs text-sm font-medium text-ink-2">{tagline}</p>}
    </div>
  );
}
