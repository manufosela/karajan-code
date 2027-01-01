/**
 * HU-2782 (ADR 0039, decision 2): atril indexes English, so a query in another
 * language is translated first, by the `translator` role (it inherits the coder).
 */
import { createAgent } from "../agents/index.js";
import { backupAtLimit, callLimits, whyGone } from "../agents/call-limits.js";
import { assertAgentsAvailable } from "../agents/availability.js";
import { buildRoleFallbackChain } from "../brain/role-fallback-chain.js";
import { resolveRole } from "../config/role-resolver.js";
import { agentAnswerText } from "../review/parser.js";

// The same Spanish stopword list as packages/atril/src/lang.js (HU-2781); copied, not imported from atril's internals.
const SPANISH_STOPWORDS = new Set("de del la las el los para por con sin una unos unas que como cuando donde este esta estos estas pero sobre entre segun mas muy tambien hacer usar y o en es son al su sus lo se".split(" "));
const stripAccents = (text) => text.normalize("NFD").replaceAll(/\p{Diacritic}/gu, "");

/** Deterministic gate, no model needed: text outside ASCII or a Spanish stopword means not English. */
export const looksNonEnglish = (query) => /[^\u0000-\u007F]/.test(query)
  || stripAccents(query.toLowerCase()).split(/[^a-z]+/).some((token) => SPANISH_STOPWORDS.has(token));

const PROMPT = (query) => `Detect the language of this skill-search query and translate it to English.
Answer ONLY a JSON object {"lang":"<ISO 639-1 code>","english":"<the query in English>"}, no fences, no explanation.

Query: ${JSON.stringify(query)}`;

const DESCRIPTIONS_PROMPT = (texts, lang) => `Translate each of these skill descriptions from English into the language with ISO 639-1 code ${JSON.stringify(lang)}.
Answer ONLY a JSON array of ${texts.length} strings, in the same order, no fences, no explanation.

Descriptions: ${JSON.stringify(texts)}`;

async function askJson(ask, prompt) {
  const text = String(await ask(prompt)).replace(/^```[a-z]*\n?|```\s*$/g, "").trim();
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new Error(`the translator answer is not valid JSON (${err.message})`, { cause: err });
  }
}

/** One batched agent call back into the asker's language. Throws unless the answer is one string per text. */
export async function translateDescriptions({ texts, lang, ask }) {
  const parsed = await askJson(ask, DESCRIPTIONS_PROMPT(texts, lang));
  if (!Array.isArray(parsed) || parsed.length !== texts.length || !parsed.every((t) => typeof t === "string")) {
    throw new Error(`the translator answer is not a JSON array of ${texts.length} strings`);
  }
  return parsed;
}

/** One agent call: `ask(prompt)` returns the agent's text. Throws when the answer is unusable. */
export async function translateQuery({ query, ask }) {
  const parsed = await askJson(ask, PROMPT(query));
  if (typeof parsed?.english !== "string" || !parsed.english.trim()) throw new Error("the translator answer has no english text");
  return { lang: typeof parsed.lang === "string" ? parsed.lang : null, english: parsed.english.trim() };
}

/** The panel's translator, as `ask(prompt) => text`; never a silent fallback to another agent: a backup that answers for it is said (HU-6350). */
export function panelAsk({ config, logger, create = createAgent, check = assertAgentsAvailable }) {
  return async (prompt) => {
    let { provider } = resolveRole(config, "translator");
    await check([provider]);
    const task = { prompt, role: "translator", ...callLimits(config) };
    let res = await create(provider, config, logger).runTask(task);
    let backup = backupAtLimit(res, provider, buildRoleFallbackChain({ config, role: "translator", createAgentFn: create, logger }));
    while (backup) {
      logger?.warn?.(`the translator's agent ${provider} ${whyGone(res)}: switching to its backup ${backup.provider}`);
      provider = backup.provider;
      res = await backup.agent.runTask(task);
      backup = backupAtLimit(res, provider, backup.fallback);
    }
    if (!res?.ok) throw new Error(`${provider}: ${res?.error || "no output"}`);
    return agentAnswerText(res.output);
  };
}
