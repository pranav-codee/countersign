import { describe, expect, it } from 'vitest';
import {
  enforceWarningText,
  coveredProjectIds,
  DEFAULT_OWNER_RESPONSE_MINUTES,
  defaultPolicy,
  diffMappings,
  DEFAULT_LOCKDOWN_HOURS,
  isMapped,
  MAX_LOCKDOWN_HOURS,
  normaliseLockdown,
  normalisePolicy,
  normaliseResponseMinutes,
  normaliseRetention,
  DEFAULT_RETENTION_DAYS,
  MAX_RETENTION_DAYS,
  MIN_RETENTION_DAYS,
  responseWindowMs,
  validatePolicy,
  type Policy,
} from '../../src/core/policy';

const mapped = (id: string, category = 'authentication_reset', projectId = '10000') => ({
  requestTypeId: id,
  serviceDeskId: '1',
  projectId,
  category,
});

describe('normalisePolicy', () => {
  it('defaults a fresh install to monitor mode', () => {
    expect(normalisePolicy(undefined).mode).toBe('monitor');
    expect(defaultPolicy().mode).toBe('monitor');
  });

  it('treats a policy with no mode as monitor', () => {
    expect(normalisePolicy({ version: 3, mappings: {} }).mode).toBe('monitor');
  });

  it('treats an unknown mode as monitor; only "enforce" enforces', () => {
    expect(normalisePolicy({ mode: 'ENFORCE' }).mode).toBe('monitor');
    expect(normalisePolicy({ mode: 'enforce' }).mode).toBe('enforce');
  });

  it('drops mappings with a missing id or an unknown category', () => {
    const p = normalisePolicy({
      mappings: { a: mapped('320'), b: mapped('321', 'nonsense'), c: { requestTypeId: '322' } },
    });
    expect(Object.keys(p.mappings)).toEqual(['320']);
  });

  it('falls back to UTC for an invalid time zone', () => {
    expect(normalisePolicy({ fallbackTimeZone: 'Moon/Base' }).fallbackTimeZone).toBe('UTC');
    expect(normalisePolicy({ fallbackTimeZone: 'Asia/Kolkata' }).fallbackTimeZone).toBe(
      'Asia/Kolkata',
    );
  });

  it('accepts numeric ids', () => {
    const p = normalisePolicy({
      confirmation: { requestTypeId: 329, serviceDeskId: 1, projectId: 10000 },
    });
    expect(p.confirmation).toEqual({
      requestTypeId: '329',
      serviceDeskId: '1',
      projectId: '10000',
    });
  });
});

describe('validatePolicy', () => {
  const valid = (): Policy => ({
    ...defaultPolicy(),
    mappings: { '320': mapped('320') as Policy['mappings'][string] },
    confirmation: { requestTypeId: '329', serviceDeskId: '1', projectId: '10000' },
  });

  it('accepts a valid policy', () => {
    expect(validatePolicy(valid())).toEqual([]);
  });

  it('rejects mapping the confirmation type as sensitive', () => {
    const p = valid();
    p.mappings['329'] = mapped('329') as Policy['mappings'][string];
    expect(validatePolicy(p)[0]).toContain('confirmation request type');
  });

  it('requires a confirmation type once anything is mapped', () => {
    expect(validatePolicy({ ...valid(), confirmation: null })[0]).toContain('confirmation');
  });

  it('accepts an empty policy', () => {
    expect(validatePolicy(defaultPolicy())).toEqual([]);
  });
});

describe('diffMappings and helpers', () => {
  it('lists added, removed and recategorised types', () => {
    const before = normalisePolicy({
      mappings: { a: mapped('1'), b: mapped('2'), c: mapped('3') },
    });
    const after = normalisePolicy({
      mappings: { a: mapped('1'), c: mapped('3', 'access_grant'), d: mapped('4') },
    });
    expect(diffMappings(before, after)).toEqual({
      added: ['4'],
      removed: ['2'],
      recategorised: ['3'],
    });
  });

  it('knows mapped types and covered projects', () => {
    const p = normalisePolicy({
      mappings: {
        a: mapped('1', 'other', '200'),
        b: mapped('2', 'other', '100'),
        c: mapped('3', 'other', '100'),
      },
    });
    expect(isMapped(p, '1')).toBe(true);
    expect(isMapped(p, '9')).toBe(false);
    expect(isMapped(p, null)).toBe(false);
    expect(coveredProjectIds(p)).toEqual(['100', '200']);
  });
});

describe('the owner response window (Q12, D26)', () => {
  it('defaults to 30 minutes, also for a policy saved before 1.1', () => {
    expect(defaultPolicy().ownerResponseMinutes).toBe(30);
    expect(normalisePolicy({ mode: 'enforce' }).ownerResponseMinutes).toBe(30);
    expect(responseWindowMs(normalisePolicy({}))).toBe(30 * 60_000);
  });

  it('keeps a valid whole number of minutes from 1 to 1440', () => {
    expect(normalisePolicy({ ownerResponseMinutes: 1 }).ownerResponseMinutes).toBe(1);
    expect(normalisePolicy({ ownerResponseMinutes: '45' }).ownerResponseMinutes).toBe(45);
    expect(normalisePolicy({ ownerResponseMinutes: 1440 }).ownerResponseMinutes).toBe(1440);
  });

  it('falls back to the default for anything else', () => {
    for (const bad of [0, -5, 1441, 2.5, 'abc', null, '']) {
      expect(normaliseResponseMinutes(bad)).toBe(DEFAULT_OWNER_RESPONSE_MINUTES);
    }
  });

  it('validatePolicy refuses an out-of-range window', () => {
    const p = { ...defaultPolicy(), ownerResponseMinutes: 0 };
    expect(validatePolicy(p).join(' ')).toContain('owner response window');
  });
});

describe('enforceWarningText (1.1.1): the Enforce-mode confirmation', () => {
  it('still confirms at 0, because new requests of the type are affected', () => {
    expect(enforceWarningText(0, false)).toBe(
      'No open requests are affected. New requests of this type will need a check before they can be resolved.',
    );
  });

  it('is singular for 1 and plural for 2', () => {
    expect(enforceWarningText(1, false)).toBe(
      '1 open request will need a check before it can be resolved.',
    );
    expect(enforceWarningText(2, false)).toBe(
      '2 open requests will need a check before they can be resolved.',
    );
  });

  it('says "At least" when the count was capped', () => {
    expect(enforceWarningText(1, true)).toBe(
      'At least 1 open request will need a check before it can be resolved.',
    );
    expect(enforceWarningText(200, true)).toBe(
      'At least 200 open requests will need a check before they can be resolved.',
    );
  });
});

describe('the campaign lockdown switch (D64, Q1)', () => {
  it('is off by default, for 4 hours', () => {
    expect(defaultPolicy().lockdown).toEqual({ enabled: false, hours: DEFAULT_LOCKDOWN_HOURS });
    expect(DEFAULT_LOCKDOWN_HOURS).toBe(4);
    expect(normalisePolicy({}).lockdown.enabled).toBe(false);
  });

  it('only an explicit true turns it on', () => {
    expect(normaliseLockdown({ enabled: 'true' }).enabled).toBe(false);
    expect(normaliseLockdown({ enabled: 1 }).enabled).toBe(false);
    expect(normaliseLockdown({ enabled: true, hours: 8 })).toEqual({ enabled: true, hours: 8 });
  });

  it('hours outside 1 to 72, or not whole, fall back to the default', () => {
    expect(normaliseLockdown({ hours: 0 }).hours).toBe(DEFAULT_LOCKDOWN_HOURS);
    expect(normaliseLockdown({ hours: MAX_LOCKDOWN_HOURS + 1 }).hours).toBe(DEFAULT_LOCKDOWN_HOURS);
    expect(normaliseLockdown({ hours: 2.5 }).hours).toBe(DEFAULT_LOCKDOWN_HOURS);
    expect(normaliseLockdown({ hours: '12' }).hours).toBe(12);
  });
});

describe('the retention setting (D73)', () => {
  it('is off by default, 365 days when first turned on', () => {
    expect(defaultPolicy().retention).toEqual({ enabled: false, days: 365 });
    expect(normalisePolicy({}).retention).toEqual({ enabled: false, days: 365 });
    expect(normaliseRetention({ enabled: true }).days).toBe(365);
  });

  it('is on only when explicitly true', () => {
    expect(normaliseRetention({ enabled: 'true', days: 120 }).enabled).toBe(false);
    expect(normaliseRetention({ enabled: 1, days: 120 }).enabled).toBe(false);
    expect(normaliseRetention({ enabled: true, days: 120 })).toEqual({ enabled: true, days: 120 });
  });

  it('accepts 90 and 3650 whole days; 89, 3651 and 120.5 fall back (the save refuses them)', () => {
    expect(normaliseRetention({ days: MIN_RETENTION_DAYS }).days).toBe(90);
    expect(normaliseRetention({ days: MAX_RETENTION_DAYS }).days).toBe(3650);
    expect(normaliseRetention({ days: '400' }).days).toBe(400);
    for (const bad of [89, 3651, 120.5, -1, 'x', null]) {
      expect(normaliseRetention({ days: bad }).days).toBe(DEFAULT_RETENTION_DAYS);
    }
  });
});

describe('the override switch (1b, D86)', () => {
  it('is off by default and for settings saved before it existed; only true turns it on', () => {
    expect(defaultPolicy().overrides).toEqual({ enabled: false });
    for (const overrides of [undefined, null, {}, { enabled: 'true' }, { enabled: 1 }, true]) {
      expect(normalisePolicy({ overrides }).overrides).toEqual({ enabled: false });
    }
    expect(normalisePolicy({ overrides: { enabled: true } }).overrides.enabled).toBe(true);
  });

  it('needs a security project', () => {
    const on = { ...defaultPolicy(), overrides: { enabled: true } };
    expect(validatePolicy(on)).toEqual([expect.stringContaining('security project')]);
    expect(
      validatePolicy({ ...on, securityDestination: { projectId: '1', issueTypeId: '2' } }),
    ).toEqual([]);
  });
});
