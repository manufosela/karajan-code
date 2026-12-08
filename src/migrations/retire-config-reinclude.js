// HU-5569 (ADR 0077): retires the !.karajan/kj.config.yml re-include as HU-5556's retireLines does.
import fs from "node:fs/promises";
import path from "node:path";
import { retireLines } from "../review/gate-gitignore.js";

export const retireConfigReinclude = {
  id: "2026-12-retire-kj-config-reinclude",
  /** @param {string} projectDir @returns {Promise<string[]>} */
  async run(projectDir) {
    const file = path.join(projectDir, ".gitignore");
    const original = await fs.readFile(file, "utf8")
      .catch((err) => (err.code === "ENOENT" ? null : Promise.reject(err)));
    if (original === null) return [];
    const next = await retireLines(file, original);
    return next === original ? [] : [`${file}: retired the !.karajan/kj.config.yml re-include (ADR 0077)`];
  },
};
