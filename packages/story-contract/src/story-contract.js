/**
 * HU-3333 (epic #3332, ADR 0029): what every task manager (GitHub Issues, Linear...) must offer.
 *
 *   create({ title, acceptanceCriteria, tests, ref }) -> Hu
 *   list()                      -> Hu[]
 *   move(id, status)            -> Hu     (read back after writing)
 *   claim(id, who, { release }) -> Hu
 *
 * Optional, the id format of the manager (the core never assumes HU-<n>):
 *   isId(ref)        -> boolean  (is this text one of my ids; no manager matching = refused loud)
 *   canonicalId(ref) -> string   (the id as list() returns it; default: the ref as typed)
 *   idHint           -> string   (how an id looks, for messages)
 *
 * Declared by every manager (HU-3337, ADR 0029): what it can show and manage, so kj says so.
 *   capabilities { acceptanceCriteria: field|body, dependencies: none|partial|graph, assignee: boolean,
 *                  verdicts: pr|comment|none, offline: boolean (works through the core cache) }
 *   credentials  string[]  (optional) names of the environment variables it needs; [] when none
 *
 * Optional capabilities, absent meaning false (HU-3533):
 *   tier  boolean  keeps each story's tier: create({ ..., tier: { level, reason } }) and list() gives it back
 *                  ({ level, reason } or null), so kj code picks the coder model the story was planned for
 *   taskType  boolean  keeps each story's task type (HU-6078): create({ ..., taskType }) with sw, infra, doc,
 *                  add-tests or refactor, and list() gives it back as task_type, as the board holds it (a person may
 *                  write any text there), or null; the core reads a value it does not know as no type, and says so
 *   story  boolean  keeps who the story is for, its estimate and who wrote it (HU-5935): create({ ..., story: { as, want,
 *                  so }, estimate, writtenBy: { role, agent, model } }) writes them in the body around the criteria
 */
export const OPERATIONS = ["create", "list", "move", "claim"];
export const CAPABILITY_VALUES = {
  acceptanceCriteria: ["field", "body"],
  dependencies: ["none", "partial", "graph"],
  assignee: [true, false],
  verdicts: ["pr", "comment", "none"],
  offline: [true, false],
};
export const OPTIONAL_CAPABILITY_VALUES = { tier: [true, false], taskType: [true, false], story: [true, false] };
/** HU-3533: how much model a story needs, judged when it is planned. */
export const TIERS = ["trivial", "standard", "deep"];

/** A story's tier as managers store it: { level, reason } or null; an unknown level fails loud. */
export function normalizeTier(tier) {
  if (tier === null || tier === undefined) return null;
  if (!TIERS.includes(tier.level)) throw new TypeError(`story tier ${JSON.stringify(tier.level)} must be one of ${TIERS.join(", ")}`);
  return { level: tier.level, reason: tier.reason ? String(tier.reason) : null };
}
/** The fields of an Hu, whatever manager it comes from. */
export const HU_FIELDS = ["short_id", "title", "status", "claimed_by", "ref"];

/** Fail loud, naming what is missing, instead of at the first call that needs it. */
export function assertManager(manager) {
  if (manager === null || typeof manager !== "object") throw new TypeError("task manager must be an object with the story operations");
  const missing = OPERATIONS.filter((op) => typeof manager[op] !== "function");
  if (missing.length > 0) throw new TypeError(`task manager is missing ${missing.join(", ")}: it must offer ${OPERATIONS.join(", ")}`);
  const declared = manager.capabilities;
  if (declared === null || typeof declared !== "object") throw new TypeError(`task manager must declare its capabilities: ${Object.keys(CAPABILITY_VALUES).join(", ")}`);
  for (const [name, allowed] of Object.entries(CAPABILITY_VALUES)) {
    if (!allowed.includes(declared[name])) throw new TypeError(`task manager capability ${name} is ${JSON.stringify(declared[name]) ?? "missing"}: it must be one of ${allowed.join(", ")}`);
  }
  for (const [name, allowed] of Object.entries(OPTIONAL_CAPABILITY_VALUES)) {
    if (name in declared && !allowed.includes(declared[name])) throw new TypeError(`task manager capability ${name} is ${JSON.stringify(declared[name])}: it must be one of ${allowed.join(", ")}`);
  }
  const { credentials } = manager;
  if (credentials !== undefined && !(Array.isArray(credentials) && credentials.every((n) => typeof n === "string" && n !== ""))) {
    throw new TypeError("task manager credentials must be a list of environment variable names");
  }
}

const CRITERIA_AT = { field: "in their own field", body: "in the story body" };
/** What the manager can do and what it cannot, in words for the user. */
export function describeCapabilities({ capabilities: c }) {
  const can = [`acceptance criteria ${CRITERIA_AT[c.acceptanceCriteria]}`];
  const cannot = [];
  if (c.dependencies !== "none") can.push(c.dependencies === "graph" ? "the dependency graph" : "some dependencies between stories");
  if (c.dependencies !== "graph") cannot.push("the full dependency graph");
  (c.assignee ? can : cannot).push("who holds a story");
  if (c.verdicts === "none") cannot.push("review verdicts");
  else can.push(`review verdicts ${c.verdicts === "pr" ? "on the PR" : "as a comment"}`);
  (c.offline ? can : cannot).push("work offline through the core cache");
  (c.tier === true ? can : cannot).push("the tier of each story");
  return { can, cannot };
}

/** The credential variables the manager needs and the environment lacks: names only, values are never read out. */
export const missingCredentials = (manager, env = process.env) => (manager.credentials ?? []).filter((name) => !env[name]);

/** The lines `kj hu backend` prints: what is possible, and for each thing that is not, where to see it. */
export function capabilityLines(manager) {
  const { can, cannot } = describeCapabilities(manager);
  return [`  can: ${can.join("; ")}`, ...cannot.map((item) => `  cannot: ${item} — see it in the HU Board (kj board start)`)];
}
