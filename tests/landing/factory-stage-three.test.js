// HU-5967 (KJL-TSK-0184, ADR 0052 & ADR 0082): with the landing deployed, the factory
// page's import map resolves `three` to the `three-stage.min.js` that copy-stage copies
// from the board, and the factory scene builds and replays HU-6215 completely.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as THREE from "three";
import { copyStage } from "../../apps/landing/scripts/copy-stage.mjs";
import { asNow, shifted, timeline } from "../../apps/landing/public/factory/replay-timeline.js";

// The repo installs no three: resolve bare `three` to the stage's own bundle.
vi.mock("three", () => import("../../packages/hu-board/public/stage/three-stage.min.js"));

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const BOARD = fileURLToPath(new URL("../../packages/hu-board/public/", import.meta.url));
const FACTORY = fileURLToPath(new URL("../../apps/landing/public/factory/", import.meta.url));
const FIREBASE_JSON = fileURLToPath(new URL("../../apps/landing/firebase.json", import.meta.url));
const PLAY_ORIGIN = "https://karajancode.com/factory/play/";

const dirs = [];
const fresh = () => {
  const dir = mkdtempSync(join(tmpdir(), "kj-factory-three-"));
  dirs.push(dir);
  return dir;
};

const importMapOf = () => {
  const html = readFileSync(join(FACTORY, "play", "index.html"), "utf8");
  return JSON.parse(html.match(/<script type="importmap">([\s\S]*?)<\/script>/)[1]).imports;
};

const threeNamesUsed = (source) => [
  ...[...source.matchAll(/\bTHREE\.([A-Za-z0-9_]+)/g)].map(([, name]) => name),
  ...[...source.matchAll(/import\s*\{([^}]*)\}\s*from\s*'three'/g)]
    .flatMap(([, list]) => list.split(","))
    .map((entry) => entry.split(" as ")[0].trim())
    .filter(Boolean),
];

const stubCanvasDocument = () => {
  const pen = () => new Proxy(
    {
      measureText: () => ({ width: 0 }),
      createRadialGradient: () => ({ addColorStop() {} }),
      createLinearGradient: () => ({ addColorStop() {} }),
    },
    { get: (t, k) => t[k] ?? (() => {}), set: () => true },
  );
  const el = () => ({ width: 0, height: 0, style: {}, dataset: {}, getContext: pen, replaceChildren() {}, append() {} });
  vi.stubGlobal("document", { createElement: el });
  vi.stubGlobal("innerWidth", 1280);
  vi.stubGlobal("innerHeight", 720);
};

const isGitIgnored = (relPath) => {
  try {
    execFileSync("git", ["-C", ROOT, "check-ignore", "-q", relPath], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};

describe("factory page stage three bundle (HU-5967)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    while (dirs.length) rmSync(dirs.pop(), { recursive: true, force: true });
  });

  it("resolves three in the factory page import map to the three-stage.min.js that copy-stage copies from the board", () => {
    const imports = importMapOf();
    const resolved = new URL(imports.three, PLAY_ORIGIN);
    expect(resolved.pathname).toBe("/factory/three-stage.min.js");

    const to = fresh();
    copyStage({ board: BOARD, to });
    const relPath = resolved.pathname.slice("/factory/".length);
    expect(existsSync(join(to, relPath))).toBe(true);
    expect(readFileSync(join(to, relPath))).toEqual(readFileSync(join(BOARD, "stage", "three-stage.min.js")));

    // Even when a stage module changes (so stage-<hash> changes), the same resolved URL still receives the copied bundle.
    const changedBoard = fresh();
    const sentinel = 'export const MARKER_STAGE_THREE_HU5967 = "MARKER_STAGE_THREE_HU5967";\n';
    mkdirSync(join(changedBoard, "stage"), { recursive: true });
    writeFileSync(join(changedBoard, "stage.html"), "<style>.stage-label{}</style>");
    writeFileSync(join(changedBoard, "stage", "factory.js"), "export const MARKER_SCENE_HU5967 = 1;\n");
    writeFileSync(join(changedBoard, "stage", "three-stage.min.js"), sentinel);
    copyStage({ board: changedBoard, to });
    expect(readFileSync(join(to, relPath), "utf8")).toBe(sentinel);
  });

  it("deploys three-stage.min.js via predeploy copy-stage without keeping a second copy in git", () => {
    const firebase = JSON.parse(readFileSync(FIREBASE_JSON, "utf8"));
    const main = firebase.hosting.find((h) => h.target === "main");
    expect(main.predeploy).toContain("node scripts/copy-stage.mjs");
    expect(isGitIgnored("apps/landing/public/factory/three-stage.min.js")).toBe(true);
    const tracked = execFileSync("git", ["-C", ROOT, "ls-files", "apps/landing/public/factory/three-stage.min.js"], { encoding: "utf8" }).trim();
    expect(tracked).toBe("");
  });

  it("exports every three.js name used by replay.js and the copied stage modules", async () => {
    const resolved = new URL(importMapOf().three, PLAY_ORIGIN);
    const to = fresh();
    const { dir } = copyStage({ board: BOARD, to });
    const relPath = resolved.pathname.startsWith("/factory/") ? resolved.pathname.slice("/factory/".length) : "";
    const bundlePath = relPath ? join(to, relPath) : "";
    expect(Boolean(bundlePath) && existsSync(bundlePath)).toBe(true);

    const copiedThree = await import(pathToFileURL(bundlePath).href);
    const sceneDir = join(to, dir);
    const sources = [
      readFileSync(join(FACTORY, "replay.js"), "utf8"),
      ...readdirSync(sceneDir, { recursive: true })
        .filter((f) => f.endsWith(".js") && !/(^|\/)three[^/]*\.min\.js$/.test(f))
        .map((f) => readFileSync(join(sceneDir, f), "utf8")),
    ];
    const missing = [...new Set(sources.flatMap(threeNamesUsed))].filter((name) => !(name in copiedThree));
    expect(missing).toEqual([]);
    expect(copiedThree.REVISION).toBe("187");
    expect(copiedThree.PCFShadowMap).toBeDefined();
    expect(copiedThree.ACESFilmicToneMapping).toBeDefined();
  });

  it("builds and replays every event of HU-6215 with three-stage.min.js, showing coder, reviewer and Solomon", async () => {
    stubCanvasDocument();
    const to = fresh();
    const { dir } = copyStage({ board: BOARD, to });
    const from = (name) => import(pathToFileURL(join(to, dir, `${name}.js`)).href);
    const [factory, layout, live, rest] = await Promise.all(["factory", "layout", "live", "rest"].map(from));

    const demo = JSON.parse(readFileSync(join(FACTORY, "demo-hu-6215.json"), "utf8"));
    const renderer = { shadowMap: {} };
    const { scene, camera, target, floor } = factory.createFactory(renderer);
    const built = factory.buildFactory(scene, demo.lanes);
    built.showRowAgents({ coder: "claude", reviewer: "codex", solomon: "agy" });
    const meshes = [];
    scene.traverse((obj) => { if (obj.isMesh) meshes.push(obj); });

    const counts = { replaceChildren() {}, append() {} };
    const statusLines = [];
    const state = rest.acrossLanes(shifted(demo.state, Date.now() - Date.parse(demo.from)).lanes);
    const controller = live.createLive(
      { scene, ...built, camera, render() {}, refit() {} },
      { state, tell: (lines) => statusLines.push(lines), counts },
    );
    const settled = controller.settle();
    const steps = timeline(demo.events);
    let sawReviewFigure = false;
    for (let i = 0; i < steps.length; i += 1) {
      controller.push(asNow(steps[i].event, Date.now()), i * 100);
      controller.frame(i * 100 + 16);
      if (controller.reviewFigures().length > 0) sawReviewFigure = true;
    }

    expect(renderer.shadowMap).toEqual({ enabled: true, type: THREE.PCFShadowMap });
    expect(scene.background.getHex()).toBe(0x0f1520);
    expect(floor).toBeInstanceOf(THREE.Mesh);
    expect(camera).toBeInstanceOf(THREE.PerspectiveCamera);
    expect(target).toBeInstanceOf(THREE.Vector3);
    expect(built.hall.count()).toBe(demo.lanes.length);
    expect(layout.hallWidth(built.hall.count())).toBeGreaterThan(0);
    expect(meshes.length).toBeGreaterThan(0);
    expect(settled.lines.length).toBeGreaterThan(0);
    expect(statusLines.length).toBeGreaterThanOrEqual(demo.events.length);
    expect(built.rowPosts.review.group.children.length).toBeGreaterThan(0);
    expect(built.rowPosts.solomon.group.children.length).toBeGreaterThan(0);
    expect(sawReviewFigure).toBe(true);

    // The deployed page itself must point to that copied three-stage.min.js.
    const resolved = new URL(importMapOf().three, PLAY_ORIGIN);
    expect(resolved.pathname).toBe("/factory/three-stage.min.js");
    expect(existsSync(join(to, resolved.pathname.slice("/factory/".length)))).toBe(true);
  });
});
