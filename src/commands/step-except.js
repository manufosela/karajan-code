// `kj step-except --card <id> --step <step> --why <reason>` (HU-5833, ADR 0087/0018): the user's one-time exception for a
// step the card's table refuses in a case it does not cover. A human act; the phone signs card, step, current diff and reason.
// Kept under .karajan, the step's command admits it once for that diff (src/hu/step-gate.js). No phone's signature, none.
import { signAct } from "../harden/act-sign.js";
import { humanAct } from "../harden/human-act.js";
import { assertCardId, saveStepException, stepExceptionFiles, treeDiffHash } from "../hu/step-exception.js";
import { readPrState } from "../hu/next-command.js";
import { EXCEPTED_STEPS, tableStep } from "../hu/step-gate.js";

function validInput({ card, step, why }) {
  const reason = String(why ?? "").trim();
  if (!reason) throw new Error("step-except: give the reason with --why: it is signed and kept in the governance log");
  if (!EXCEPTED_STEPS.includes(step)) throw new Error(`step-except: no command reads an exception for the step "${step}", only for ${EXCEPTED_STEPS.join(", ")}`);
  return { card: assertCardId(card), step, why: reason };
}

// Only a step the table refuses, read with the project's config as the governed commands read it (--base first), needs an
// exception; a refusal for another cause (no base, an unread PR) is not the table's.
async function assertRefused({ projectDir, card, step, base, config, readPr }) {
  const gate = await tableStep({ projectDir, cardId: card, step, base, config, readPr });
  if (gate.legal) throw new Error(`step-except: ${step} is already legal for ${card} from ${gate.state}: no exception is needed`);
  if (!gate.byTable) throw new Error(`step-except: ${gate.reason}`);
}

/** @returns {Promise<{card: string, step: string, diff: string, file: string}>} */
export async function stepExceptCommand({
  card: rawCard, step: rawStep, why, base, config = null, projectDir = config?.projectDir ?? process.cwd(), home, kjVersion = "unknown", readPr = readPrState, deps = {}, print = console.log,
}) {
  const { card, step, why: reason } = validInput({ card: rawCard, step: rawStep, why });
  await assertRefused({ projectDir, card, step, base, config, readPr });
  const diff = treeDiffHash(projectDir); // before the person is asked: a tree no exception can hold refuses first
  humanAct("step-except", { env: deps.env, tty: deps.tty, ancestry: deps.ancestry, confirm: deps.confirm, projectDir });
  const files = stepExceptionFiles({ card, step, diff, why: reason });
  const summary = `exception for ${card}: ${step} once, at diff ${diff.slice(0, 12)}: ${reason}`;
  const { signature } = await signAct("step-except", {
    projectDir, home, kjVersion, files, deps: { phone: deps.phone },
    changes: [{ file: files[0].file, status: "new", summary, diff: summary, truncated: false }],
  });
  if (!signature) throw new Error("step-except: the exception needs the phone's signature, and no phone signed it: enroll one with kj identity enroll-phone");
  const file = saveStepException(projectDir, { card, step, diff, why: reason, signature });
  print(`✓ signed exception: ${step} runs once for ${card} at diff ${diff.slice(0, 12)}`);
  return { card, step, diff, file };
}
