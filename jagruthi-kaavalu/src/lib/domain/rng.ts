/** Deterministic PRNG (mulberry32). Seeded per step so results do not depend on how ticks are batched. */
export function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export function rngFor(seed: number, step: number) {
  return mulberry32(Math.imul(seed, 100003) + step * 7919);
}
/** Approximately normal noise via sum of uniforms. */
export function noise(rng: () => number, sd: number) {
  return (rng() + rng() + rng() + rng() - 2) * sd * 1.73;
}
