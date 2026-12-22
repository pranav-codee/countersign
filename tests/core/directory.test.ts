// D38: the CSV import's parsing, matching and planning. Fictional people and 555-01xx numbers.
import { describe, expect, it } from 'vitest';
import {
  CSV_TEMPLATE,
  directoryChanges,
  directoryEventId,
  matchEmail,
  MAX_IMPORT_ROWS,
  parseCsv,
  missingColumnsMessage,
  parseDirectoryCsv,
  planImport,
  setAtAfterImport,
  type DirectoryValues,
  type ExistingEntry,
  type FoundUser,
  type ResolvedRow,
} from '../../src/core/directory';

describe('parseCsv', () => {
  it('reads quotes, doubled quotes, commas inside quotes and CRLF', () => {
    expect(parseCsv('a,"b, c","say ""hi"""\r\nd,e,f')).toEqual([
      { line: 1, fields: ['a', 'b, c', 'say "hi"'] },
      { line: 2, fields: ['d', 'e', 'f'] },
    ]);
  });

  it('skips blank lines but keeps the real line numbers', () => {
    expect(parseCsv('a\n\n  \nb\n').map((r) => r.line)).toEqual([1, 4]);
  });
});

describe('parseDirectoryCsv', () => {
  it('reads the template', () => {
    const r = parseDirectoryCsv(CSV_TEMPLATE);
    expect(r.errors).toEqual([]);
    expect(r.rows).toEqual([
      {
        line: 2,
        person: { kind: 'email', email: 'olivia@example.com' },
        manager: { kind: 'email', email: 'max@example.com' },
        phone: '+12025550143',
        privileged: false,
      },
      {
        line: 3,
        person: { kind: 'email', email: 'max@example.com' },
        manager: null,
        phone: '+12025550178',
        privileged: true,
      },
    ]);
  });

  it('accepts account ids, header aliases, any column order and a byte-order mark', () => {
    const r = parseDirectoryCsv(
      '﻿Privileged, Email ,Phone, Manager\r\nyes,5b10ac8d82e05b22cc7d4ef5,,\r\n',
    );
    expect(r.errors).toEqual([]);
    expect(r.rows[0]).toMatchObject({
      person: { kind: 'account', accountId: '5b10ac8d82e05b22cc7d4ef5' },
      phone: null,
      privileged: true,
    });
  });

  it.each([
    ['', 'empty'],
    ['person,team\nolivia@example.com,x', '"team"'],
    ['manager,phone\nmax@example.com,', 'person column'],
    ['person,person\na@example.com,b@example.com', 'appears twice'],
    ['person,manager,phone,privileged', 'no people'],
  ])('refuses the file %j', (csv, phrase) => {
    const r = parseDirectoryCsv(csv);
    expect(r.rows).toEqual([]);
    expect(r.errors[0]?.message).toContain(phrase);
  });

  it(`refuses more than ${MAX_IMPORT_ROWS} people`, () => {
    const lines = Array.from({ length: MAX_IMPORT_ROWS + 1 }, (_, i) => `p${i}@example.com`);
    const r = parseDirectoryCsv(
      ['person,manager,phone,privileged', ...lines.map((l) => `${l},,,`)].join('\n'),
    );
    expect(r.errors[0]?.message).toContain(`at most ${MAX_IMPORT_ROWS}`);
  });

  it('refuses a file over 64 KB', () => {
    const r = parseDirectoryCsv(
      `person,manager,phone,privileged\n${'a'.repeat(65 * 1024)}@example.com,,,`,
    );
    expect(r.errors[0]?.message).toContain('larger than 64 KB');
  });

  it('reports each bad row by its line, without repeating the value', () => {
    const csv = [
      'person,manager,phone,privileged',
      'olivia@example.com,olivia@example.com,,',
      'not-an-email@,,,',
      'max@example.com,,202 555 0178,',
      'sam@example.com,,,maybe',
      'olivia@example.com,,,',
      'ok@example.com,,,no,extra',
      ',,,',
      'ann@example.com,,+1 202 555 0111,no',
    ].join('\n');
    const r = parseDirectoryCsv(csv);
    expect(r.errors.map((e) => [e.line, e.message.split('.')[0]])).toEqual([
      [2, 'A person cannot be their own manager'],
      [3, "The person isn't an email address or an account id"],
      [4, 'The phone number has no country code'],
      [5, 'Privileged must be yes or no'],
      [7, 'It has 5 values but the header has 4 columns'],
    ]);
    // Line 6 repeats line 2's person, but line 2 was refused, so line 6 is the first valid one.
    expect(r.rows.map((x) => x.line)).toEqual([6, 9]);
    const all = r.errors.map((e) => e.message).join(' ');
    expect(all).not.toContain('555 0178');
    expect(all).not.toContain('olivia@');
  });

  it('refuses the same person twice', () => {
    const r = parseDirectoryCsv(
      'person,manager,phone,privileged\nOlivia@Example.com,,,\nolivia@example.com,,,',
    );
    expect(r.errors).toEqual([{ line: 3, message: 'This person is already on line 2.' }]);
  });

  // D45 (audit finding 13): a missing column would clear that value for everyone in the file.
  it.each([
    ['person,phone,privileged', ['manager']],
    ['person,manager,privileged', ['phone']],
    ['person,manager,phone', ['privileged']],
    ['email', ['manager', 'phone', 'privileged']],
  ])('refuses a header without every column: %j', (header, missing) => {
    const commas = ','.repeat(header.split(',').length - 1);
    const r = parseDirectoryCsv(`${header}\nolivia@example.com${commas}`);
    expect(r.rows).toEqual([]);
    expect(r.errors).toEqual([{ line: 1, message: missingColumnsMessage(missing) }]);
    for (const column of missing) expect(r.errors[0]?.message).toContain(column);
    expect(r.errors[0]?.message).toContain('Leave a value empty to clear it');
  });

  it.each([
    ['yes', true],
    ['Y', true],
    ['TRUE', true],
    ['1', true],
    ['no', false],
    ['', false],
    ['0', false],
  ])('reads privileged %j as %s', (value, expected) => {
    const r = parseDirectoryCsv(`person,manager,phone,privileged\nolivia@example.com,,,${value}`);
    expect(r.rows[0]?.privileged).toBe(expected);
  });
});

describe('matchEmail', () => {
  const user = (over: Partial<FoundUser>): FoundUser => ({
    accountId: 'olivia-id',
    accountType: 'atlassian',
    active: true,
    emailAddress: 'olivia@example.com',
    ...over,
  });

  it('takes the one account whose visible email matches exactly, ignoring case', () => {
    expect(
      matchEmail('olivia@example.com', [
        user({ emailAddress: 'Olivia@Example.com' }),
        user({ accountId: 'other', emailAddress: 'olivia@example.com.au' }),
      ]),
    ).toEqual({ ok: true, accountId: 'olivia-id' });
  });

  it('never trusts a prefix match or a hidden email', () => {
    const r = matchEmail('olivia@example.com', [user({ emailAddress: null })]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toContain('account id');
    expect(
      matchEmail('olivia@example.com', [user({ emailAddress: 'olivia@example.com.au' })]).ok,
    ).toBe(false);
  });

  it('ignores apps and deactivated accounts', () => {
    expect(matchEmail('olivia@example.com', [user({ accountType: 'app' })]).ok).toBe(false);
    expect(matchEmail('olivia@example.com', [user({ active: false })]).ok).toBe(false);
  });

  it('refuses two accounts with the same email', () => {
    const r = matchEmail('olivia@example.com', [user({}), user({ accountId: 'twin' })]);
    expect(r).toEqual({
      ok: false,
      message: 'More than one account has this email. Use the account id.',
    });
  });

  it('says when no account has the email', () => {
    expect(matchEmail('olivia@example.com', [])).toEqual({
      ok: false,
      message: 'No active account has this email.',
    });
  });
});

describe('planImport', () => {
  const hash = (e164: string) => `h(${e164})`;
  const row = (over: Partial<ResolvedRow>): ResolvedRow => ({
    line: 2,
    accountId: 'olivia',
    managerAccountId: 'max',
    phone: '+12025550143',
    privileged: false,
    ...over,
  });
  const existing = new Map<string, ExistingEntry>([
    [
      'olivia',
      {
        accountId: 'olivia',
        managerAccountId: 'max',
        phoneHash: 'h(+12025550143)',
        privileged: false,
      },
    ],
    ['max', { accountId: 'max', managerAccountId: null, phoneHash: null, privileged: false }],
  ]);

  it('adds new people, updates changed ones and leaves the same ones alone', () => {
    const plan = planImport(
      [
        row({}),
        row({ line: 3, accountId: 'max', managerAccountId: null, phone: null, privileged: true }),
        row({ line: 4, accountId: 'sam', managerAccountId: 'max', phone: null }),
      ],
      existing,
      hash,
    );
    expect(plan.errors).toEqual([]);
    expect(plan.actions.map((a) => [a.row.accountId, a.action])).toEqual([
      ['olivia', 'unchanged'],
      ['max', 'update'],
      ['sam', 'add'],
    ]);
    expect(plan.counts).toEqual({
      rows: 3,
      added: 1,
      updated: 1,
      unchanged: 1,
      withPhone: 1,
      withManager: 2,
      privileged: 1,
    });
  });

  it('sees a changed number through its hash', () => {
    const plan = planImport([row({ phone: '+12025550199' })], existing, hash);
    expect(plan.actions[0]?.action).toBe('update');
    expect(plan.actions[0]?.phoneHash).toBe('h(+12025550199)');
  });

  it('refuses two lines that are the same account, and writes nothing', () => {
    const plan = planImport([row({}), row({ line: 5, managerAccountId: null })], existing, hash);
    expect(plan.errors).toEqual([{ line: 5, message: 'This is the same account as line 2.' }]);
    expect(plan.actions).toEqual([]);
  });

  it('refuses a person who turns out to be their own manager', () => {
    const plan = planImport([row({ managerAccountId: 'olivia' })], existing, hash);
    expect(plan.errors[0]?.message).toBe('A person cannot be their own manager.');
  });
});

describe('D40: directoryChanges, person by person', () => {
  const values = (over: Partial<DirectoryValues> = {}): DirectoryValues => ({
    managerAccountId: 'max',
    phoneHash: 'h1',
    phoneMasked: '•••• 43',
    privileged: false,
    ...over,
  });

  it('records each value a new row sets, and nothing for a bare row', () => {
    expect(directoryChanges(null, values({ privileged: true })).map((c) => c.type)).toEqual([
      'directory.manager_changed',
      'directory.privileged_changed',
      'directory.phone_changed',
    ]);
    expect(
      directoryChanges(
        null,
        values({ managerAccountId: null, phoneHash: null, phoneMasked: null }),
      ),
    ).toEqual([]);
    expect(directoryChanges(null, values())).toContainEqual({
      type: 'directory.manager_changed',
      oldManager: null,
      newManager: 'max',
    });
  });

  it('records a manager change and a removal', () => {
    expect(directoryChanges(values(), values({ managerAccountId: 'nina' }))).toEqual([
      { type: 'directory.manager_changed', oldManager: 'max', newManager: 'nina' },
    ]);
    expect(directoryChanges(values(), values({ managerAccountId: null }))).toEqual([
      { type: 'directory.manager_changed', oldManager: 'max', newManager: null },
    ]);
  });

  it('records a privilege flip both ways', () => {
    expect(directoryChanges(values(), values({ privileged: true }))).toEqual([
      { type: 'directory.privileged_changed', old: false, new: true },
    ]);
    expect(directoryChanges(values({ privileged: true }), values())).toEqual([
      { type: 'directory.privileged_changed', old: true, new: false },
    ]);
  });

  it('records a number added, changed and removed, by hash, as masks', () => {
    const none = values({ phoneHash: null, phoneMasked: null });
    expect(directoryChanges(none, values())).toEqual([
      {
        type: 'directory.phone_changed',
        oldMasked: null,
        newMasked: '•••• 43',
        sameLastDigits: false,
      },
    ]);
    expect(directoryChanges(values(), values({ phoneHash: 'h2', phoneMasked: '•••• 78' }))).toEqual(
      [
        {
          type: 'directory.phone_changed',
          oldMasked: '•••• 43',
          newMasked: '•••• 78',
          sameLastDigits: false,
        },
      ],
    );
    expect(directoryChanges(values(), none)).toEqual([
      {
        type: 'directory.phone_changed',
        oldMasked: '•••• 43',
        newMasked: null,
        sameLastDigits: false,
      },
    ]);
  });

  it('flags a new number with the same last digits, which the masks alone would hide', () => {
    expect(directoryChanges(values(), values({ phoneHash: 'h2' }))).toEqual([
      {
        type: 'directory.phone_changed',
        oldMasked: '•••• 43',
        newMasked: '•••• 43',
        sameLastDigits: true,
      },
    ]);
  });

  it('records nothing for an unchanged row', () => {
    expect(directoryChanges(values(), values())).toEqual([]);
  });

  it('never carries a hash or a clear number', () => {
    const all = JSON.stringify([
      ...directoryChanges(null, values()),
      ...directoryChanges(values(), values({ phoneHash: 'h2' })),
    ]);
    expect(all).not.toContain('h1');
    expect(all).not.toContain('h2');
  });

  it('makes deterministic event ids', () => {
    expect(directoryEventId('directory.phone_changed', 'imp-1', 'ref-1')).toBe(
      'directory.phone_changed:imp-1:ref-1',
    );
  });

  it('sets the time of a changed value, except in the initial import (D41, D42)', () => {
    const at = (changed: boolean, initial: boolean, previous: number | null | undefined) =>
      setAtAfterImport({ changed, initial, importAtMs: 500, previous });
    expect(at(true, false, null)).toBe(500);
    expect(at(true, false, 100)).toBe(500);
    expect(at(true, true, null)).toBeNull();
    expect(at(false, false, 100)).toBe(100);
    expect(at(false, false, undefined)).toBeNull();
  });
});
