/**
 * ai-trash safety net availability check (KJC-TSK-0391). Informational: the
 * net is opt-in per project (HU-5206), so its absence is not a problem, and a
 * project that installed it is told by its own hook when the binary is gone.
 */

import { detectAiTrash } from "../utils/ai-trash.js";
import { STRATEGY } from "./types.js";

function createAiTrashCheck() {
  return {
    name: "ai-trash",
    label: "ai-trash safety net",
    strategy: STRATEGY.NONE,
    async detect() {
      const { available } = await detectAiTrash();
      const detail = available ? "kj-trash present; opt-in per project with `kj-trash install --claude-code`" : "kj-trash not found (opt-in)";
      return { ok: true, severity: "info", detail };
    },
  };
}

export function getAiTrashChecks() {
  return [createAiTrashCheck()];
}
