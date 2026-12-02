/** HU-5262: `kj acts` prints the last 20 runs of human acts (local log). */
import { formatAct, readActs } from "../harden/acts-log.js";

export function actsCommand({ log = console.log, home } = {}) {
  const records = readActs({ home, count: 20 });
  if (!records.length) log("ningún acto humano registrado todavía");
  for (const r of records) log(formatAct(r));
  return 0;
}
