import { describe, expect, it, beforeEach, afterEach } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { writeFileAtomic } from "../../packages/ai-trash/src/atomic-write.js";

describe("writeFileAtomic (HU-5207)", () => {
  let dir;
  let file;
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "kj-atomic-"));
    file = path.join(dir, "config.json");
  });
  afterEach(() => fs.rm(dir, { recursive: true, force: true }));
  const modeOf = async (f) => (await fs.stat(f)).mode & 0o777;

  it.skipIf(process.platform === "win32")("creates a new file 0600 and keeps the mode of an existing one", async () => {
    await writeFileAtomic(file, "one", null);
    expect(await modeOf(file)).toBe(0o600);
    await fs.chmod(file, 0o664);
    await writeFileAtomic(file, "two", "one");
    expect(await modeOf(file)).toBe(0o664);
    expect(await fs.readFile(file, "utf8")).toBe("two");
  });

  it.skipIf(process.platform === "win32").each([["an existing", "old"], ["a dangling", null]])("keeps %s symlink and writes its target", async (_label, previous) => {
    const target = path.join(dir, "dotfiles", "real.json");
    await fs.mkdir(path.dirname(target));
    if (previous !== null) await fs.writeFile(target, previous);
    await fs.symlink(path.join("dotfiles", "real.json"), file);
    await writeFileAtomic(file, "new", previous);
    expect((await fs.lstat(file)).isSymbolicLink()).toBe(true);
    expect(await fs.readFile(target, "utf8")).toBe("new");
  });

  it.each([["changed", "mine"], ["appeared", null]])("does not overwrite a file that %s meanwhile, and leaves no temp", async (_label, previous) => {
    await fs.writeFile(file, "theirs");
    await expect(writeFileAtomic(file, "new", previous)).rejects.toThrow(/changed while kj was updating it: not written/);
    expect(await fs.readFile(file, "utf8")).toBe("theirs");
    expect(await fs.readdir(dir)).toEqual(["config.json"]);
  });

  it("removes the temp and rethrows when it cannot finish", async () => {
    await fs.mkdir(file);
    await expect(writeFileAtomic(file, "new", null)).rejects.toThrow(/EISDIR/);
    expect(await fs.readdir(dir)).toEqual(["config.json"]);
  });
});
