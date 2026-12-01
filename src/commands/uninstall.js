/** `kj uninstall` (HU-5200, HU-5223): shows what kj wrote outside the projects and runs; `--yes`, by a person, removes it. */
import os from "node:os";
import { writeFileAtomic } from "../../packages/ai-trash/src/atomic-write.js";
import { refuseAgentSession } from "../harden/human-act.js";
import { collectPlan } from "../uninstall/plan.js";

async function removeAll(items, { write, print }) {
  let failed = 0;
  for (const { what, action, file, text, previous, apply } of items) {
    try {
      await (apply ? apply() : write(file, text, previous));
      print(`✓ ${action === "stop" ? "stopped" : "removed"}: ${what}`);
    } catch (error) {
      failed += 1;
      print(`✗ ${what}: ${error.message}`);
    }
  }
  return failed;
}

export async function uninstallCommand({ yes = false, home = os.homedir(), env = process.env, human = {}, write = writeFileAtomic, runtime, print = console.log } = {}) {
  if (yes) refuseAgentSession("kj uninstall --yes", human);
  const plan = await collectPlan({ home, env, runtime });
  if (!yes) for (const { action, what } of plan.items) print(`would ${action}: ${what}`);
  const failed = yes ? await removeAll(plan.items, { write, print }) : 0;
  if (plan.items.length === 0) print("Nothing for kj to remove outside the projects.");
  for (const { what, why } of plan.left) print(`left: ${what} (${why})`);
  if (!yes && plan.items.length > 0) print("Nothing changed. To remove it: kj uninstall --yes");
  return { ...plan, failed };
}
