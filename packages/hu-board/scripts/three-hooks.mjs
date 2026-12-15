// KJC-TSK-1938, ADR 0082: a Node module resolve hook so scripts can load the stage's own modules outside
// the browser. The stage's bare `three` is its full bundle (public/stage/three-stage.min.js), as
// vitest.config.js aliases it; every other specifier resolves as Node would.
/* global URL */
const THREE_URL = new URL('../public/stage/three-stage.min.js', import.meta.url).href;

export async function resolve(specifier, context, nextResolve) {
  if (specifier === 'three') return { url: THREE_URL, shortCircuit: true };
  return nextResolve(specifier, context);
}
