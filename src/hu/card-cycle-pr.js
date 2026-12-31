// HU-5937 (ADR 0090): what kj pr --cycle launches by the review threads its pull request leaves open: each one goes to its
// side (the tester's first, the coder's on the next kj pr), a person takes the ones kj cannot settle, and none open ends the chain.
import { resolveRole } from "../config/role-resolver.js";
import { backToSide, threadSide } from "../review/pr-threads.js";
import { SIDES } from "./cannot-fix.js";
import { PR_WRITER_ROLE } from "./pr-writer.js";
import { CYCLE_COMMANDS, currentChain, cycleHop, headOf, human, stepOrAnomaly } from "./card-cycle.js";

/** A thread handed over this many times in the chain, still open, goes to a person. */
const HANDS_BEFORE_HUMAN = 2;

/** HU-6393: where the count of a thread's hand-overs starts: after each side's first answer that it cannot fix it, as the thread then goes to the other side. */
const countFrom = (chain, id) => Math.max(...SIDES.map((side) => chain.findIndex((e) => e.cannotFix?.finding === id && e.cannotFix.side === side))) + 1;
/** HU-6393: the step a hand-over launched only answered that it cannot fix another of its threads: this one had no turn. */
const spentOnAnother = (step, id) => Boolean(step?.cannotFix) && step.cannotFix.finding !== id;
const handedIn = (chain, id) => {
  const from = countFrom(chain, id);
  return chain.filter((e, at) => at >= from && Array.isArray(e.threads) && e.threads.some((t) => t.id === id) && !spentOnAnother(chain[at + 1], id)).length;
};
const done = (url) => ({ stop: { stop: "done", reason: `pull request ${url}: no review thread is left open` } });

/** The threads that go back to their side (none yet handed, or handed once and answerable by it), or the stop that names the ones a person takes. */
function routeThreads(projectDir, cardId, { open, fresh = [] }) {
  const chain = currentChain(projectDir, cardId);
  const stuck = open.filter((t) => !backToSide(t.why) || handedIn(chain, t.id) >= HANDS_BEFORE_HUMAN);
  const named = stuck.map((t) => [`${t.id} ${t.url ?? "(no link)"}`, t.why].join(": ")).join("; ");
  if (stuck.length) return { stop: human(`review threads kj cannot settle: ${named}`) };
  const sided = fresh.map((thread) => ({ id: thread.id, side: threadSide({ projectDir, cardId, thread }) }));
  return { routed: [...open.map(({ id, side }) => ({ id, side })), ...sided] };
}

/** Where the pull request goes: done with no thread open, a person for a thread kj cannot settle, else the tester's threads to kj test --retry, or the coder's to kj code --retry. */
function afterPr(projectDir, cardId, res) {
  if (!res.threads) return done(res.url);
  const { stop, routed } = routeThreads(projectDir, cardId, res.threads);
  if (stop) return { stop };
  if (!routed.length) return done(res.url);
  const side = routed.some((t) => t.side === "tester") ? "tester" : "coder";
  return { next: side === "tester" ? "test_retry" : "code_retry", extra: { threads: routed.filter((t) => t.side === side), head: headOf(projectDir) } };
}

/**
 * kj pr --card <id> --cycle: its hop names the pull request, then hands its open review threads over or ends the chain. `run` gives
 * kj pr's result and its pin to origin's repo (GH_HOST, GH_REPO), which the step it launches keeps: in a fork clone gh's default is upstream.
 */
export async function cyclePr({ config, flags, deps = {}, run }) {
  const [projectDir, cardId] = [config?.projectDir || process.cwd(), flags.card];
  const { provider: agent = null, model = null } = resolveRole(config, PR_WRITER_ROLE);
  const hop = { command: CYCLE_COMMANDS.pr(cardId), agent, model, base: flags.base ?? null };
  return stepOrAnomaly({ projectDir, cardId, hop, run: async () => {
    const { value: res, pin } = await run();
    const worked = res.writtenBy ? { ranBy: res.writtenBy.agent, ranModel: res.writtenBy.model } : {};
    const outcome = `${res.created ? "opened" : "updated"} ${res.url}`;
    return { ...res, cycle: await cycleHop({ projectDir, cardId, launch: deps.launch, env: pin, worked, hop: { ...hop, outcome }, ...afterPr(projectDir, cardId, res) }) };
  } });
}
