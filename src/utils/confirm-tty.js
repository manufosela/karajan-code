import readline from "node:readline";

/**
 * Interactive terminal confirmation: only y or yes is a yes. Returns false when stdin
 * is not a TTY, so non-interactive contexts don't hang forever, and when it ends unanswered.
 *
 * @param {string} describe
 * @param {NodeJS.WritableStream} [output] where the question is written
 * @returns {Promise<boolean>}
 */
export function confirmViaTty(describe, output = process.stdout) {
  return new Promise((resolve) => {
    if (!process.stdin.isTTY) {
      resolve(false);
      return;
    }
    const rl = readline.createInterface({ input: process.stdin, output });
    rl.on("close", () => resolve(false));
    rl.question(`? ${describe} [y/N] `, (answer) => {
      resolve(/^y(es)?$/i.test(answer.trim()));
      rl.close();
    });
  });
}
