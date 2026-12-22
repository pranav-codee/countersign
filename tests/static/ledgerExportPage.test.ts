// The Countersign ledger export page (D77, Custom UI): its pure parts with the browser faked.
// Download saves exactly the built file under its name and type; Copy writes the same text, and
// a missing or refused clipboard says "Copy failed: use Download." and logs one fixed line. The
// last test is EX-5 offline: what Download saves and what Copy writes both pass the verifier.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { buildEntry, type LedgerRow } from '../../src/core/ledger';
import { digestInput, sealData, type ExportSpec } from '../../src/core/ledgerExport';
import {
  COPY_FAILED,
  COPY_FAILED_LOG,
  copyText,
  exportBlob,
  pageClipboard,
  REVOKE_AFTER_MS,
  startDownload,
  type DownloadAnchor,
  type DownloadEnv,
} from '../../static/ledger-export/src/browser';
import {
  CAPPED_NOTE,
  CSV_NOTE,
  fileHint,
  LEDGER_CHANGED,
  runExport,
  summaryLine,
  type Call,
  type ExportInput,
  type ExportState,
} from '../../static/ledger-export/src/run';
import { setupPath } from '../../static/ledger-export/src/settings';

const SCRIPT = join(__dirname, '..', '..', 'scripts', 'verify-ledger.mjs');
const DAY = Date.UTC(2026, 11, 16);

function makeChain(n: number): LedgerRow[] {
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
        data: { n: i, text: 'naïve "quoted", ✓' },
        createdAtMs: 1_700_000_000_000 + i,
      }),
    );
  }
  return rows;
}

const chain = makeChain(7);
const spec: ExportSpec = { kind: 'range', request: null, issueIds: [], fromSeq: 1, toSeq: 7 };
const last = chain[chain.length - 1] as LedgerRow;
const seal = buildEntry(
  { seq: last.seq, hash: last.hash },
  {
    eventId: 'export.created:x',
    checkId: null,
    issueId: null,
    eventType: 'export.created',
    actorAccountId: 'ref:3f9a0000-0000-4000-8000-000000000009',
    data: sealData(
      spec,
      chain.length,
      'json',
      createHash('sha256').update(digestInput(chain), 'utf8').digest('hex'),
      { seq: last.seq, hash: last.hash },
    ),
    createdAtMs: 1_800_000_000_000,
  },
);

const input = (over: Partial<ExportInput> = {}): ExportInput => ({
  kind: 'range',
  format: 'json',
  issueKey: '',
  fromSeq: '',
  toSeq: '',
  ...over,
});

/** The three export resolvers, answering from `chain` three rows a page. */
function fakeServer(over: Record<string, unknown> = {}) {
  const calls: { key: string; payload: Record<string, unknown> }[] = [];
  const call = (async (key: string, payload: Record<string, unknown> = {}) => {
    calls.push({ key, payload });
    if (key in over) {
      const value = over[key];
      if (value instanceof Error) throw value;
      return value;
    }
    if (key === 'exportStart')
      return { empty: false, spec, expectedRows: chain.length, capped: false };
    if (key === 'exportPage') {
      const after = Number(payload.afterSeq ?? 0);
      const rows = chain.filter((r) => r.seq > after).slice(0, 3);
      return { rows, done: after + rows.length >= chain.length };
    }
    if (key === 'exportSeal') return { seal, rows: chain.length, digest: 'd' };
    throw new Error(`unexpected ${key}`);
  }) as Call;
  return { call, calls };
}

async function ready(format: 'json' | 'csv') {
  const state = await runExport(
    input({ format }),
    fakeServer().call,
    () => undefined,
    () => DAY,
  );
  if (state.state !== 'ready') throw new Error(`expected ready, got ${state.state}`);
  return state;
}

/** A fake browser that records what a download did. */
function fakeBrowser() {
  const blobs: Blob[] = [];
  const anchors: (DownloadAnchor & { clicks: number; removed: boolean })[] = [];
  const revoked: string[] = [];
  const timers: { run: () => void; ms: number }[] = [];
  const env: DownloadEnv = {
    createObjectURL: (blob) => {
      blobs.push(blob);
      return `blob:fake/${blobs.length}`;
    },
    revokeObjectURL: (url) => revoked.push(url),
    addAnchor: () => {
      const anchor = {
        href: '',
        download: '',
        rel: '',
        clicks: 0,
        removed: false,
        click() {
          anchor.clicks += 1;
        },
        remove() {
          anchor.removed = true;
        },
      };
      anchors.push(anchor);
      return anchor;
    },
    later: (run, ms) => timers.push({ run, ms }),
  };
  return { env, blobs, anchors, revoked, timers };
}

describe('preparing an export', () => {
  it('pages until done, then seals, and builds the file the core builders make', async () => {
    const server = fakeServer();
    const seen: ExportState[] = [];
    const state = await runExport(
      input(),
      server.call,
      (s) => seen.push(s),
      () => DAY,
    );
    expect(server.calls.map((c) => [c.key, c.payload.afterSeq])).toEqual([
      ['exportStart', undefined],
      ['exportPage', 0],
      ['exportPage', 3],
      ['exportPage', 6],
      ['exportSeal', undefined],
    ]);
    expect(seen).toEqual([
      { state: 'running', done: 0, total: 0 },
      { state: 'running', done: 0, total: 7 },
      { state: 'running', done: 3, total: 7 },
      { state: 'running', done: 6, total: 7 },
    ]);
    expect(state).toMatchObject({ state: 'ready', rows: 7, capped: false, seal: { seq: 8 } });
    if (state.state !== 'ready') return;
    expect(state.file.fileName).toBe('countersign-ledger-1-7-20261216.json');
    expect(summaryLine(state)).toBe(
      `7 entries. Sealed as entry #8 (hash ${seal.hash.slice(0, 4)}…${seal.hash.slice(-4)}).`,
    );
  });

  it('shows the empty message, and every failure as an error', async () => {
    const empty = { empty: true, message: 'ITH-9 has no ledger entries.' };
    expect(
      await runExport(input(), fakeServer({ exportStart: empty }).call, () => undefined),
    ).toEqual({ state: 'empty', message: 'ITH-9 has no ledger entries.' });
    const denied = { error: 'Only Jira admins can see the Countersign dashboard.' };
    for (const key of ['exportStart', 'exportPage', 'exportSeal']) {
      expect(await runExport(input(), fakeServer({ [key]: denied }).call, () => undefined)).toEqual(
        {
          state: 'error',
          message: denied.error,
        },
      );
    }
    expect(
      await runExport(
        input(),
        fakeServer({ exportPage: new Error('Network down') }).call,
        () => undefined,
      ),
    ).toEqual({ state: 'error', message: 'Network down' });
  });

  it('refuses a file whose row count differs from the seal (M)', async () => {
    const sealed = { seal, rows: chain.length + 1, digest: 'd' };
    expect(
      await runExport(input(), fakeServer({ exportSeal: sealed }).call, () => undefined),
    ).toEqual({
      state: 'error',
      message: LEDGER_CHANGED,
    });
  });

  it('says how to verify JSON, why CSV is not verified, and when a request was capped', async () => {
    const json = await ready('json');
    const csv = await ready('csv');
    expect(fileHint(json.file)).toBe(
      'Verify it without the app: node verify-ledger.mjs countersign-ledger-1-7-20261216.json',
    );
    expect(fileHint(csv.file)).toBe(CSV_NOTE);
    expect(CAPPED_NOTE).toBe(
      'This request has more than 5,000 entries; the export holds the oldest 5,000.',
    );
  });
});

describe('Download', () => {
  it.each(['json', 'csv'] as const)(
    'saves exactly the %s file under its name and type, then releases the address',
    async (format) => {
      const { file } = await ready(format);
      const browser = fakeBrowser();
      startDownload(file, browser.env);
      const [blob] = browser.blobs;
      expect(browser.blobs).toHaveLength(1);
      expect(blob?.type).toBe(format === 'json' ? 'application/json' : 'text/csv');
      expect(await blob?.text()).toBe(file.text);
      expect(browser.anchors).toEqual([
        expect.objectContaining({
          href: 'blob:fake/1',
          download: `countersign-ledger-1-7-20261216.${format}`,
          rel: 'noopener',
          clicks: 1,
          removed: true,
        }),
      ]);
      expect(browser.revoked).toEqual([]);
      expect(browser.timers.map((t) => t.ms)).toEqual([REVOKE_AFTER_MS]);
      browser.timers[0]?.run();
      expect(browser.revoked).toEqual(['blob:fake/1']);
    },
  );

  it('types the Blob by the file, byte for byte in UTF-8', async () => {
    const blob = exportBlob({ fileName: 'f.json', mimeType: 'application/json', text: '€✓\n' });
    expect(blob.type).toBe('application/json');
    expect(blob.size).toBe(Buffer.byteLength('€✓\n', 'utf8'));
  });
});

describe('Copy', () => {
  const name = 'countersign-ledger-1-7-20261216.csv';
  const text = 'seq,event_id\r\n1,"a"\r\n';

  it('writes the text and says where to paste it', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    const log = vi.fn();
    expect(await copyText(text, name, { writeText }, log)).toEqual({
      ok: true,
      message: `Copied. Paste it into a file named ${name}.`,
    });
    expect(writeText).toHaveBeenCalledWith(text);
    expect(log).not.toHaveBeenCalled();
  });

  it('a missing clipboard says "Copy failed: use Download." and logs only the fixed line', async () => {
    const log = vi.fn();
    expect(await copyText(text, name, undefined, log)).toEqual({ ok: false, message: COPY_FAILED });
    expect(COPY_FAILED).toBe('Copy failed: use Download.');
    expect(log.mock.calls).toEqual([['Export copy failed']]);
    expect(pageClipboard(undefined)).toBeUndefined();
    expect(pageClipboard({})).toBeUndefined();
    expect(pageClipboard({ clipboard: {} })).toBeUndefined();
    const clipboard = { writeText: () => Promise.resolve() };
    expect(pageClipboard({ clipboard })).toBe(clipboard);
  });

  it('a refused or throwing call fails the same way, and the log never holds the text (M)', async () => {
    for (const writeText of [
      () => Promise.reject(new Error(`NotAllowedError: ${text}`)),
      () => {
        throw new Error(text);
      },
    ]) {
      const log = vi.fn();
      expect(await copyText(text, name, { writeText }, log)).toEqual({
        ok: false,
        message: COPY_FAILED,
      });
      expect(log.mock.calls).toEqual([[COPY_FAILED_LOG]]);
    }
  });
});

describe('EX-5 offline: Download and Copy each give a file the verifier accepts', () => {
  const dir = mkdtempSync(join(tmpdir(), 'countersign-ex5-'));
  const verify = (text: string, name: string) => {
    const path = join(dir, name);
    writeFileSync(path, text, 'utf8');
    return spawnSync(process.execPath, [SCRIPT, path], { encoding: 'utf8' });
  };

  it('the downloaded file and the copied text both verify, with the seal', async () => {
    const { file } = await ready('json');
    const browser = fakeBrowser();
    startDownload(file, browser.env);
    const downloaded = await (browser.blobs[0] as Blob).text();
    let copied = '';
    await copyText(file.text, file.fileName, { writeText: async (t) => void (copied = t) }, () => {
      throw new Error('no log on success');
    });
    for (const [text, name] of [
      [downloaded, 'downloaded.json'],
      [copied, 'copied.json'],
    ] as const) {
      const r = verify(text, name);
      expect(r.status).toBe(0);
      expect(r.stdout).toContain('Consistent: 7 entries');
    }
  });
});

describe('the Settings line', () => {
  it('leads to the Configure page of this environment', async () => {
    const path = await setupPath(() => Promise.resolve({ environmentId: '9d1c-env' }));
    expect(path).toMatch(/^\/jira\/settings\/apps\/configure\/[0-9a-f-]+\/9d1c-env$/);
  });

  it('is plain text when the environment is unknown or the context fails', async () => {
    expect(await setupPath(() => Promise.resolve({}))).toBeNull();
    expect(await setupPath(() => Promise.reject(new Error('no bridge')))).toBeNull();
  });
});
