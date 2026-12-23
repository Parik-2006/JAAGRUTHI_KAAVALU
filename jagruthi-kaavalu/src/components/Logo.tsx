/** Original mark: a rounded shield holding a calm flame, drawn with the accent palette. */
export function Logo({ size = 40, className = "" }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" className={className} aria-hidden="true">
      <path d="M24 3 6 10v12c0 11.5 7.6 20.4 18 23 10.4-2.6 18-11.5 18-23V10L24 3Z" fill="#315C45" />
      <path d="M24 9.5 11.5 14.3v8.1c0 8.2 5.2 14.6 12.5 16.8 7.3-2.2 12.5-8.6 12.5-16.8v-8.1L24 9.5Z" fill="#F7F3E8" />
      <path d="M24.4 16c3.6 3.8 6.1 7 6.1 10.6a6.5 6.5 0 0 1-13 0c0-2.4 1.1-4.5 3-6.4.2 2 1 3.2 2.3 3.6-.4-2.9.2-5.4 1.6-7.8Z" fill="#8F540F" />
      <path d="M24 24.5c1.7 1.7 2.7 3 2.7 4.5a2.7 2.7 0 0 1-5.4 0c0-1.5 1-2.8 2.7-4.5Z" fill="#F7F3E8" />
    </svg>
  );
}
