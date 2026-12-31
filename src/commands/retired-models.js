// HU-6299: what `kj migrate`, `kj update` and `kj models replace-retired` say and do about retired pinned models.
import { changeOf, replacePins } from "../models/replace-pin.js";
import { retiredModelPins, retiredPinLine, uncheckedPinsLine } from "../models/retired-pins.js";
import { confirmViaTty } from "../utils/confirm-tty.js";

const say = (line) => process.stderr.write(`${line}\n`);

/** Asks once in a terminal; without one it only prints the command that makes the change. */
async function offerReplacement(pins) {
  if (!process.stdin.isTTY || !process.stderr.isTTY) {
    say("To replace the retired pinned models, run: kj models replace-retired");
    return;
  }
  const question = `Replace the retired pinned models? ${pins.map(changeOf).join("; ")}`;
  if (!(await confirmViaTty(question, process.stderr))) return;
  const { done, refused } = await replacePins(pins);
  [...done, ...refused].forEach(say);
}

/** HU-6297: the retired pinned models, on stderr; a failure is one line and never changes the exit code. */
export async function warnRetiredModels() {
  try {
    const { pins, notes } = await retiredModelPins(process.cwd());
    [...pins.map(retiredPinLine), ...notes].forEach(say);
    const replaceable = pins.filter((pin) => pin.replacement);
    if (replaceable.length > 0) await offerReplacement(replaceable);
  } catch (err) {
    say(uncheckedPinsLine(err));
  }
}

/** `kj models replace-retired`: typing it is the person's word, so it asks nothing. */
export async function replaceRetiredAction() {
  try {
    const { pins, notes } = await retiredModelPins(process.cwd());
    notes.forEach(say);
    const replaceable = pins.filter((pin) => pin.replacement);
    if (replaceable.length === 0) console.log("No retired pinned model has a known replacement: nothing to replace.");
    const { done, refused } = await replacePins(replaceable);
    done.forEach((line) => console.log(line));
    refused.forEach(say);
    if (refused.length > 0) process.exitCode = 1;
  } catch (err) {
    say(uncheckedPinsLine(err));
    process.exitCode = 1;
  }
}
