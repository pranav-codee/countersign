// The ledger export's pure parts (D74): bounds, the spec the server re-checks, and the files.
import { describe, expect, it } from 'vitest';
import { buildEntry, type LedgerRow } from '../../src/core/ledger';
import {
  buildCsvExport,
  buildExportFile,
  buildJsonExport,
  csvCell,
  CSV_COLUMNS,
  digestInput,
  EXPORT_MAX_ROWS,
  exportFileName,
  exportRequestKey,
  normaliseSpec,
  resolveRange,
  sealData,
  shortHash,
  type ExportSpec,
} from '../../src/core/ledgerExport';

function chain(n: number, data: (i: number) => LedgerRow['data'] = () => ({})): LedgerRow[] {
  const rows: LedgerRow[] = [];
  for (let i = 0; i < n; i += 1) {
    const prev = rows[rows.length - 1];
    rows.push(
      buildEntry(prev ? { seq: prev.seq, hash: prev.hash } : null, {
        eventId: `e${i + 1}`,
        checkId: null,
        issueId: '1001',
        eventType: 'check.created',
        actorAccountId: 'ref:3f9a0000-0000-4000-8000-000000000001',
        data: data(i),
        createdAtMs: 1_700_000_000_000 + i,
      }),
    );
  }
  return rows;
}

describe('resolveRange', () => {
  it('defaults to the newest 5,000 entries', () => {
    expect(resolveRange('', '', 12_000)).toEqual({ ok: true, fromSeq: 7001, toSeq: 12_000 });
    expect(resolveRange(undefined, undefined, 40)).toEqual({ ok: true, fromSeq: 1, toSeq: 40 });
  });

  it('fills the other end from one bound, never past the head', () => {
    expect(resolveRange('10', '', 12_000)).toEqual({ ok: true, fromSeq: 10, toSeq: 5009 });
    expect(resolveRange('', '6000', 12_000)).toEqual({ ok: true, fromSeq: 1001, toSeq: 6000 });
    expect(resolveRange('5', '99', 50)).toEqual({ ok: true, fromSeq: 5, toSeq: 50 });
  });

  it('refuses more than 5,000 rows, reversed bounds, non-numbers and a start past the head', () => {
    expect(resolveRange('1', String(EXPORT_MAX_ROWS + 1), 9000).ok).toBe(false);
    expect(resolveRange('1', String(EXPORT_MAX_ROWS), 9000)).toEqual({
      ok: true,
      fromSeq: 1,
      toSeq: 5000,
    });
    expect(resolveRange('20', '10', 50).ok).toBe(false);
    expect(resolveRange('x', '', 50).ok).toBe(false);
    expect(resolveRange('1.5', '', 50).ok).toBe(false);
    expect(resolveRange('0', '', 50).ok).toBe(false);
    expect(resolveRange('51', '', 50).ok).toBe(false);
  });
});

describe('normaliseSpec: what the browser sends back is re-checked', () => {
  const request: ExportSpec = {
    kind: 'request',
    request: 'ITH-42',
    issueIds: ['1001'],
    fromSeq: 1,
    toSeq: 90,
  };

  it('keeps a spec the server made', () => {
    expect(normaliseSpec(request)).toEqual(request);
    const range = { kind: 'range', request: null, issueIds: [], fromSeq: 3, toSeq: 9 };
    expect(normaliseSpec(range)).toEqual(range);
  });

  it('refuses a range over 5,000, a bad key, extra ids or a moved start', () => {
    expect(normaliseSpec({ kind: 'range', fromSeq: 1, toSeq: 5001 })).toBeNull();
    expect(normaliseSpec({ ...request, request: 'ith-42' })).toBeNull();
    expect(normaliseSpec({ ...request, request: 'NOPE' })).toBeNull();
    expect(normaliseSpec({ ...request, issueIds: ['1001', '1002'] })).toBeNull();
    expect(normaliseSpec({ ...request, issueIds: ["1' OR 1=1"] })).toBeNull();
    expect(normaliseSpec({ ...request, fromSeq: 5 })).toBeNull();
    expect(normaliseSpec({ ...request, kind: 'everything' })).toBeNull();
    expect(normaliseSpec(null)).toBeNull();
  });

  it('reads request keys as the Ledger search does', () => {
    expect(exportRequestKey(' ith-42 ')).toBe('ITH-42');
    expect(exportRequestKey('42')).toBeNull();
  });
});

describe('CSV cells (amendment 3, M)', () => {
  it('puts a single quote before a cell that would start a formula', () => {
    expect(csvCell('=SUM(A1:A9)')).toBe("'=SUM(A1:A9)");
    expect(csvCell('+1')).toBe("'+1");
    expect(csvCell('-2+3')).toBe("'-2+3");
    expect(csvCell('@cmd')).toBe("'@cmd");
    expect(csvCell('\tx')).toBe("'\tx");
    expect(csvCell('\rx')).toBe(`"'\rx"`);
  });

  it('leaves other cells alone and quotes as RFC 4180 does', () => {
    expect(csvCell('gate.blocked')).toBe('gate.blocked');
    expect(csvCell(42)).toBe('42');
    expect(csvCell(null)).toBe('');
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('=1,2')).toBe(`"'=1,2"`);
  });

  it('escapes a formula hidden in an event type, and JSON keeps the value as it is', () => {
    const rows = chain(1);
    const evil: LedgerRow = { ...(rows[0] as LedgerRow), eventId: '=HYPERLINK("x")' };
    const seal = chain(2)[1] as LedgerRow;
    const csv = buildCsvExport([evil], seal);
    expect(csv).toContain(`"'=HYPERLINK(""x"")"`);
    expect(csv.split('\r\n').some((line) => line.split(',').some((c) => /^[=+\-@]/.test(c)))).toBe(
      false,
    );
    const spec: ExportSpec = { kind: 'range', request: null, issueIds: [], fromSeq: 1, toSeq: 1 };
    const json = JSON.parse(buildJsonExport(spec, [evil], seal, 0)) as {
      rows: { eventId: string }[];
    };
    expect(json.rows[0]?.eventId).toBe('=HYPERLINK("x")');
  });
});

describe('the files', () => {
  const rows = chain(3, (i) => ({ n: i, note: 'a,"b"' }));
  const seal = chain(4)[3] as LedgerRow;
  const spec: ExportSpec = { kind: 'range', request: null, issueIds: [], fromSeq: 1, toSeq: 3 };

  it('JSON carries exactly the hashed fields plus the hash, and the seal', () => {
    const file = JSON.parse(buildJsonExport(spec, rows, seal, 123)) as Record<string, unknown>;
    expect(file).toMatchObject({
      format: 'countersign-ledger-export',
      version: 1,
      kind: 'range',
      fromSeq: 1,
      toSeq: 3,
      exportedAtMs: 123,
    });
    const first = (file.rows as Record<string, unknown>[])[0] ?? {};
    expect(Object.keys(first).sort()).toEqual(
      [
        'actorAccountId',
        'checkId',
        'createdAtMs',
        'data',
        'eventId',
        'eventType',
        'hash',
        'issueId',
        'prevHash',
        'seq',
      ].sort(),
    );
    expect((file.seal as { seq: number }).seq).toBe(4);
  });

  it('CSV has the header, a line per row and the seal last, with data as canonical JSON', () => {
    const lines = buildCsvExport(rows, seal).trimEnd().split('\r\n');
    expect(lines[0]).toBe(CSV_COLUMNS.join(','));
    expect(lines).toHaveLength(5);
    expect(lines[1]).toContain('"{""n"":0,""note"":""a,\\""b\\""""}"');
    expect(lines[4]?.startsWith('4,')).toBe(true);
  });

  it('names the file by request or range and the day', () => {
    const day = Date.UTC(2026, 11, 15);
    expect(exportFileName(spec, 'json', day)).toBe('countersign-ledger-1-3-20261215.json');
    expect(exportFileName({ ...spec, kind: 'request', request: 'ITH-42' }, 'csv', day)).toBe(
      'countersign-ledger-ITH-42-20261215.csv',
    );
    expect(buildExportFile(spec, 'csv', rows, seal, day).mimeType).toBe('text/csv');
  });

  it("the seal's data holds bounds, counts and hashes only", () => {
    const data = sealData(spec, 3, 'json', 'abc', { seq: 3, hash: 'h' });
    expect(data).toEqual({
      kind: 'range',
      request: null,
      issueIds: [],
      fromSeq: 1,
      toSeq: 3,
      rows: 3,
      format: 'json',
      digest: 'abc',
      head: { seq: 3, hash: 'h' },
    });
    expect(digestInput(rows)).toBe(rows.map((r) => r.hash).join('\n'));
    expect(shortHash('0123456789abcdef')).toBe('0123…cdef');
  });
});
