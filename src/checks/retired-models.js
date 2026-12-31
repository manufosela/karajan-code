/** HU-6297: kj doctor says which model pinned in a kj config is retired, and what replaces it. */
import { retiredModelPins, retiredPinLine, uncheckedPinsLine } from "../models/retired-pins.js";
import { STRATEGY } from "./types.js";

const fixOf = ({ key, file }) => `change ${key} in ${file}, or remove it so kj chooses the model`;

export function getRetiredModelsChecks({ projectDir }) {
  return [{
    name: "retired-models",
    label: "Pinned models",
    strategy: STRATEGY.MANUAL,
    async detect() {
      const { pins, notes, error } = await retiredModelPins(projectDir).catch((err) => ({ error: err }));
      if (error) return { ok: false, severity: "warn", detail: uncheckedPinsLine(error), fix: "repair the file named above" };
      const lines = [...pins.map(retiredPinLine), ...notes];
      if (lines.length === 0) return { ok: true, severity: "info", detail: "no pinned model is retired" };
      const fix = [...pins.map(fixOf), ...(notes.length ? ["repair the codex config.toml named above"] : [])];
      return { ok: false, severity: "warn", detail: lines.join("; "), fix: fix.join("; ") };
    },
  }];
}
