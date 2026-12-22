// Types for scripts/verify-ledger.mjs, so the tests typecheck against it (D75).
export declare const GENESIS_HASH: string;
export declare function canonicalJson(value: unknown): string;
export declare function rowHash(row: Record<string, unknown>): string;
export interface VerifyExportResult {
  ok: boolean;
  rows: number;
  firstBadSeq: number | null;
  reason: string | null;
  seal: { seq: number | null; hash: string | null } | null;
}
export declare function verifyExport(file: unknown): VerifyExportResult;
