// HU-6298: replaces one retired pin in its config file, touching only that value's own characters.
import { isDeepStrictEqual } from "node:util";
import { isAlias, isScalar, parseDocument } from "yaml";
import { readIfPresent, writeFileAtomic } from "../../packages/ai-trash/src/atomic-write.js";
import { sharedThroughAnchor } from "./model-choices.js";

/** The scalar at `path`, refused when it is shared through an anchor or no longer holds `model`. */
function pinnedScalar(doc, text, { path, model }, refuse) {
  const node = doc.getIn(path, true);
  if (isAlias(node) || sharedThroughAnchor(text, path.slice(0, -1), path.slice(-1))) {
    refuse("it is shared through a YAML anchor or alias, split it by hand");
  }
  const value = isScalar(node) ? node.value : null;
  if (value !== model && !String(value).endsWith(`/${model}`)) refuse(`it no longer holds ${model}`);
  return node;
}

/** `text` with the model swapped inside the scalar's own range: quotes and any "provider/" stay. */
function swapped(text, [start, end], model, replacement, refuse) {
  const at = text.slice(start, end).lastIndexOf(model);
  if (at < 0) refuse(`${model} is not written literally there`);
  return text.slice(0, start + at) + replacement + text.slice(start + at + model.length);
}

/** Refused unless the new text parses to the old data with only the value at `path` changed. */
function verify(doc, next, { path, model, replacement }, value, refuse) {
  const after = parseDocument(next);
  const expected = doc.toJS();
  const parent = path.slice(0, -1).reduce((node, key) => node[key], expected);
  parent[path.at(-1)] = value.slice(0, -model.length) + replacement;
  if (after.errors.length || !isDeepStrictEqual(after.toJS(), expected)) refuse("the edit would change more than that value");
}

export const changeOf = ({ key, file, model, replacement }) => `${key} in ${file} from ${model} to ${replacement}`;

/** Replaces each pin; a refused one does not stop the others. One at a time: two may share a file. */
export async function replacePins(pins) {
  const done = [];
  const refused = [];
  for (const pin of pins) {
    await replacePin(pin).then(() => done.push(`replaced ${changeOf(pin)}`), (err) => refused.push(err.message));
  }
  return { done, refused };
}

/** @param {{ file: string, key: string, path: string[], model: string, replacement: string }} pin as retiredModelPins gives it */
export async function replacePin(pin) {
  const { file, key, model, replacement } = pin;
  const refuse = (why) => { throw new Error(`${file}: ${key} not replaced: ${why}`); };
  const text = await readIfPresent(file);
  if (text === null) refuse("the file is gone");
  const doc = parseDocument(text);
  if (doc.errors.length) refuse("the file does not parse"); // never the parser's words: they may quote a secret
  const node = pinnedScalar(doc, text, pin, refuse);
  const next = swapped(text, node.range, model, replacement, refuse);
  verify(doc, next, pin, node.value, refuse);
  await writeFileAtomic(file, next, text);
}
