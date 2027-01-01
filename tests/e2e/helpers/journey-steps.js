import path from "node:path";
import { pendingSeal } from "../../../src/harden/pending-seal.js";
import { parseNext } from "./journey-project.js";

export const makeStep = () => {
  let aborted = false;
  return (fn) => async (ctx) => {
    if (aborted) return ctx.skip();
    try { return await fn(ctx); } catch (err) { aborted = true; throw err; }
  };
};

export const readNext = async (p, cardId, workDir) => {
  const r = await p.run("kj", ["next", "--card", cardId], workDir);
  if (r.status !== 0) throw new Error(`kj next failed (${r.status}):\n${r.output}`);
  return { ...r, ...parseNext(r.output) };
};

export const sealState = (p, output) => {
  const dirty = p.git("status", "--porcelain", "--untracked-files=all").split("\n").filter(Boolean).map((l) => l.slice(3));
  return {
    dirty,
    sealed: pendingSeal(p.dir),
    named: dirty.every((f) => {
      const folder = path.posix.dirname(f);
      return output.includes(f) || (folder !== "." && output.includes(folder));
    }),
  };
};
