import { defineConfig } from "vitest/config";
import path from "node:path";
export default defineConfig({
  // Next.js compiles JSX itself (tsconfig "jsx": "preserve"); tests that render components need the
  // test transformer (oxc, Vite 8) to do it
  oxc: { jsx: { runtime: "automatic" } },
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "src"), "server-only": path.resolve(import.meta.dirname, "tests/helpers/empty.ts") } },
  test: {
    include: ["tests/unit/**/*.test.ts", "tests/unit/**/*.test.tsx", "tests/integration/**/*.test.ts", "tests/tenancy/**/*.test.ts"],
    environment: "node",
    fileParallelism: false,
    testTimeout: 30000,
    globalSetup: ["tests/helpers/global-setup.ts", "tests/tenancy/global-setup.ts"],
  },
});
