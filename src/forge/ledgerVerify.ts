// Verify chain (D16, D28), moved from the admin page to the dashboard's Ledger tab in Phase 3
// (amendment 6). The caller checks that the viewer is a Jira admin.
import { checkAnchor, verifyChain, type ChainHead } from '../core/ledger';
import type { VerifyResponse } from './contracts';
import { getLedgerHead, getVerifyProgress, putVerifyProgress } from './kvs/store';
import { ledgerHashAt, readLedgerPage } from './sql/ledger';

const VERIFY_PAGE = 500;
const VERIFY_BUDGET_MS = 20_000;

/**
 * Verifies the chain page by page (D16, D28). When the time budget runs out, the position is
 * stored, and the next run continues from it instead of starting again (finding 14). A complete
 * run also checks that the chain reaches the head anchor, which detects rows deleted from the
 * end.
 */
export async function verifyLedgerChain(): Promise<VerifyResponse> {
  const started = Date.now();
  // Read the anchor first: rows appended while this run reads the chain come after it.
  const anchor = await getLedgerHead();
  const progress = await getVerifyProgress();
  let start: ChainHead | null = progress?.last ?? null;
  let checked = progress?.checked ?? 0;
  const resumed = progress !== null;
  for (;;) {
    const rows = await readLedgerPage(start?.seq ?? 0, VERIFY_PAGE);
    if (rows.length === 0) break;
    const result = verifyChain(rows, start);
    checked += result.checked;
    if (!result.ok) {
      await putVerifyProgress(null);
      console.warn(`Ledger verification failed at seq=${result.firstBadSeq ?? '-'}`);
      return {
        ok: false,
        checked,
        firstBadSeq: result.firstBadSeq ?? null,
        reason: result.reason ?? null,
        capped: false,
        resumed,
      };
    }
    start = result.last;
    if (rows.length < VERIFY_PAGE) break;
    if (Date.now() - started > VERIFY_BUDGET_MS && start) {
      await putVerifyProgress({
        last: start,
        checked,
        startedAtMs: progress?.startedAtMs ?? started,
      });
      return { ok: true, checked, firstBadSeq: null, reason: null, capped: true, resumed };
    }
  }
  await putVerifyProgress(null);
  const hashAt = anchor && start && anchor.seq <= start.seq ? await ledgerHashAt(anchor.seq) : null;
  const anchored = checkAnchor(anchor, start, hashAt);
  if (!anchored.ok) {
    console.warn(`Ledger head anchor check failed: ${anchored.reason ?? '-'}`);
    return {
      ok: false,
      checked,
      firstBadSeq: anchor?.seq ?? null,
      reason: anchored.reason ?? null,
      capped: false,
      resumed,
    };
  }
  const first = checked > 0 ? (await readLedgerPage(0, 1))[0] : undefined;
  console.log(`Ledger verified rows=${checked} resumed=${resumed} ms=${Date.now() - started}`);
  return {
    ok: true,
    checked,
    firstBadSeq: null,
    reason: null,
    capped: false,
    resumed,
    sinceMs: first?.createdAtMs ?? null,
    startsHere: first?.eventType === 'ledger.started',
  };
}
