import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "src"),
      "server-only": path.resolve(__dirname, "test/empty.ts"),
    },
  },
  test: {
    environment: "node",
    globalSetup: ["test/global-setup.ts"],
    env: {
      MONGODB_URI: process.env.TEST_MONGODB_URI ?? "mongodb://127.0.0.1:27017/freshbasket_test?directConnection=true",
      APP_SECRET: "test-secret-test-secret-test-secret",
      RAZORPAY_KEY_SECRET: "",
    },
    fileParallelism: false,
    testTimeout: 30_000,
  },
});
