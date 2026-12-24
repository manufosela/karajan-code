// @ts-check
/**
 * HU-6021: the Gemini CLI is retired; agy (Antigravity) is its successor.
 * This module stays only so existing imports keep working: both names run agy.
 *
 * @deprecated Use `runAgyCli` from `./agy-cli-adapter.js`.
 */
export { runAgyCli as runGeminiCli, buildStrictJsonPrompt } from './agy-cli-adapter.js';
