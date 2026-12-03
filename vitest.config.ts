import { readFile } from "node:fs/promises";

import { defineConfig } from "vitest/config";

import metadata from "./package.json" with { type: "json" };

export default defineConfig({
  define: { PACKAGE_VERSION: JSON.stringify(metadata.version) },
  plugins: [
    {
      name: "cow-text-fixtures",
      /**
       * Loads raw cow source for tests without requiring a native text-module runtime.
       */
      async load(id) {
        if (id.endsWith(".cow")) {
          const source = await readFile(id, "utf8");
          return `export default ${JSON.stringify(source)};`;
        }
      },
    },
  ],
  test: {
    pool: "threads",
    coverage: {
      include: ["src/**/*.ts"],
      // The packed-package checks exercise the executable shims and load every generated cow.
      exclude: ["src/**/*.d.ts", "src/bin/**", "src/catalog.ts", "src/cows/**"],
      thresholds: { 100: true },
    },
  },
});
