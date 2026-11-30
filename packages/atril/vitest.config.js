// atril's own suite: the root config excludes packages/**.
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.js"],
    // HU-5162: the 5 s default fails disk-only tests on a slow CI runner; same as hu-board.
    testTimeout: 15000,
    environment: "node",
  },
});
