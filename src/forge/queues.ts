// Queue keys and event bodies. Keys must match the consumer modules in manifest.yml.
import { Queue } from '@forge/events';

export interface RequestJob extends Record<string, unknown> {
  issueId: string;
  issueKey: string;
  kind: 'created' | 'updated';
  /** The reporter in the issue-created event: the stored subject. */
  reporterAtCreation: string | null;
  /**
   * Audit finding 1: the request type in the issue-created event. Absent when the event didn't
   * carry it; null when the request had no type.
   */
  typeAtCreation?: string | null;
  /** Audit B, F3: the project id in the event, for the classification written before any read. */
  projectId?: string | null;
  changed: ('reporter' | 'request_type')[];
  /** Who made the change (the event's atlassianId), for the ledger (finding 10). */
  actorAccountId?: string | null;
  /** The changelog id, kept in the ledger data for the trace. */
  changelogId?: string | null;
  /** The new reporter from the changelog, which keys the tamper entry (D29, 1.1.1). */
  reporterTo?: string | null;
}

export interface BackfillJob extends Record<string, unknown> {
  runId: string;
  /** The page this job processes (D30). Jobs queued before 1.1 have none. */
  page?: number;
}

export interface SweepJob extends Record<string, unknown> {
  reason: 'hourly' | 'admin';
}

export interface GateEvent extends Record<string, unknown> {
  eventId: string;
  gate: 'verified' | 'finished';
  /**
   * finished_passed: Cancel passed a denied or withdrawn check (audit B, F1). passed: any other
   * pass on a sensitive request (D81).
   */
  decision: 'blocked' | 'would_block' | 'finished_passed' | 'passed';
  /** The validator's clock when it decided. Absent in events queued before D81. */
  atMs?: number;
  reason: string;
  path: 'storage' | 'lookup';
  issueId: string;
  issueKey: string;
  checkId: string | null;
  actorAccountId: string | null;
  transition: string;
  /** D86: the override that let an unverified request through. */
  overrideId?: string;
}

/** D40: the directory import's writes, and the one-off baseline. The job itself lives in KVS. */
export interface DirectoryJob extends Record<string, unknown> {
  kind: 'import' | 'baseline';
  importId?: string;
}

/** Step 6 (D56): run the impersonation response for one denied check. */
export interface ImpersonationJob extends Record<string, unknown> {
  checkId: string;
}

export const requestsQueue = new Queue<RequestJob>({ key: 'requests' });
export const directoryQueue = new Queue<DirectoryJob>({ key: 'directory' });
export const backfillQueue = new Queue<BackfillJob>({ key: 'backfill' });
export const gateEventsQueue = new Queue<GateEvent>({ key: 'gate-events' });
export const migrationsQueue = new Queue({ key: 'migrations' });
export const sweepQueue = new Queue<SweepJob>({ key: 'sweep' });
export const impersonationQueue = new Queue<ImpersonationJob>({ key: 'impersonation' });

/** Phase 3 (D63): run the campaign radar once, after something it counts happened. */
export interface RadarJob extends Record<string, unknown> {
  reason: 'created' | 'denied' | 'caller_number';
  checkId: string | null;
}

export const radarQueue = new Queue<RadarJob>({ key: 'radar' });
