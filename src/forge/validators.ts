// The gates (D5, D6, D10, D14). The validator reads only app storage (KVS policy and one SQL
// statement, or two when a verified check is about to pass, D81, or an open one to be blocked,
// D86), plus the single request-type lookup when storage has neither a classification nor a check.
// It never writes SQL and never trusts issue fields or properties. On a block, a would-be block, or
// a pass on a sensitive request (audit B, F1; D81), it pushes one async event and returns.
import { randomUUID } from 'crypto';
import {
  afterUnqueued,
  decideGate,
  needsLookup,
  needsOverride,
  needsPassMarks,
  needsPurgedRead,
  recordsFinishedPass,
  recordsPass,
  type StoredCheck,
  type GateDecision,
  type GateKind,
  type LookupResult,
  type StorageRead,
} from '../core/gate';
import { isMapped, type Policy } from '../core/policy';
import { DEFAULT_PROOF_HOURS } from '../core/proofLife';
import { asId, pick } from '../core/util';
import { getRequestInfo } from './jira';
import { getPolicy } from './kvs/store';
import { gateEventsQueue } from './queues';
import { describeError, isSchemaError } from './sql/db';
import { readGateOverride } from './sql/overrides';
import { readGateRow, readPassMarks, readPurgedAt, type GateRow } from './sql/records';
import type { CheckStatus } from '../core/types';

interface ValidatorResult {
  result: boolean;
  errorMessage?: string;
}

async function readPolicy(): Promise<Policy | null> {
  try {
    return await getPolicy();
  } catch (error) {
    console.error(`Gate policy read failed: ${describeError(error)}`);
    return null;
  }
}

async function readStorage(issueId: string): Promise<StorageRead> {
  let row: GateRow;
  try {
    row = await readGateRow(issueId);
  } catch (error) {
    // Still fail closed. A missing table or column means a migration hasn't run (right after an
    // install, or before Run upgrade): the block message says so (fix 2). No extra read here.
    const upgradePending = isSchemaError(error);
    console.error(
      `Gate SQL read failed${upgradePending ? ' (database upgrade pending)' : ''}: ${describeError(error)}`,
    );
    return { ok: false, upgradePending };
  }
  if (row.checkId) {
    // Finding 6: a check row that exists but cannot be read is a storage failure, never
    // "no check" (which could fall through to an unmapped pass).
    if (!row.status || !row.tierValid || !row.tier || !row.tierFloorValid) {
      console.error(`Gate found an unreadable check row check=${row.checkId}`);
      return { ok: false };
    }
    return {
      ok: true,
      classification: row.mapped === null ? null : { mapped: row.mapped },
      check: {
        id: row.checkId,
        status: row.status as CheckStatus,
        tier: row.tier,
        passedTypes: row.passedTypes,
        hasDeniedFactor: row.hasDeniedFactor,
        deniedTypes: row.deniedTypes,
        // F2 and D48: the gate judges by the tier the stored signals imply, and discounts a
        // second factor resting on a fresh directory value.
        signalPoints: row.signalPoints,
        tierFloor: row.tierFloor,
        freshRoots: row.freshRoots,
      },
    };
  }
  return {
    ok: true,
    classification: row.mapped === null ? null : { mapped: row.mapped },
    check: null,
  };
}

/**
 * D73: only for a mapped request with no check, whether retention purged its check. Before v010
 * has run the column is missing, which means "not purged": the gate then blocks as assessing,
 * as it always did. Any other failure is a storage failure (fail closed).
 */
async function withPurgedMark(issueId: string, storage: StorageRead): Promise<StorageRead> {
  if (!storage.ok || !needsPurgedRead(storage) || !storage.classification) return storage;
  try {
    const purgedAtMs = await readPurgedAt(issueId);
    return {
      ...storage,
      classification: { ...storage.classification, purged: purgedAtMs !== null },
    };
  } catch (error) {
    if (isSchemaError(error)) return storage;
    console.error(`Gate purge read failed: ${describeError(error)}`);
    return { ok: false };
  }
}

/**
 * D81, D82: only when a verified check is about to pass the verified gate, when its proof was
 * given and what changed since. Any failure is a storage failure (fail closed). Before v011 has
 * run the columns are missing, and the message points at Run upgrade now.
 */
async function withPassMarks(gate: GateKind, storage: StorageRead): Promise<StorageRead> {
  if (!storage.ok || !storage.check || !needsPassMarks(gate, storage)) return storage;
  try {
    return {
      ...storage,
      check: { ...storage.check, marks: await readPassMarks(storage.check.id) },
    };
  } catch (error) {
    const upgradePending = isSchemaError(error);
    console.error(
      `Gate proof read failed${upgradePending ? ' (database upgrade pending)' : ''}: ${describeError(error)}`,
    );
    return { ok: false, upgradePending };
  }
}

/**
 * D86: only when an open check is about to be blocked and the admin allows overrides, the approved
 * override and what the check says now. Before v012 has run there is no table and so no override:
 * the usual "not verified" block. Any other failure is a storage failure (fail closed).
 */
async function withOverride(
  gate: GateKind,
  policy: Policy,
  storage: StorageRead,
): Promise<StorageRead> {
  if (!policy.overrides.enabled || !storage.ok || !storage.check) return storage;
  if (!needsOverride(gate, storage)) return storage;
  try {
    return {
      ...storage,
      check: { ...storage.check, override: await readGateOverride(storage.check.id) },
    };
  } catch (error) {
    if (isSchemaError(error)) return storage;
    console.error(`Gate override read failed: ${describeError(error)}`);
    return { ok: false };
  }
}

async function lookupMapped(policy: Policy, issueKey: string): Promise<LookupResult> {
  if (Object.keys(policy.mappings).length === 0) return { ok: true, mapped: false };
  try {
    const info = await getRequestInfo(issueKey);
    return { ok: true, mapped: isMapped(policy, info.requestTypeId) };
  } catch (error) {
    console.warn(`Gate lookup failed issue=${issueKey}: ${describeError(error)}`);
    return { ok: false };
  }
}

async function runGate(gate: GateKind, args: unknown): Promise<ValidatorResult> {
  const started = Date.now();
  const issueId = asId(pick(args, 'issue', 'id'));
  const issueKey = asId(pick(args, 'issue', 'key')) ?? 'this request';
  const from = asId(pick(args, 'transition', 'from', 'id')) ?? 'create';
  const to = asId(pick(args, 'transition', 'to', 'id')) ?? '?';

  let decision: GateDecision;
  let checkId: string | null = null;
  let storedCheck: StoredCheck | null = null;
  // The policy is read first, so its mode applies to every path (finding 21). If it cannot be
  // read, the mode is unknown: fail closed as enforce.
  const policy = await readPolicy();
  const mode: Policy['mode'] = policy?.mode ?? 'enforce';
  const actorAccountId = asId(pick(args, 'user', 'accountId'));
  const limits = {
    nowMs: started,
    proofHours: policy?.proofHours ?? DEFAULT_PROOF_HOURS,
    actorAccountId,
  };
  if (!issueId) {
    decision = decideGate({
      gate,
      mode,
      issueKey,
      storage: { ok: false, onCreate: from === 'create' },
      ...limits,
    });
  } else {
    const stored = await withPurgedMark(issueId, await readStorage(issueId));
    if (stored.ok) {
      checkId = stored.check?.id ?? null;
      storedCheck = stored.check;
    }
    const storage: StorageRead = policy
      ? await withOverride(gate, policy, await withPassMarks(gate, stored))
      : { ok: false };
    if (storage.ok) storedCheck = storage.check;
    const lookup =
      policy && needsLookup(storage) ? await lookupMapped(policy, issueKey) : undefined;
    decision = decideGate({ gate, mode, issueKey, storage, lookup, ...limits });
  }
  const decisionMs = Date.now() - started;

  // At most one async event: a block or would-be block; Cancel passing a denied or withdrawn check
  // (audit B, F1), which D43 needs to tell a proper close from a bypass; or any other pass on a
  // sensitive request, so a second use of one check is on record (D81).
  const finishedPass = !!issueId && recordsFinishedPass(gate, decision, storedCheck);
  const passed = !finishedPass && recordsPass(decision);
  if ((decision.wouldHaveBlocked || finishedPass || passed) && issueId) {
    try {
      await gateEventsQueue.push({
        body: {
          eventId: randomUUID(),
          gate,
          decision: passed
            ? 'passed'
            : finishedPass
              ? 'finished_passed'
              : decision.result
                ? 'would_block'
                : 'blocked',
          atMs: started,
          reason: decision.reason,
          path: decision.path,
          issueId,
          issueKey,
          checkId,
          actorAccountId,
          transition: `${from}->${to}`,
          ...(decision.reason === 'override' && storedCheck?.override
            ? { overrideId: storedCheck.override.id }
            : {}),
        },
      });
    } catch (error) {
      // The decision stands and only its ledger entry is lost, except for an override: that one
      // must leave a trace, so it is blocked (D86).
      console.error(`Gate event push failed issue=${issueId}: ${describeError(error)}`);
      decision = afterUnqueued(decision, mode, issueKey);
    }
  }

  console.log(
    `Gate ${gate} issue=${issueId ?? '-'} check=${checkId ?? '-'} mode=${mode} path=${decision.path} ` +
      `decision=${decision.result ? (decision.wouldHaveBlocked ? 'would_block' : 'pass') : 'block'} ` +
      `reason=${decision.reason} decisionMs=${decisionMs} totalMs=${Date.now() - started}`,
  );
  return decision.result
    ? { result: true }
    : { result: false, errorMessage: decision.errorMessage };
}

export function verifiedGate(args: unknown): Promise<ValidatorResult> {
  return runGate('verified', args);
}

export function finishedGate(args: unknown): Promise<ValidatorResult> {
  return runGate('finished', args);
}
