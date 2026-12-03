// HU-5302: the telemetry endpoint stores only the fields kj sends, each type- and size-checked.
import { describe, expect, it } from 'vitest';

import { isValidPayload, pickTelemetryFields } from '../../apps/landing/functions/telemetry-fields.js';

const base = { event: 'cli_command', v: '5.44.0', ts: 1764000000000 };

describe('pickTelemetryFields', () => {
  it('drops fields that are not in the table', () => {
    const picked = pickTelemetryFields({ ...base, email: 'x@example.com', extra: 1 });
    expect(picked).toEqual(base);
  });

  it('keeps every known field that is present', () => {
    const payload = {
      ...base,
      os: 'linux',
      node: 'v22.1.0',
      command: 'review',
      mode: 'cli',
      agent: 'claude',
      taskType: 'bugfix',
      duration_s: 12.5,
      success: true,
      cached_pct_coder: 40,
      cached_pct_reviewer: 10,
      cached_pct_total: 25,
    };
    expect(pickTelemetryFields(payload)).toEqual(payload);
  });

  it('keeps a null cached_pct', () => {
    const picked = pickTelemetryFields({ ...base, cached_pct_total: null });
    expect(picked).toEqual({ ...base, cached_pct_total: null });
  });
});

describe('isValidPayload', () => {
  it('accepts the required fields alone', () => {
    expect(isValidPayload(base)).toBe(true);
  });

  it('rejects a missing required field', () => {
    expect(isValidPayload({ event: 'install', v: '5.0.0' })).toBe(false);
  });

  it('rejects an event outside the allowed set', () => {
    expect(isValidPayload({ ...base, event: 'other' })).toBe(false);
  });

  it('rejects a present known field with a bad type', () => {
    expect(isValidPayload({ ...base, success: 'yes' })).toBe(false);
    expect(isValidPayload({ ...base, duration_s: '12' })).toBe(false);
    expect(isValidPayload({ ...base, cached_pct_coder: 'high' })).toBe(false);
  });

  it('rejects a string over its size limit', () => {
    expect(isValidPayload({ ...base, command: 'x'.repeat(65) })).toBe(false);
    expect(isValidPayload({ ...base, os: 'x'.repeat(33) })).toBe(false);
  });

  it('ignores unknown fields when validating', () => {
    expect(isValidPayload({ ...base, extra: { nested: true } })).toBe(true);
  });

  it('rejects non-object bodies', () => {
    expect(isValidPayload(null)).toBe(false);
    expect(isValidPayload('telemetry')).toBe(false);
  });
});
