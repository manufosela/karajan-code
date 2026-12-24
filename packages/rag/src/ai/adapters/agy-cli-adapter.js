// @ts-check
import { runCli } from '../cli-runner.js';
import { parseCliOutput } from '../output-parser.js';

/**
 * @typedef {import('../types.js').AdapterResult} AdapterResult
 */

/**
 * @typedef {Object} AdapterOptions
 * @property {string} [binary] Override the agy binary name/path. Defaults to "agy".
 * @property {string[]} [extraArgs] Additional flags appended after the required ones.
 * @property {string} [cwd]
 * @property {NodeJS.ProcessEnv} [env]
 * @property {number} [timeoutMs]
 * @property {typeof runCli} [runner] Inyección de dependencia para facilitar tests.
 * @property {typeof parseCliOutput} [parser]
 */

/**
 * HU-6021: agy (Antigravity) sucede al Gemini CLI retirado. En modo print
 * (`-p`) con `--output-format json` emite UN objeto `{status, response, usage}`;
 * un status distinto de SUCCESS puede llegar con exit 0, así que se comprueban
 * ambos. `--disable-slash-commands` evita que el contenido del prompt (p. ej.
 * "/lineas") se expanda como comando.
 */

/**
 * Wrap the user prompt asking agy to answer in strict JSON only.
 *
 * @param {string} prompt
 * @returns {string}
 */
export function buildStrictJsonPrompt(prompt) {
  return [
    'Responde EXCLUSIVAMENTE con un objeto JSON válido, sin texto adicional,',
    'sin bloques de código y sin explicaciones. El esquema sugerido es:',
    '{ "answer": string, "details"?: string }',
    '',
    'Prompt del usuario:',
    prompt,
  ].join('\n');
}

/**
 * @param {string} wrappedPrompt
 * @param {string[]} [extraArgs]
 * @returns {string[]}
 */
function buildAgyArgs(wrappedPrompt, extraArgs = []) {
  return ['-p', wrappedPrompt, '--output-format', 'json', '--disable-slash-commands', ...extraArgs];
}

/**
 * Parse agy's single-object JSON envelope; null when stdout is not one.
 *
 * @param {string} stdout
 * @returns {{ status?: unknown, response?: unknown, usage?: unknown } | null}
 */
function parseAgyEnvelope(stdout) {
  try {
    const obj = JSON.parse(String(stdout ?? '').trim());
    return obj && typeof obj === 'object' ? obj : null;
  } catch {
    return null;
  }
}

/**
 * Run a prompt against agy and normalize its output. Fails loudly when the
 * process exits non-zero or the envelope is not a SUCCESS.
 *
 * @param {string} prompt User-level prompt (will be wrapped to request strict JSON).
 * @param {AdapterOptions} [options]
 * @returns {Promise<AdapterResult>}
 */
export async function runAgyCli(prompt, options = {}) {
  const { binary = 'agy', extraArgs, cwd, env, timeoutMs, runner = runCli, parser = parseCliOutput } = options;
  const args = buildAgyArgs(buildStrictJsonPrompt(prompt), extraArgs);
  const processResult = await runner(binary, { args, cwd, env, timeoutMs });
  const envelope = parseAgyEnvelope(processResult.stdout);
  if (processResult.exitCode !== 0 || envelope?.status !== 'SUCCESS' || typeof envelope.response !== 'string') {
    const status = envelope?.status ?? 'unparseable output';
    throw new Error(
      `agy failed (exit ${processResult.exitCode}, status ${String(status)}): ` +
        `${typeof envelope?.response === 'string' ? envelope.response : processResult.stderr}`.trim(),
    );
  }
  return {
    provider: 'agy',
    process: processResult,
    parsedOutput: parser(envelope.response, processResult.stderr),
    providerMeta: { usage: envelope.usage ?? null },
  };
}
