// KJC-TSK-1934 (the maintainer, 2026-12-14, ADR 0081 phase 0): `npm run bench:stage -- <stage-url> [frames]`
// opens the stage with ?bench=N in the system's headless Chrome, waits for window.__stageBench and
// judges it against the budget. No dependency: Chrome DevTools Protocol over Node's own WebSocket.
// KJC-TSK-1967: with --scene <file> the stage measures that fixed factory instead of the board's.
/* global process, console, fetch, WebSocket, URL, Buffer, setTimeout, clearTimeout */
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { BUDGET } from '../public/stage/bench.js';

const USAGE = 'usage: npm run bench:stage -- [--scene <file>] <stage-url> [frames]';
const DEFAULT_FRAMES = 120;
const CHROME_PATHS = [
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
];
const MEASURES = ['calls', 'triangles', 'cpuMs'];

/** Takes `--scene <file>` out of argv, wherever it is. */
function takeScene(argv) {
  const at = argv.indexOf('--scene');
  if (at === -1) return { rest: argv, scene: undefined };
  const scene = argv[at + 1];
  if (!scene || scene.startsWith('--')) throw new Error(`${USAGE}\n--scene needs a file`);
  return { rest: argv.toSpliced(at, 2), scene };
}

export function parseArgs(argv) {
  const { rest, scene } = takeScene(argv);
  const [address, rawFrames] = rest;
  if (!address) throw new Error(USAGE);
  const url = new URL(address);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error(`${USAGE}\nthe stage url must be http or https`);
  const frames = rawFrames === undefined ? DEFAULT_FRAMES : Number(rawFrames);
  if (!Number.isInteger(frames) || frames < 1) throw new Error(`${USAGE}\nframes must be a positive whole number, got "${rawFrames}"`);
  return { url: address, frames, ...(scene === undefined ? {} : { scene }) };
}

/** The scene file's text, when it is a factory state as /api/stage/state answers it. */
export function readScene(text) {
  let state;
  try {
    state = JSON.parse(text);
  } catch (error) {
    throw new Error(`the scene is not JSON: ${error.message}`, { cause: error });
  }
  if (!Array.isArray(state?.lanes)) throw new Error('the scene has no "lanes" array');
  return text;
}

export function benchUrl(url, frames) {
  const target = new URL(url);
  target.searchParams.set('bench', String(frames));
  return target.toString();
}

export function chromeBinary(env, exists) {
  if (env.CHROME_PATH) return env.CHROME_PATH;
  const found = CHROME_PATHS.find((path) => exists(path));
  if (!found) throw new Error('no Chrome or Chromium found: install one or set CHROME_PATH to its binary');
  return found;
}

const fmt = (value) => String(Math.round(value * 10) / 10);

export function report(summary) {
  if (summary.error) return { lines: [`cannot measure: ${summary.error}`], code: 2 };
  const lines = MEASURES.map((name) => {
    const { median, p95, max } = summary[name];
    const flag = summary.over.includes(name) ? '  OVER' : '';
    return `${name.padEnd(10)} median ${fmt(median)}  p95 ${fmt(p95)}  max ${fmt(max)}  budget ${BUDGET[name]}${flag}`;
  });
  lines.push(summary.over.length > 0 ? `over budget: ${summary.over.join(', ')}` : 'all limits hold');
  return { lines, code: summary.over.length > 0 ? 1 : 0 };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function launchChrome(binary, userDataDir) {
  return spawn(binary, [
    '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${userDataDir}`,
    '--window-size=1600,900', '--no-first-run', '--no-default-browser-check',
    // Since Chrome 159 a headless Chrome without hardware WebGL does not fall back to software by itself.
    // Safe here: the bench only opens the stage of this repo.
    '--enable-unsafe-swiftshader', 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
}

function debuggingPort(chrome, timeoutMs) {
  return new Promise((resolve, reject) => {
    let seen = '';
    const timer = setTimeout(() => reject(new Error('Chrome did not announce its debugging port')), timeoutMs);
    chrome.once('error', (error) => { clearTimeout(timer); reject(error); });
    chrome.stderr.on('data', (chunk) => {
      seen += chunk;
      const match = /DevTools listening on ws:\/\/[^:]+:(\d+)\//.exec(seen);
      if (match) { clearTimeout(timer); resolve(match[1]); }
    });
  });
}

async function pageSocket(port) {
  const response = await fetch(`http://127.0.0.1:${port}/json/list`);
  const target = (await response.json()).find((entry) => entry.type === 'page');
  if (!target) throw new Error('Chrome has no page target');
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', () => reject(new Error('could not connect to the page')), { once: true });
  });
  return socket;
}

const channels = new WeakMap();

// codex on HU-5695: a request fails instead of waiting forever when the page does not answer in
// time, or when the DevTools socket closes or errors (and so does any request made after that).
function openChannel(socket) {
  let nextId = 0;
  let lost = null;
  const pending = new Map();
  socket.addEventListener('message', ({ data }) => {
    const message = JSON.parse(data);
    pending.get(message.id)?.resolve(message);
  });
  const fail = () => {
    lost ??= new Error('lost the DevTools connection to the page');
    for (const request of pending.values()) request.reject(lost);
  };
  for (const type of ['close', 'error']) socket.addEventListener(type, fail);
  return (method, params, timeoutMs) => {
    if (lost) return Promise.reject(lost);
    nextId += 1;
    const id = nextId;
    let timer;
    return new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('the page did not answer in time')), timeoutMs);
      pending.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params }));
    }).finally(() => { clearTimeout(timer); pending.delete(id); });
  };
}

/** One channel per socket, so every command takes its id from the same count. */
function sender(socket) {
  if (!channels.has(socket)) channels.set(socket, openChannel(socket));
  return channels.get(socket);
}

export function evaluator(socket) {
  const send = sender(socket);
  return (expression, timeoutMs) => send('Runtime.evaluate', { expression }, timeoutMs);
}

const COMMAND_MS = 30_000;

/** A command the bench cannot go on without: an error answer fails it. */
async function command(send, method, params) {
  const { error, result } = await send(method, params, COMMAND_MS);
  const failure = error?.message ?? result?.errorText;
  if (failure) throw new Error(`${method} failed: ${failure}`);
}

/** What the bench does with a paused request: the scene for the state, no live events. */
function answerFor({ requestId, request }, scene) {
  const { pathname } = new URL(request.url);
  if (pathname === '/api/events') return ['Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }];
  if (pathname !== '/api/stage/state') return ['Fetch.continueRequest', { requestId }];
  const responseHeaders = [{ name: 'Content-Type', value: 'application/json' }];
  const body = Buffer.from(scene, 'utf8').toString('base64');
  return ['Fetch.fulfillRequest', { requestId, responseCode: 200, responseHeaders, body }];
}

function serveScene(socket, send, scene) {
  socket.addEventListener('message', ({ data }) => {
    const { method, params } = JSON.parse(data);
    if (method !== 'Fetch.requestPaused') return;
    // The page may drop a request before its answer arrives: said, not fatal.
    command(send, ...answerFor(params, scene)).catch((error) => console.error(error.message));
  });
}

const WEBGL2_PROBE = "document.createElement('canvas').getContext('webgl2') !== null";

/** Fails at once when the page Chrome starts with (about:blank) cannot give a WebGL2 context. */
async function requireWebGL2(socket) {
  const { result } = await evaluator(socket)(WEBGL2_PROBE, COMMAND_MS);
  if (result?.result?.value !== true) {
    throw new Error('the page has no WebGL2 context: the stage cannot be measured without WebGL2');
  }
}

/** Opens the stage with ?bench=N, over the scene when one is given. */
export async function openStage(socket, { url, frames, scene }) {
  const send = sender(socket);
  if (scene !== null) {
    serveScene(socket, send, scene);
    await command(send, 'Fetch.enable', { patterns: [{ urlPattern: '*/api/*' }] });
  }
  await command(send, 'Page.navigate', { url: benchUrl(url, frames) });
}

async function waitForSummary(evaluate, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const { result } = await evaluate('JSON.stringify(globalThis.__stageBench ?? null)', deadline - Date.now());
    const summary = JSON.parse(result?.result?.value ?? 'null');
    if (summary !== null) return summary;
    await sleep(500);
  }
  throw new Error(`the stage published no summary within ${Math.round(timeoutMs / 1000)} s`);
}

// Waits for Chrome to exit, so it stops writing its profile before the profile is removed. A Chrome
// that never started (no pid: the spawn failed) emits no exit event, nor one that already exited.
async function stopChrome(chrome) {
  if (chrome.pid === undefined || chrome.exitCode !== null || chrome.signalCode !== null) return;
  const exited = once(chrome, 'exit');
  chrome.kill();
  await exited;
}

async function measure({ url, frames, scene: file }) {
  const scene = file === undefined ? null : readScene(await readFile(file, 'utf8'));
  const userDataDir = await mkdtemp(join(tmpdir(), 'bench-stage-'));
  const chrome = launchChrome(chromeBinary(process.env, existsSync), userDataDir);
  try {
    const socket = await pageSocket(await debuggingPort(chrome, 30_000));
    await requireWebGL2(socket);
    await openStage(socket, { url, frames, scene });
    // The stage draws about 6 frames a second at rest.
    return await waitForSummary(evaluator(socket), (frames / 6 + 60) * 1000);
  } finally {
    await stopChrome(chrome);
    await rm(userDataDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
}

async function main() {
  const { lines, code } = report(await measure(parseArgs(process.argv.slice(2))));
  console.log(lines.join('\n'));
  return code;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    process.exit(await main());
  } catch (error) {
    console.error(error.message);
    process.exit(2);
  }
}
