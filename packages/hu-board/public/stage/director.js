// KJC-TSK-1406 (ADR 0046): the stage director. It turns the events of the
// board stream into cues for the method's pieces, and folds a burst of the
// same event into one cue with a count, so fifty denials in a second are one
// flash marked x50, not fifty. No three.js here: the scene reads the cues.

/** How long a cue plays, in ms. A same event inside it joins the cue. */
export const CUE_MS = 1400;

const tone = (passed) => (passed ? 'approve' : 'refuse');
/** KJC-TSK-1524: the pieces kj review's checks move. */
// KJC-TSK-1869: a TDD check flashes no piece; each workshop's traffic light shows it.
// KJC-TSK-1875: nor a Sonar check; each workshop's Sonar light shows it.
export const METHOD_PIECES = new Set(['steward']);

/** The piece an event moves, and how; null for what the stage does not draw. */
export function cueFor(event) {
  switch (event?.type) {
    case 'sentinel-deny':
      return { piece: 'sentinel', tone: 'refuse', key: 'sentinel-deny' };
    case 'review-verdict':
      return { piece: 'review', tone: tone(event.verdict === 'approved'), key: `review-verdict:${event.verdict}` };
    case 'ledger-seal':
      return { piece: 'ledger', tone: tone(event.decision !== 'deny'), key: `ledger-seal:${event.decision}` };
    case 'commit-gate':
      return { piece: 'gates', tone: tone(event.outcome === 'pass'), key: `commit-gate:${event.outcome}` };
    // KJC-TSK-1524: kj review checked TDD (tests with the code), Sonar or the Steward.
    case 'method-check':
      // KJC-TSK-1853: a run that starts is no verdict; it flashes nothing.
      // KJC-TSK-1871: nor a check that could not run: only a pass or a refuse cues.
      return METHOD_PIECES.has(event.piece) && ['pass', 'refuse'].includes(event.outcome)
        ? { piece: event.piece, tone: tone(event.outcome === 'pass'), key: `method-check:${event.piece}:${event.outcome}` }
        : null;
    default:
      return null;
  }
}

// KJC-TSK-1853: a piece whose base light is amber (a run in progress) is not overwritten by a verdict cue.
export function cueMayLight(base) {
  return (base?.amber ?? 0) <= 0;
}

/** 0 at the start and the end of a cue, 1 at its middle. */
export function cueLevel(cue, now) {
  const x = (now - cue.at) / CUE_MS;
  return x <= 0 || x >= 1 ? 0 : Math.sin(Math.PI * x);
}

/**
 * `lifetime` is how long a cue stays active (default CUE_MS); the factory keeps it
 * for the whole ride of its box (KJC-TSK-1399). Folding still uses CUE_MS.
 */
export function createDirector({ lifetime = CUE_MS } = {}) {
  let cues = [];
  return {
    /** Takes one stream event at time `now` (ms). */
    push(event, now) {
      const cue = cueFor(event);
      if (!cue) return;
      const open = cues.find((c) => c.key === cue.key && now - c.at < CUE_MS);
      if (open) open.count += 1;
      else cues.push({ ...cue, at: now, count: 1, event });
    },
    /** The cues still playing at `now`, oldest first. */
    active(now) {
      cues = cues.filter((c) => now - c.at < lifetime);
      return cues;
    },
  };
}
