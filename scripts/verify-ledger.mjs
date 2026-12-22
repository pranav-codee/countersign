#!/usr/bin/env node
// Checks that a Countersign ledger export (JSON) is consistent, without the app (D75, D85). It does
// not prove that the export is genuine: anyone can rebuild a consistent file. No dependencies: Node's own
// crypto and fs. Usage: node scripts/verify-ledger.mjs <export.json>
//
// It checks every row's hash, that seqs only go up, and for a range that the rows are consecutive
// and linked (each prevHash is the previous row's hash; seq 1 starts from 64 zeros). It checks the
// seal (the export.created entry the app wrote when the export was made): its own hash, its row
// count and digest over the rows' hashes, its bounds, and the head anchor when the export reaches
// it. A changed, removed or reordered row fails, unless the whole file was rebuilt. So the seal's seq
// and hash are printed: look them up in the live ledger (Countersign dashboard, Ledger tab, Check a
// seal) to know the export is the one the app recorded.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const GENESIS_HASH = '0'.repeat(64);
const ROW_KEYS = [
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
];

/** Sorted keys, no whitespace, integers only, strings as JSON.stringify writes them. */
export function canonicalJson(value) {
  if (value === null) return 'null';
  switch (typeof value) {
    case 'string':
      return JSON.stringify(value);
    case 'boolean':
      return value ? 'true' : 'false';
    case 'number':
      if (!Number.isFinite(value)) throw new Error('canonicalJson: non-finite number');
      if (!Number.isInteger(value)) throw new Error('canonicalJson: non-integer number');
      return String(value);
    case 'object': {
      if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v)).join(',')}]`;
      const keys = Object.keys(value).sort();
      return `{${keys
        .map((k) => {
          if (value[k] === undefined) throw new Error(`canonicalJson: undefined at "${k}"`);
          return `${JSON.stringify(k)}:${canonicalJson(value[k])}`;
        })
        .join(',')}}`;
    }
    default:
      throw new Error(`canonicalJson: unsupported type ${typeof value}`);
  }
}

const sha256 = (text) => createHash('sha256').update(text, 'utf8').digest('hex');

/** hash = SHA-256(prevHash + canonical JSON of every field but hash). */
export function rowHash(row) {
  const body = {
    seq: row.seq,
    eventId: row.eventId,
    checkId: row.checkId,
    issueId: row.issueId,
    eventType: row.eventType,
    actorAccountId: row.actorAccountId,
    data: row.data,
    createdAtMs: row.createdAtMs,
    prevHash: row.prevHash,
  };
  return sha256(row.prevHash + canonicalJson(body));
}

function shapeProblem(row) {
  if (typeof row !== 'object' || row === null || Array.isArray(row)) return 'not an object';
  const keys = Object.keys(row).sort();
  if (keys.join(',') !== ROW_KEYS.join(',')) return `unexpected fields (${keys.join(', ')})`;
  if (!Number.isSafeInteger(row.seq) || row.seq < 1) return 'seq is not a positive integer';
  if (typeof row.hash !== 'string' || typeof row.prevHash !== 'string') return 'hash missing';
  return null;
}

/**
 * Verifies a parsed export. Returns { ok, rows, firstBadSeq, reason, seal } where seal is the
 * export.created entry's { seq, hash } when it could be read.
 */
export function verifyExport(file) {
  const fail = (reason, seq = null, seal = null) => ({
    ok: false,
    rows: Array.isArray(file?.rows) ? file.rows.length : 0,
    firstBadSeq: seq,
    reason,
    seal,
  });
  if (typeof file !== 'object' || file === null) return fail('not a JSON object');
  if (file.format !== 'countersign-ledger-export' || file.version !== 1) {
    return fail('not a Countersign ledger export (format or version)');
  }
  if (file.kind !== 'range' && file.kind !== 'request') return fail('unknown export kind');
  if (!Array.isArray(file.rows)) return fail('rows missing');
  if (!Number.isSafeInteger(file.fromSeq) || !Number.isSafeInteger(file.toSeq)) {
    return fail('fromSeq or toSeq missing');
  }
  const rows = file.rows;
  const seal = file.seal;
  const sealRef =
    seal && typeof seal === 'object' ? { seq: seal.seq ?? null, hash: seal.hash ?? null } : null;

  // 1. Every row on its own: shape, hash, ascending seq, inside the bounds.
  let previous = null;
  for (const row of rows) {
    const problem = shapeProblem(row);
    if (problem) return fail(`row ${problem}`, row?.seq ?? null, sealRef);
    if (rowHash(row) !== row.hash) {
      return fail('hash does not match the row (the row was changed)', row.seq, sealRef);
    }
    if (previous && row.seq <= previous.seq) {
      return fail(`seq ${row.seq} after ${previous.seq} (rows out of order)`, row.seq, sealRef);
    }
    if (row.seq < file.fromSeq || row.seq > file.toSeq) {
      return fail(
        `seq outside the export's bounds ${file.fromSeq}-${file.toSeq}`,
        row.seq,
        sealRef,
      );
    }
    if (file.kind === 'request' && !(file.issueIds ?? []).includes(row.issueId)) {
      return fail("row is not one of the request's entries", row.seq, sealRef);
    }
    previous = row;
  }

  // 2. A range is the chain itself: consecutive, linked, from genesis at seq 1.
  if (file.kind === 'range') {
    let expectedSeq = file.fromSeq;
    let prev = null;
    for (const row of rows) {
      if (row.seq !== expectedSeq) {
        return fail(
          `expected seq ${expectedSeq}, found ${row.seq} (a row is missing)`,
          row.seq,
          sealRef,
        );
      }
      if (row.seq === 1 && row.prevHash !== GENESIS_HASH) {
        return fail('the first entry does not start from the genesis hash', row.seq, sealRef);
      }
      if (prev && row.prevHash !== prev.hash) {
        return fail("prevHash does not match the previous row's hash", row.seq, sealRef);
      }
      prev = row;
      expectedSeq += 1;
    }
    if (rows.length > 0 && expectedSeq - 1 !== file.toSeq) {
      return fail(
        `the range ends at ${expectedSeq - 1}, not ${file.toSeq} (rows missing at the end)`,
        expectedSeq - 1,
        sealRef,
      );
    }
  }

  // 3. The seal: the app's own entry for this export.
  if (!seal || typeof seal !== 'object') return fail('seal missing');
  const sealProblem = shapeProblem(seal);
  if (sealProblem) return fail(`seal ${sealProblem}`, seal.seq ?? null, sealRef);
  if (rowHash(seal) !== seal.hash) return fail('the seal was changed', seal.seq, sealRef);
  if (seal.eventType !== 'export.created')
    return fail('the seal is not an export.created entry', seal.seq, sealRef);
  const d = seal.data ?? {};
  if (d.kind !== file.kind || d.fromSeq !== file.fromSeq || d.toSeq !== file.toSeq) {
    return fail("the seal's bounds do not match the export's", seal.seq, sealRef);
  }
  if (
    (d.request ?? null) !== (file.request ?? null) ||
    canonicalJson(d.issueIds ?? []) !== canonicalJson(file.issueIds ?? [])
  ) {
    return fail("the seal's request does not match the export's", seal.seq, sealRef);
  }
  if (d.rows !== rows.length) {
    return fail(
      `the seal counts ${d.rows} rows, the file has ${rows.length} (rows removed or added)`,
      seal.seq,
      sealRef,
    );
  }
  const digest = sha256(rows.map((r) => r.hash).join('\n'));
  if (d.digest !== digest) {
    return fail(
      "the rows do not match the seal's digest (a row was removed, added or replaced)",
      seal.seq,
      sealRef,
    );
  }
  if (previous && seal.seq <= previous.seq) {
    return fail('the seal comes before the rows it seals', seal.seq, sealRef);
  }

  // 4. The head anchor, when the export reaches it.
  const head = d.head;
  if (head && typeof head === 'object' && head.seq >= file.fromSeq && head.seq <= file.toSeq) {
    const at = rows.find((r) => r.seq === head.seq);
    if (file.kind === 'range' && !at)
      return fail('the row at the head anchor is missing', head.seq, sealRef);
    if (at && at.hash !== head.hash)
      return fail('the row at the head anchor does not match it', head.seq, sealRef);
  }
  return { ok: true, rows: rows.length, firstBadSeq: null, reason: null, seal: sealRef };
}

function main(argv) {
  const path = argv[2];
  if (!path) {
    console.error('Usage: node scripts/verify-ledger.mjs <export.json>');
    return 1;
  }
  let file;
  try {
    // A file pasted from the dashboard's copy box may be saved with a UTF-8 BOM; drop one.
    const text = readFileSync(path, 'utf8');
    file = JSON.parse(text.startsWith('\uFEFF') ? text.slice(1) : text);
  } catch (error) {
    console.error(
      `Cannot read ${path} as JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
    return 1;
  }
  const result = verifyExport(file);
  if (!result.ok) {
    console.error(`FAILED at seq ${result.firstBadSeq ?? '-'}: ${result.reason}`);
    return 1;
  }
  console.log(`Consistent: ${result.rows} entries, ${file.kind} ${file.fromSeq}-${file.toSeq}.`);
  console.log('NOT YET PROVEN AUTHENTIC. Anyone can rebuild a consistent file.');
  console.log('In Jira, open Apps > Countersign > Ledger > Check a seal, and enter:');
  console.log(`  entry ${result.seal.seq}, hash ${result.seal.hash}`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv);
}
