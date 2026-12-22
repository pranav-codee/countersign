// scripts/verify-ledger.mjs (D75), mutation-checked: a valid export passes for both kinds; a
// changed field, a removed row, reordered rows, an edited seal, a wrong genesis or a wrong head
// each fail with the first bad seq. Its canonical JSON is the app's, and the CLI exits 0 or 1.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildEntry, canonicalJson, GENESIS_HASH, type LedgerRow } from '../../src/core/ledger';
import {
  buildJsonExport,
  digestInput,
  sealData,
  type ExportSpec,
} from '../../src/core/ledgerExport';
import {
  canonicalJson as scriptCanonical,
  GENESIS_HASH as scriptGenesis,
  verifyExport,
} from '../../scripts/verify-ledger.mjs';

const SCRIPT = join(__dirname, '..', '..', 'scripts', 'verify-ledger.mjs');

function makeChain(n: number): LedgerRow[] {
  const rows: LedgerRow[] = [];
  for (let i = 0; i < n; i += 1) {
    const prev = rows[rows.length - 1];
    rows.push(
      buildEntry(prev ? { seq: prev.seq, hash: prev.hash } : null, {
        eventId: `e${i + 1}`,
        checkId: i % 2 ? 'c1' : null,
        issueId: i % 3 === 0 ? '1001' : '2002',
        eventType: i % 2 ? 'gate.blocked' : 'check.created',
        actorAccountId: i % 4 ? 'ref:3f9a0000-0000-4000-8000-000000000001' : null,
        data: { n: i, text: 'naïve "quoted", ünïcode ✓', nested: { b: [1, 2], a: null } },
        createdAtMs: 1_700_000_000_000 + i,
      }),
    );
  }
  return rows;
}

type File = {
  rows: Record<string, unknown>[];
  seal: Record<string, unknown> & { data: Record<string, unknown> };
  [k: string]: unknown;
};

/** A sealed export of `rows`, as the app makes it: the seal is the next entry of the chain. */
function exportOf(spec: ExportSpec, chain: LedgerRow[], rows: LedgerRow[], headSeq?: number): File {
  const last = chain[chain.length - 1] as LedgerRow;
  const digest = createHash('sha256').update(digestInput(rows), 'utf8').digest('hex');
  const headRow = chain.find((r) => r.seq === (headSeq ?? last.seq)) ?? last;
  const seal = buildEntry(
    { seq: last.seq, hash: last.hash },
    {
      eventId: 'export.created:x',
      checkId: null,
      issueId: null,
      eventType: 'export.created',
      actorAccountId: 'ref:3f9a0000-0000-4000-8000-000000000009',
      data: sealData(spec, rows.length, 'json', digest, { seq: headRow.seq, hash: headRow.hash }),
      createdAtMs: 1_800_000_000_000,
    },
  );
  return JSON.parse(buildJsonExport(spec, rows, seal, 0)) as File;
}

const chain = makeChain(12);
const rangeSpec: ExportSpec = { kind: 'range', request: null, issueIds: [], fromSeq: 1, toSeq: 12 };
const range = () => exportOf(rangeSpec, chain, chain);
const midSpec: ExportSpec = { kind: 'range', request: null, issueIds: [], fromSeq: 4, toSeq: 9 };
const mid = () => exportOf(midSpec, chain, chain.slice(3, 9), 9);
const requestSpec: ExportSpec = {
  kind: 'request',
  request: 'ITH-42',
  issueIds: ['1001'],
  fromSeq: 1,
  toSeq: 12,
};
const requestRows = chain.filter((r) => r.issueId === '1001');
const request = () => exportOf(requestSpec, chain, requestRows);

/** Re-hashes a row after an edit, so only the chain or the seal can catch it. */
function rehash(row: Record<string, unknown>): void {
  const body = { ...row };
  delete body.hash;
  row.hash = createHash('sha256')
    .update(String(row.prevHash) + canonicalJson(body), 'utf8')
    .digest('hex');
}

describe('valid exports pass', () => {
  it('a whole range, a middle range and a request', () => {
    expect(verifyExport(range())).toMatchObject({ ok: true, rows: 12, seal: { seq: 13 } });
    expect(verifyExport(mid())).toMatchObject({ ok: true, rows: 6 });
    expect(verifyExport(request())).toMatchObject({ ok: true, rows: 4 });
  });

  it("uses the app's canonical JSON and genesis hash", () => {
    for (const row of chain) expect(scriptCanonical(row.data)).toBe(canonicalJson(row.data));
    expect(scriptCanonical({ b: 1, a: [true, null, 'x'] })).toBe(
      canonicalJson({ b: 1, a: [true, null, 'x'] }),
    );
    expect(scriptGenesis).toBe(GENESIS_HASH);
  });
});

describe('every tampering fails (M)', () => {
  it('a changed field fails at that row', () => {
    for (const make of [range, request]) {
      const f = make();
      const row = f.rows[1] as Record<string, unknown>;
      row.data = { ...(row.data as object), n: 999 };
      expect(verifyExport(f)).toMatchObject({ ok: false, firstBadSeq: row.seq });
    }
  });

  it('a changed field with its hash recomputed fails on the chain (range) or the seal (request)', () => {
    const f = range();
    const row = f.rows[4] as Record<string, unknown>;
    row.eventType = 'gate.passed';
    rehash(row);
    expect(verifyExport(f)).toMatchObject({ ok: false, firstBadSeq: 6 });
    const r = request();
    const rr = r.rows[1] as Record<string, unknown>;
    rr.eventType = 'gate.passed';
    rehash(rr);
    expect(verifyExport(r)).toMatchObject({ ok: false, reason: expect.stringContaining('digest') });
  });

  it('a removed row fails: a seq gap in a range, the seal count in a request', () => {
    const f = range();
    f.rows.splice(5, 1);
    expect(verifyExport(f)).toMatchObject({ ok: false, firstBadSeq: 7 });
    const last = range();
    last.rows.pop();
    expect(verifyExport(last)).toMatchObject({
      ok: false,
      firstBadSeq: 11,
      reason: expect.stringContaining('rows missing at the end'),
    });
    const first = mid();
    first.rows.shift();
    expect(verifyExport(first)).toMatchObject({ ok: false, firstBadSeq: 5 });
    const r = request();
    r.rows.splice(1, 1);
    expect(verifyExport(r)).toMatchObject({
      ok: false,
      reason: expect.stringContaining('the seal counts 4 rows, the file has 3'),
    });
  });

  it('a removed row with the seal count edited still fails on the digest, or the seal hash', () => {
    const r = request();
    r.rows.splice(1, 1);
    r.seal.data.rows = 3;
    expect(verifyExport(r)).toMatchObject({ ok: false, reason: 'the seal was changed' });
  });

  it('reordered rows fail, and the reason says so', () => {
    for (const make of [range, request]) {
      const f = make();
      const [a, b] = [f.rows[1], f.rows[2]];
      f.rows[1] = b as Record<string, unknown>;
      f.rows[2] = a as Record<string, unknown>;
      expect(verifyExport(f)).toMatchObject({
        ok: false,
        firstBadSeq: (a as { seq: number }).seq,
        reason: expect.stringContaining('rows out of order'),
      });
    }
  });

  it('an edited seal, or bounds edited outside it, fail', () => {
    const f = range();
    f.seal.data.toSeq = 11;
    expect(verifyExport(f)).toMatchObject({ ok: false, reason: 'the seal was changed' });
    const g = range();
    g.toSeq = 11;
    expect(verifyExport(g).ok).toBe(false);
    const h = request();
    h.issueIds = ['2002'];
    expect(verifyExport(h).ok).toBe(false);
    const none = range();
    delete (none as Record<string, unknown>).seal;
    expect(verifyExport(none)).toMatchObject({ ok: false, reason: 'seal missing' });
  });

  it('a first entry that does not start from the genesis hash fails', () => {
    const f = range();
    const first = f.rows[0] as Record<string, unknown>;
    first.prevHash = 'f'.repeat(64);
    rehash(first);
    expect(verifyExport(f)).toMatchObject({ ok: false, firstBadSeq: 1 });
  });

  it('a row that does not match the head anchor fails', () => {
    const chainB = makeChain(12);
    const f = exportOf(midSpec, chainB, chainB.slice(3, 9), 9);
    f.seal.data.head = { seq: 9, hash: 'a'.repeat(64) };
    rehash(f.seal);
    expect(verifyExport(f)).toMatchObject({ ok: false, firstBadSeq: 9 });
  });

  it('a row from outside the request fails', () => {
    const r = request();
    r.rows.push({ ...(r.rows[0] as Record<string, unknown>), seq: 99, issueId: '2002' });
    expect(verifyExport(r).ok).toBe(false);
  });

  it('anything that is not an export fails', () => {
    expect(verifyExport(null).ok).toBe(false);
    expect(verifyExport({ format: 'other', version: 1 }).ok).toBe(false);
    expect(verifyExport({ ...range(), kind: 'all' }).ok).toBe(false);
  });
});

describe('the command line', () => {
  const dir = mkdtempSync(join(tmpdir(), 'verify-ledger-'));
  const write = (name: string, value: unknown) => {
    const path = join(dir, name);
    writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value));
    return path;
  };
  const run = (...args: string[]) =>
    spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });

  it('exits 0 for a valid export and prints the seal', () => {
    const r = run(write('ok.json', range()));
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('Consistent: 12 entries, range 1-12.');
    // D85 (audit C18): it claims no more than it proves.
    expect(r.stdout).toContain('NOT YET PROVEN AUTHENTIC. Anyone can rebuild a consistent file.');
    expect(r.stdout).toContain('Check a seal');
    expect(r.stdout).toMatch(/entry 13, hash [0-9a-f]{64}/);
    expect(r.stdout).not.toMatch(/\bOK\b|\bverified\b/);
  });

  it('verifies a copy saved with a UTF-8 BOM (one is dropped, two are not)', () => {
    const json = JSON.stringify(range());
    const bom = run(write('bom.json', `\uFEFF${json}`));
    expect(bom.status).toBe(0);
    expect(bom.stdout).toContain('Consistent: 12 entries');
    expect(run(write('bom2.json', `\uFEFF\uFEFF${json}`)).status).toBe(1);
  });

  it('exits 1 with the first bad seq for a changed export, a bad file or no file', () => {
    const f = range();
    (f.rows[2] as Record<string, unknown>).createdAtMs = 1;
    const bad = run(write('bad.json', f));
    expect(bad.status).toBe(1);
    expect(bad.stderr).toContain('FAILED at seq 3');
    expect(run(write('junk.json', 'not json')).status).toBe(1);
    expect(run().status).toBe(1);
  });
});
