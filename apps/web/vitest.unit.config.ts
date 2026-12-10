import { defineConfig } from "vitest/config";
import path from "node:path";

/**
 * Unit tests only — no MongoDB needed (`npx vitest run --config vitest.unit.config.ts`).
 * The full suite (`npm test`) also runs *.integration.test.ts against TEST_MONGODB_URI.
 */
export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "src"),
      "server-only": path.resolve(__dirname, "test/empty.ts"),
    },
  },
  test: {
    environment: "node",
    include: ["test/**/*.test.ts"],
    exclude: ["test/**/*.integration.test.ts", "node_modules/**"],
    env: {
      APP_SECRET: "test-secret-test-secret-test-secret",
      RAZORPAY_KEY_SECRET: "",
    },
    testTimeout: 30_000,
  },
});
