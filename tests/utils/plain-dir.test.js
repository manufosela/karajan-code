import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { inPlainDir, openPlainFile, readPlainFile } from "../../src/utils/plain-dir.js";

let root;

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-plain-dir-")));
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});

describe("openPlainFile", () => {
  it("opens a regular file by bare name inside inPlainDir with the given flags and returns a usable fd", () => {
    fs.mkdirSync(path.join(root, "sub"), { recursive: true });
    fs.writeFileSync(path.join(root, "sub", "note.txt"), "MARKER_INIT_HU6277\n");

    const readBack = inPlainDir(root, ["sub"], () => {
      const fd = openPlainFile("note.txt", fs.constants.O_RDWR | fs.constants.O_APPEND);
      try {
        fs.writeSync(fd, "MARKER_APPENDED_HU6277\n");
      } finally {
        fs.closeSync(fd);
      }
      return fs.readFileSync("note.txt", "utf8");
    });

    expect(readBack).toBe("MARKER_INIT_HU6277\nMARKER_APPENDED_HU6277\n");
  });

  it("refuses a symbolic link with ELOOP and leaves the link target untouched", () => {
    const outside = path.join(root, "outside.txt");
    fs.writeFileSync(outside, "MARKER_OUTSIDE_HU6277\n");
    fs.mkdirSync(path.join(root, "sub"), { recursive: true });
    fs.symlinkSync(outside, path.join(root, "sub", "link.txt"));

    let caught;
    inPlainDir(root, ["sub"], () => {
      try {
        openPlainFile("link.txt", fs.constants.O_RDWR | fs.constants.O_APPEND);
      } catch (err) {
        caught = err;
      }
    });

    expect(caught?.code).toBe("ELOOP");
    expect(fs.readFileSync(outside, "utf8")).toBe("MARKER_OUTSIDE_HU6277\n");
  });

  it("refuses a directory with ENOTPLAINFILE and closes the opened descriptor", () => {
    fs.mkdirSync(path.join(root, "sub", "nested"), { recursive: true });
    const closeSpy = vi.spyOn(fs, "closeSync");

    let caught;
    inPlainDir(root, ["sub"], () => {
      try {
        openPlainFile("nested", fs.constants.O_RDONLY);
      } catch (err) {
        caught = err;
      }
    });

    expect(caught?.code).toBe("ENOTPLAINFILE");
    expect(caught?.message).toMatch(/not a plain file/);
    expect(closeSpy).toHaveBeenCalledTimes(1);
  });

  it.skipIf(process.platform === "win32")("refuses a FIFO without blocking, throws ENOTPLAINFILE, closes its fd, and writes nothing", () => {
    fs.mkdirSync(path.join(root, "sub"), { recursive: true });
    const fifo = path.join(root, "sub", "pipe.txt");
    execFileSync("mkfifo", [fifo]);
    const reader = fs.openSync(fifo, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
    const closeSpy = vi.spyOn(fs, "closeSync");

    let caught;
    try {
      inPlainDir(root, ["sub"], () => {
        try {
          openPlainFile("pipe.txt", fs.constants.O_WRONLY);
        } catch (err) {
          caught = err;
        }
      });

      expect(caught?.code).toBe("ENOTPLAINFILE");
      expect(caught?.message).toMatch(/not a plain file/);
      expect(closeSpy).toHaveBeenCalledTimes(1);
      expect(fs.readSync(reader, Buffer.alloc(16))).toBe(0);
    } finally {
      closeSpy.mockRestore();
      fs.closeSync(reader);
    }
  });

  it("throws ENOENT when opening a missing file with O_RDONLY", () => {
    fs.mkdirSync(path.join(root, "sub"), { recursive: true });

    let caught;
    inPlainDir(root, ["sub"], () => {
      try {
        openPlainFile("missing.txt", fs.constants.O_RDONLY);
      } catch (err) {
        caught = err;
      }
    });

    expect(caught?.code).toBe("ENOENT");
  });
});

describe("readPlainFile", () => {
  it("reads the UTF-8 contents of a regular file inside inPlainDir and closes its fd", () => {
    fs.mkdirSync(path.join(root, "sub"), { recursive: true });
    fs.writeFileSync(path.join(root, "sub", "data.txt"), "MARKER_READ_CONTENT_HU6277\n");
    const closeSpy = vi.spyOn(fs, "closeSync");

    const text = inPlainDir(root, ["sub"], () => readPlainFile("data.txt"));

    expect(text).toBe("MARKER_READ_CONTENT_HU6277\n");
    expect(closeSpy).toHaveBeenCalledTimes(1);
  });

  it("refuses a symbolic link with ELOOP without reading its target", () => {
    const outside = path.join(root, "outside.txt");
    fs.writeFileSync(outside, "MARKER_OUTSIDE_READ_HU6277\n");
    fs.mkdirSync(path.join(root, "sub"), { recursive: true });
    fs.symlinkSync(outside, path.join(root, "sub", "link.txt"));

    let caught;
    inPlainDir(root, ["sub"], () => {
      try {
        readPlainFile("link.txt");
      } catch (err) {
        caught = err;
      }
    });

    expect(caught?.code).toBe("ELOOP");
  });

  it("refuses a directory with ENOTPLAINFILE", () => {
    fs.mkdirSync(path.join(root, "sub", "dir"), { recursive: true });

    let caught;
    inPlainDir(root, ["sub"], () => {
      try {
        readPlainFile("dir");
      } catch (err) {
        caught = err;
      }
    });

    expect(caught?.code).toBe("ENOTPLAINFILE");
  });

  it.skipIf(process.platform === "win32")("refuses a FIFO without blocking even with no writer and throws ENOTPLAINFILE", () => {
    fs.mkdirSync(path.join(root, "sub"), { recursive: true });
    execFileSync("mkfifo", [path.join(root, "sub", "pipe.txt")]);

    let caught;
    inPlainDir(root, ["sub"], () => {
      try {
        readPlainFile("pipe.txt");
      } catch (err) {
        caught = err;
      }
    });

    expect(caught?.code).toBe("ENOTPLAINFILE");
  });

  it("throws ENOENT when the file does not exist", () => {
    fs.mkdirSync(path.join(root, "sub"), { recursive: true });

    let caught;
    inPlainDir(root, ["sub"], () => {
      try {
        readPlainFile("absent.txt");
      } catch (err) {
        caught = err;
      }
    });

    expect(caught?.code).toBe("ENOENT");
  });
});
