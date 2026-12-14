// KJC-TSK-1934 (the maintainer, 2026-12-14, ADR 0081 phase 0): a reproducible measure of what each
// frame of kj stage costs (draw calls, triangles, CPU ms) against a budget. Pure: no DOM, no THREE;
// main.js feeds it one sample per render when the address carries ?bench=N.
export const BUDGET = Object.freeze({ calls: 150, triangles: 150_000, cpuMs: 4 });

const MAX_FRAMES = 2000;
const MEASURES = ['calls', 'triangles', 'cpuMs'];

/** The `bench` parameter as a positive whole number (capped), 0 when absent or invalid. */
export function benchFrames(search) {
  const raw = new URLSearchParams(search).get('bench');
  if (raw === null || !/^\d+$/.test(raw.trim())) return 0;
  return Math.min(Number(raw), MAX_FRAMES);
}

const rank = (sorted, q) => sorted[Math.ceil(q * sorted.length) - 1];

function describeMeasure(values) {
  const sorted = values.toSorted((a, b) => a - b);
  return { median: rank(sorted, 0.5), p95: rank(sorted, 0.95), max: sorted.at(-1) };
}

/** Median, p95 (nearest rank) and max of each measure, and the budget limits the p95 exceeds. */
export function summarise(samples) {
  if (!samples.length) throw new Error('summarise needs at least one sample');
  const summary = { frames: samples.length };
  for (const key of MEASURES) summary[key] = describeMeasure(samples.map((s) => s[key]));
  summary.over = MEASURES.filter((key) => summary[key].p95 > BUDGET[key]);
  return summary;
}

/** Collects samples and publishes the summary once, on the frame that completes the count. */
export function createProbe(frames, publish) {
  const samples = [];
  let done = false;
  return {
    record(sample) {
      if (done || samples.length >= frames) return;
      samples.push(sample);
      if (samples.length === frames) { done = true; publish(summarise(samples)); }
    },
    /** Publishes why the frames cannot be measured, once; later samples and reasons are ignored. */
    cannot(reason) {
      if (done) return;
      done = true;
      publish({ error: reason });
    },
  };
}
