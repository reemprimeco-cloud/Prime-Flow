import path from "node:path";
import { defineConfig } from "vitest/config";
import tsconfigPaths from "vite-tsconfig-paths";

export default defineConfig({
  plugins: [tsconfigPaths()],
  resolve: {
    alias: {
      // Vitest runs under plain Node, not Next.js's bundler — the real
      // "server-only" package unconditionally throws outside that bundler's
      // client/server split, so every module that imports it needs the stub.
      "server-only": path.resolve(__dirname, "test/stubs/server-only.ts"),
    },
  },
  test: {
    environment: "node",
    include: ["**/*.test.ts"],
    // The pricing engine's golden-case file is a plain `assert` script (it
    // also runs on its own: `pnpm test:pricing`), so vitest can't collect it
    // as a suite — prime-pricing-engine.vitest.test.ts runs it instead.
    exclude: ["node_modules", ".next", "lib/pricing/prime-pricing-engine.test.ts"],
  },
});
