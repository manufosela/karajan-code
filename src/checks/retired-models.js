/** HU-6297: kj doctor says which model pinned in a kj config is retired, and what replaces it. HU-6298: and offers to replace it. */
import { replacePin } from "../models/replace-pin.js";
import { retiredModelPins, retiredPinLine, uncheckedPinsLine } from "../models/retired-pins.js";
import { STRATEGY } from "./types.js";

const fixOf = ({ key, file }) => `change ${key} in ${file}, or remove it so kj chooses the model`;
const changeOf = ({ key, file, model, replacement }) => `${key} in ${file} from ${model} to ${replacement}`;

/** What the runner needs to offer the repair: only the pins whose replacement is known. */
function offerFor(pins) {
  const replaceable = pins.filter((pin) => pin.replacement);
  if (replaceable.length === 0) return { noRemediation: true };
  return { question: `Replace the retired pinned models? ${replaceable.map(changeOf).join("; ")}`, extra: { pins: replaceable } };
}

/** Replaces each pin; a refused one does not stop the others. One at a time: two may share a file. */
async function replaceAll({ extra }) {
  const done = [];
  const refused = [];
  for (const pin of extra.pins) {
    await replacePin(pin).then(() => done.push(`replaced ${changeOf(pin)}`), (err) => refused.push(err.message));
  }
  return { fixed: done.length > 0, detail: [...done, ...refused].join("; ") };
}

export function getRetiredModelsChecks({ projectDir }) {
  return [{
    name: "retired-models",
    label: "Pinned models",
    strategy: STRATEGY.PROMPT,
    offerOnWarn: true,
    remediate: replaceAll,
    async detect() {
      const { pins, notes, error } = await retiredModelPins(projectDir).catch((err) => ({ error: err }));
      if (error) return { ok: false, severity: "warn", detail: uncheckedPinsLine(error), fix: "repair the file named above", noRemediation: true };
      const lines = [...pins.map(retiredPinLine), ...notes];
      if (lines.length === 0) return { ok: true, severity: "info", detail: "no pinned model is retired" };
      const fix = [...pins.map(fixOf), ...(notes.length ? ["repair the codex config.toml named above"] : [])];
      return { ok: false, severity: "warn", detail: lines.join("; "), fix: fix.join("; "), ...offerFor(pins) };
    },
  }];
}
