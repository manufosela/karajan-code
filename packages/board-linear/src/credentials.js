// HU-5617 (ADR 0079): the Linear OAuth token kj login linear stores in the Karajan home, never in a repo.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { BoardRejectedError } from "./board-errors.js";

const FILE = "linear-credentials.json";

/** linear-credentials.json in KARAJAN_HOME, else ~/.karajan, both read from the env passed in. */
export const linearCredentialsPath = ({ env = process.env } = {}) => join(env.KARAJAN_HOME || join(env.HOME || homedir(), ".karajan"), FILE);

/** The stored credentials, or null when there are none. A malformed file is refused without echoing its text. */
export function readLinearCredentialsSync({ env = process.env } = {}) {
  const file = linearCredentialsPath({ env });
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch (err) {
    if (err.code === "ENOENT") return null;
    throw new BoardRejectedError(`${file} cannot be read (${err.code ?? "unknown error"}): run kj login linear again`);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new BoardRejectedError(`${file} is not valid JSON: run kj login linear again`);
  }
}

export const readLinearCredentials = async (options) => readLinearCredentialsSync(options);

/** The access token kj login linear stored, or the refusal that says how to sign in. */
export function storedLinearToken({ env = process.env } = {}) {
  const token = readLinearCredentialsSync({ env })?.access_token;
  if (typeof token !== "string" || token === "") throw missingLinearCredentials();
  return token;
}

/** Written to a temp file of its own with mode 0600 and renamed over the old one, so no reader sees half a file. */
export async function writeLinearCredentials(credentials, { env = process.env } = {}) {
  const file = linearCredentialsPath({ env });
  const temp = `${file}.${randomUUID()}.tmp`; // one per write: two writes in the same millisecond never share it
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  try {
    await writeFile(temp, JSON.stringify(credentials), { mode: 0o600, flag: "wx" });
    await rename(temp, file);
  } catch (err) {
    if (err.code !== "EEXIST") await rm(temp, { force: true }); // EEXIST: the temp is not this write's to remove
    throw err;
  }
}

/** Logout: the stored credentials are gone; already absent is fine. */
export async function deleteLinearCredentials({ env = process.env } = {}) {
  await rm(linearCredentialsPath({ env }), { force: true });
}

/** The refusal when kj has neither LINEAR_API_KEY nor a stored sign-in. */
export const missingLinearCredentials = () => Object.assign(
  new BoardRejectedError("Linear needs credentials: export LINEAR_API_KEY or run kj login linear"),
  { code: "MISSING_CREDENTIALS", fix: "export LINEAR_API_KEY=<your key>, or run kj login linear" },
);
