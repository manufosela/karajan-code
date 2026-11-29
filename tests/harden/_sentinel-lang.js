// HU-5116: pins the Sentinel's language for a file's tests (a throwaway KARAJAN_HOME
// with `language: <lang>` and the matching locale), so no test inherits ~/.karajan.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach } from "vitest";

const LOCALES = { en: "en_US.UTF-8", es: "es_ES.UTF-8" };
const PINNED = ["KARAJAN_HOME", "KJ_HOME", "LANG", "LC_ALL", "LC_MESSAGES", "LANGUAGE"];

/** The locale that pins a Sentinel spawned with an env built once (beforeAll). @param {"en" | "es"} lang */
export const sentinelLocale = (lang) => ({ LANG: LOCALES[lang], LC_ALL: LOCALES[lang] });

/** @param {"en" | "es"} lang @returns {void} */
export const pinSentinelLanguage = (lang) => {
  let saved;
  let home;
  beforeEach(() => {
    saved = Object.fromEntries(PINNED.map((name) => [name, process.env[name]]));
    home = fs.mkdtempSync(path.join(os.tmpdir(), "kj-sentinel-lang-"));
    fs.writeFileSync(path.join(home, "kj.config.yml"), `language: ${lang}\n`);
    for (const name of PINNED) delete process.env[name];
    Object.assign(process.env, { KARAJAN_HOME: home, ...sentinelLocale(lang) });
  });
  afterEach(() => {
    for (const name of PINNED) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
    fs.rmSync(home, { recursive: true, force: true });
  });
};
