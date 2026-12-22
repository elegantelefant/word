// ABOUTME: Vitest configuration for unit testing.
// ABOUTME: Uses jsdom for DOM tests and resolves the @ path alias.

import { defineConfig } from "vitest/config";
import { resolve } from "path";

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify("test"),
  },
  resolve: {
    alias: {
      "@": resolve(__dirname, "src"),
    },
  },
  test: {
    environment: "jsdom",
    include: ["agent_tests/**/*.test.{ts,tsx}"],
    globals: true,
    setupFiles: ["agent_tests/setup.ts"],
  },
});
