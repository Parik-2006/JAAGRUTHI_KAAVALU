import Image from "next/image";

/**
 * The project's original logo (public/branding/logo-original.jpeg), displayed from a
 * transparent-canvas derivative so it sits cleanly on the cream background. The mark itself
 * is not redrawn or recoloured; only the solid black canvas around the shield was removed.
 * Pre-sized static files are served as-is (unoptimized) so the service worker can cache them
 * for the offline screen.
 *
 * The logo already contains both the Kannada and English names, so pages that show it at a
 * readable size should not repeat the name as large text next to it.
 */
export function BrandLogo({ size = 96, priority = false, className = "", alt = "Jagruthi Kaavalu — ಜಾಗೃತಿ ಕಾವಲು", decorative = false, src256 = false }: {
  size?: number; priority?: boolean; className?: string; alt?: string; decorative?: boolean; src256?: boolean;
}) {
  const src = size > 128 ? "/branding/logo-512.png" : size > 64 || src256 ? "/branding/logo-256.png" : "/branding/logo-128.png";
  return (
    <Image src={src} width={size} height={size} priority={priority} alt={decorative ? "" : alt} aria-hidden={decorative || undefined}
      className={`select-none ${className}`} draggable={false} unoptimized />
  );
}
