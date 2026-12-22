// Payload and response shapes shared by the resolvers and the UI. Type-only apart from
// isFailure, and it imports nothing from the backend, so the UI bundle stays small.
import type { ApprovalPortalView, ApprovalQuestion, ApprovalSectionKind } from '../core/approval';
import type { CallbackSectionKind } from '../core/callback';
import type { ResponseView } from '../core/impersonation';
import type { ImportPhase } from '../core/directoryText';
import type { OverrideHistoryItem } from '../core/override';
import type { PortalActions, PortalView } from '../core/portal';
import type {
  ApprovalType,
  Category,
  CheckStatus,
  DeniedBy,
  FactorStatus,
  Mode,
  Tier,
} from '../core/types';
import type { ShortlistView } from '../core/vouch';
import type { MappedType, Policy } from '../core/policy';
import type { MetricSource, Overview } from '../core/metrics';
import type { CampaignView, RadarRule } from '../core/radar';
import type { PrivacyCounts, PrivacyState } from '../core/privacy';
import type { ExportFormat, ExportKind, ExportSpec } from '../core/ledgerExport';
import type { LedgerRow } from '../core/ledger';
import type { ProofBlock } from '../core/proofLife';
import type { SweepPartView } from '../core/sweepParts';

export type Failure = { error: string };

export function isFailure(value: unknown): value is Failure {
  return typeof value === 'object' && value !== null && 'error' in value;
}

export type Tone = 'success' | 'information' | 'warning' | 'error';
export type ActionResponse =
  | {
      ok: boolean;
      message: string;
      tone: Tone;
      /** Shown as "Verified account: <User>" so the agent resets only that account (finding 1). */
      verifiedAccountId?: string;
      /** Set by a successful owner-check start, so the panel can hide the message later (1.1.3). */
      factorId?: string;
      /**
       * Step 5: the number on file, only in the answer to this agent's own reveal. The panel
       * keeps it in component state; it is never stored, logged or put in the ledger.
       */
      number?: string;
    }
  | Failure;

// ---------- agent panel ----------

export interface SignalView {
  key: string;
  points: number;
  available: boolean;
  reason: string;
}

export interface FactorView {
  id: string;
  type: string;
  status: FactorStatus;
  confirmationIssueKey: string | null;
  attemptsLeft: number;
  codesIssued: number;
  codeExpiresAtMs: number | null;
  sentByAccountId: string | null;
  /** When an active factor expires (owner response window, D26). */
  expiresAtMs: number | null;
  createdAtMs: number;
  /** When it passed, was denied, expired or was voided. */
  finishedAtMs: number | null;
  /** The person an approval was sent to (step 4); null for owner checks. */
  approverAccountId: string | null;
}

export interface LedgerView {
  seq: number;
  eventType: string;
  /** The person who acted, resolved from the ledger's opaque ref (D39); null for Countersign. */
  actorAccountId: string | null;
  /** The ref no longer names anyone: the person's data was erased. */
  actorErased: boolean;
  createdAtMs: number;
  summary: string;
  hashShort: string;
}

export interface CheckView {
  id: string;
  status: CheckStatus;
  score: number;
  tier: Tier;
  tierFloor: Tier | null;
  category: Category;
  ownerChecksSent: number;
  maxOwnerChecks: number;
  /** A demo request (D68). */
  demo: boolean;
  /** D23-demo and audit C12: the separation rules are relaxed, and the panel says so. */
  separationRelaxed: boolean;
}

/** The agent panel's Manager approval section (step 4). */
export interface ApprovalPanelView {
  section: ApprovalSectionKind;
  /** The approval the section is about, when there is one. */
  factorId: string | null;
  /** For 'retry': why the last one ended. */
  ended: 'expired' | 'cancelled' | null;
  used: number;
  max: number;
  /** The subject's manager in the directory now (D35); null without one. */
  managerAccountId: string | null;
  canSend: { allowed: boolean; reason: string | null };
  canCancel: boolean;
}

/** Phase 3 (D60): the Teammate vouch section. The shortlist loads separately (getVouchShortlist). */
export interface VouchPanelView {
  section: ApprovalSectionKind;
  factorId: string | null;
  ended: 'expired' | 'cancelled' | null;
  used: number;
  max: number;
  /** The teammate the section's vouch was sent to, when there is one. */
  approverAccountId: string | null;
  /** Whether sending is open now (the check open, a slot left, nothing waiting or passed). */
  canSend: { allowed: boolean; reason: string | null };
  canCancel: boolean;
}

export type VouchShortlistResponse = ShortlistView | Failure;

export interface SendVouchPayload {
  accountId: string;
}

/** Step 5: the Callback section. The number itself is only ever in a reveal's answer. */
export interface CallbackPanelView {
  section: CallbackSectionKind;
  used: number;
  max: number;
  /** "•••• 43" from the directory; null without a number. */
  masked: string | null;
  /** Whether Reveal (and so Record) is open to this viewer, with the server's reason if not. */
  canReveal: { allowed: boolean; reason: string | null };
}

export interface ProofLifeView {
  validUntilMs: number | null;
  block: ProofBlock | 'unknown' | null;
  hours: number;
}

export interface ProofView {
  met: boolean;
  required: string;
  missing: string[];
  sentence: string;
  /** Denied, locked or withdrawn: no further factor can verify this check. */
  final: boolean;
}

export type PanelState =
  | { kind: 'not_set_up' }
  /** Fix 2: a migration this build needs hasn't run, so the check can't be read yet. */
  | { kind: 'upgrade_pending' }
  /** flagged: audit B, F7: "Flagged for review: ..." when the request's words ask for a sensitive change. */
  | { kind: 'not_sensitive'; flagged?: string | null }
  | { kind: 'assessing'; canAssessNow: boolean }
  /** D73: the retention policy purged this request's finished check; the ledger keeps its history. */
  | { kind: 'purged'; purgedAtMs: number }
  | {
      kind: 'confirmation_request';
      forIssueKey: string | null;
      /** Owner check or manager approval: who the request asks. */
      factorType: string;
    }
  | {
      kind: 'check';
      check: CheckView;
      signals: SignalView[];
      factors: FactorView[];
      proof: ProofView;
      /**
       * D81, D82: how long a verified proof lasts and what blocks it now. "unknown" when the
       * marks couldn't be read: the gate blocks then too. Null when nothing has passed or changed.
       */
      proofLife: ProofLifeView | null;
      /** The account being verified (finding 1). Null only for a check with no subject. */
      subjectAccountId: string | null;
      /** D78: whether the requester has a directory row now; null when that isn't known. */
      subjectInDirectory: boolean | null;
      subjectSource: string | null;
      viewerIsSubject: boolean;
      start: { allowed: boolean; reason: string | null };
      code: { allowed: boolean; reason: string | null; attemptsLeft: number };
      canCancelOwnerCheck: boolean;
      canWithdraw: boolean;
      responseMinutes: number;
      /** D33: set when an agent marked "Caller can't sign in". Changes the order only. */
      cantSignIn: { atMs: number; byAccountId: string | null } | null;
      approval: ApprovalPanelView;
      vouch: VouchPanelView;
      callback: CallbackPanelView;
      /** Which kind of factor denied the check, for the banner's wording. */
      deniedBy: DeniedBy | null;
      /** The request's Jira status. Done (Resolved, Canceled, Closed) makes the panel read-only. */
      request: { statusName: string | null; done: boolean };
      /** D43: the sweep found the request Done while this check hadn't passed. */
      bypassed: { atMs: number; statusName: string | null } | null;
      /** Step 6: the impersonation response under the red banner; null unless denied. */
      response: (ResponseView & { lockedBeforeReport: boolean }) | null;
      /** Step 6: Report impersonation, with the server's reason when it isn't open to anyone. */
      report: { allowed: boolean; reason: string | null };
      /** Step 6: "Number the caller gave": open checks only; how many are recorded so far. */
      callerNumber: { allowed: boolean; recorded: number | null };
      /** D86: the Override section; null when it couldn't be read. */
      override: OverridePanelView | null;
    };

/** D86: the Override section. Who may decide is in OverrideReviewResponse, loaded on its own. */
export interface OverridePanelView {
  /** False when overrides are off and none was ever asked for, or before the upgrade has run. */
  show: boolean;
  /** The one that waits or is approved. */
  current: {
    id: string;
    state: 'asking' | 'asked' | 'approving' | 'approved';
    askedByAccountId: string | null;
    askedAtMs: number;
    decidedByAccountId: string | null;
    /** When the ask, or once approved the approval, runs out. */
    endsAtMs: number | null;
    /** 2b: one person asked and approved, on a demo check. */
    samePerson: boolean;
    viewerIsAsker: boolean;
  } | null;
  /** The last one used: the request moved on and nobody was verified. */
  used: { atMs: number; samePerson: boolean } | null;
  ask: { allowed: boolean; reason: string | null };
  /** How the last one ended, when none is live. */
  ended: string | null;
  count: number;
  max: number;
  /** 2b: a demo check in an invented person's name. */
  onePerson: boolean;
}

/** What a Jira admin reads before deciding; nobody else gets more than "not_admin". */
export type OverrideReviewResponse =
  | { kind: 'none' }
  | { kind: 'not_admin' }
  | {
      kind: 'review';
      overrideId: string;
      canApprove: { allowed: boolean; reason: string | null };
      canRefuse: boolean;
      /** Null when it couldn't be read. */
      reason: string | null;
      ownerCheckAtMs: number | null;
      /** When the account owner's notice went out; null while it hasn't. */
      ownerToldAtMs: number | null;
      managerMissing: boolean;
      /** The person's last 30 days; null when it couldn't be read. */
      history: OverrideHistoryItem[] | null;
      onePerson: boolean;
    }
  | Failure;

export interface AskOverridePayload {
  reason: string;
}

export interface OverrideDecisionPayload {
  overrideId: string;
  /** Both ticks are checked on the server; the button state is never trusted. */
  needConfirmed?: boolean;
  knowsUnverified?: boolean;
}

export interface PanelData {
  mode: Mode;
  codeKeyPresent: boolean;
  state: PanelState;
  ledger: LedgerView[];
  /** Phase 3: the request's key, for the "Ask Countersign" prompt. */
  issueKey: string;
  /** The development environment: shows the P11 Diagnostics button. */
  isDevelopment: boolean;
  /** D64: the campaign lockdown, while one runs. */
  lockdown: LockdownView | null;
}

/** P11 (development only): the Teamwork Graph as this agent sees it. Counts, ms and codes. */
export type GraphDiagnosticsResponse =
  | {
      teams: number | null;
      members: number | null;
      teamsMs: number;
      membersMs: number;
      code: string | null;
      status: number | null;
    }
  | Failure;
export type PanelResponse = PanelData | Failure;

export interface SubmitCodePayload {
  code: string;
}
export interface WithdrawPayload {
  reason: string;
}
export interface CancelOwnerCheckPayload {
  reason: string;
}
export interface CancelApprovalPayload {
  reason: string;
}
export interface ReportImpersonationPayload {
  reason: string;
}
export interface CallerNumberPayload {
  number: string;
}

// ---------- portal panel ----------

export type OwnerViewResponse =
  | {
      kind: 'owner';
      view: PortalView | 'none';
      /** "reset your password or MFA": only for the subject. */
      action: string | null;
      requestKey: string | null;
      codeExpiresAtMs: number | null;
      codesLeft: number;
      actions: PortalActions;
      /** D90: an override was asked for or used on this check. Only for the subject. */
      override: 'asked' | 'used' | null;
    }
  | ApprovalViewData
  | Failure;

/** The approver's side of a manager approval (step 4, D34). */
export interface ApprovalViewData {
  kind: 'approval';
  /** Manager approval or teammate vouch: only the waiting line's wording differs. */
  type: ApprovalType;
  view: ApprovalPortalView;
  /** Only for the approver. */
  requestKey: string | null;
  /** D34's question, only for the approver while it waits. */
  question: ApprovalQuestion | null;
  expiresAtMs: number | null;
}

/** D34's two attestations. The server checks both; the button state is never trusted. */
export interface ApprovePayload {
  spokeDirectly?: boolean;
  subjectAsked?: boolean;
}

export type CodeResponse = { code: string; expiresAtMs: number } | Failure;

// ---------- admin page ----------

export interface AdminRequestType {
  id: string;
  name: string;
  hidden: boolean;
}

export interface AdminDesk {
  id: string;
  projectId: string;
  projectKey: string;
  projectName: string;
  requestTypes: AdminRequestType[];
  /** False when Jira didn't answer for this desk's request types just now (audit C33). */
  readable: boolean;
}

/**
 * Audit C33: a request type mapped as sensitive that Jira doesn't show this admin. "gone": deleted,
 * or its project isn't visible to them. "unreadable": its desk couldn't be read just now.
 */
export interface MissingType extends MappedType {
  reason: 'gone' | 'unreadable';
}

/** Step 6: a project the security request can go to, with its issue types. */
export interface AdminProject {
  id: string;
  key: string;
  name: string;
  issueTypes: { id: string; name: string }[];
}

export interface SetupData {
  desks: AdminDesk[];
  /** Audit C33: mapped types Jira doesn't show; kept until the admin removes them. */
  missingTypes: MissingType[];
  /** Step 6: the Security destination picker's choices (listed as the admin). */
  securityProjects: AdminProject[];
  policy: Policy;
  db: { upToDate: boolean; pending: string[]; error: string | null };
  codeKeyPresent: boolean;
  backfill: {
    done: boolean;
    pages: number;
    classified: number;
    scored: number;
    lastError: string | null;
  } | null;
  timeZones: string[];
  /** The development environment: shows the probe buttons (P7). */
  isDevelopment: boolean;
  /** D43: requests completed without passing Countersign, newest first; null if unreadable. */
  bypasses: BypassView[] | null;
  /** D78: no directory row at all; null when the directory couldn't be read. */
  directoryEmpty: boolean | null;
  /** D83: when each part of the hourly sweep last ran; null if unreadable. */
  sweep: SweepPartView[] | null;
  /** D83: when the verified gate last asked about each mapped type; null means never seen. */
  gateSeen: Record<string, number | null> | null;
}

export interface BypassView {
  issueKey: string | null;
  checkStatus: string | null;
  statusName: string | null;
  atMs: number;
}
export type SetupResponse = SetupData | Failure;

/** The admin page's Status section on its own, for its Refresh. */
export type StatusData = Pick<
  SetupData,
  'db' | 'codeKeyPresent' | 'backfill' | 'bypasses' | 'directoryEmpty' | 'sweep' | 'gateSeen'
>;
export type StatusResponse = StatusData | Failure;

// ---------- directory (D38) ----------

export interface DirectoryRowView {
  accountId: string;
  managerAccountId: string | null;
  /** "•••• 43", or null when no number is on file. */
  phoneMasked: string | null;
  privileged: boolean;
  source: string;
  updatedAtMs: number;
}

/** The directory import on a queue, and the baseline before it (D40). */
export interface ImportStatusView {
  baselineDone: boolean;
  phase: ImportPhase;
  written: number;
  total: number;
  /** "Import running: 40 of 200 people written.", or null with no import yet. */
  text: string | null;
}
export type ImportStatusResponse = ImportStatusView | Failure;

export type DirectoryResponse =
  | {
      ready: true;
      entries: DirectoryRowView[];
      capped: boolean;
      template: string;
      importStatus: ImportStatusView;
    }
  /** The table doesn't exist yet: the database upgrade hasn't run. */
  | { ready: false; message: string; template: string }
  | Failure;

export interface ImportPayload {
  csv: string;
}

export interface ImportErrorView {
  line: number;
  message: string;
}

export type ImportResponse =
  | {
      ok: true;
      counts: {
        rows: number;
        added: number;
        updated: number;
        unchanged: number;
        withPhone: number;
        withManager: number;
        privileged: number;
      };
      /** D40: the rows are written by the directory queue; the page shows the progress. */
      running: true;
      importId: string;
    }
  | { ok: false; errors: ImportErrorView[] }
  | Failure;

export interface RemovePersonPayload {
  accountId: string;
}

export interface PolicyPayload {
  policy: Policy;
}

export type PreviewResponse =
  | {
      added: number;
      removed: number;
      openRequests: number;
      capped: boolean;
      enforce: boolean;
      /** Enforce is being turned on now: openRequests then covers every mapped type (D83). */
      switching: boolean;
      /** Switching only: mapped types whose gate was never seen. */
      unseenTypeIds: string[];
    }
  | Failure;

export type SaveResponse = { ok: true; message: string; policy: Policy } | Failure;

export type VerifyResponse =
  | {
      ok: boolean;
      /** Rows checked in total, across resumed runs. */
      checked: number;
      firstBadSeq: number | null;
      reason: string | null;
      /** The time budget ran out; the next run continues where this one stopped (D28). */
      capped: boolean;
      /** This run continued from a stored checkpoint. */
      resumed: boolean;
      /** A complete run: when the first entry was written, and if it is ledger.started (D85). */
      sinceMs?: number | null;
      startsHere?: boolean;
    }
  | Failure;

/** D85: the entry number and hash the offline verifier prints. */
export interface SealPayload {
  seq: number;
  hash: string;
}

export type SealResponse = { recordedAtMs: number | null } | Failure;

// ---------- the dashboard (Phase 3, D61 to D66) ----------

/** A running lockdown; the UI words it in the viewer's own time (LOCKDOWN_TEXT). */
export interface LockdownView {
  campaignId: string;
  rule: RadarRule;
  untilMs: number;
}

export interface OverviewPayload {
  source?: MetricSource;
  days?: number;
}

export type OverviewResponse =
  | {
      source: MetricSource;
      zone: string;
      fromDay: string;
      toDay: string;
      overview: Overview;
      hasLive: boolean;
      hasDemo: boolean;
      /** Campaigns detected in the range, of the same source. */
      campaignAlerts: number;
      lockdown: LockdownView | null;
      lockdownEnabled: boolean;
    }
  | Failure;

export interface LedgerSearchPayload {
  issueKey?: string;
}

export type LedgerSearchResponse =
  | {
      issueKey: string;
      found: boolean;
      demo: boolean;
      status: string | null;
      tier: string | null;
      entries: LedgerView[];
      capped: boolean;
      /** D73: the check was purged under the retention policy; its entries stay. */
      purgedAtMs: number | null;
    }
  | Failure;

// ---------- ledger export (Phase 3.1, D74) ----------

export interface ExportStartPayload {
  kind?: ExportKind;
  issueKey?: string;
  fromSeq?: string | number;
  toSeq?: string | number;
  format?: ExportFormat;
}

export type ExportStartResponse =
  | { empty: true; message: string }
  | { empty: false; spec: ExportSpec; expectedRows: number; capped: boolean }
  | Failure;

export interface ExportPagePayload {
  spec?: ExportSpec;
  afterSeq?: number;
}

export type ExportPageResponse = { rows: LedgerRow[]; done: boolean } | Failure;

export interface ExportSealPayload {
  spec?: ExportSpec;
  format?: ExportFormat;
}

export type ExportSealResponse = { seal: LedgerRow; rows: number; digest: string } | Failure;

export interface CampaignsPayload {
  source?: MetricSource;
}

export type CampaignsResponse =
  { source: MetricSource; campaigns: CampaignView[]; lockdown: LockdownView | null } | Failure;

// ---------- step 12's demo scenarios (D68) ----------

export type DemoStatusResponse =
  | { people: number; scenarios: { scenario: string; issueKey: string }[]; seatIsJudge: boolean }
  | Failure;

export interface DemoDirectoryPayload {
  /** A different owner-seat account; absent or null keeps the judge in the seat. */
  seatAccountId?: string | null;
}

export interface DemoScenarioPayload {
  scenario?: string;
}

// ---------- personal data and retention (Phase 3.1, D71 to D73) ----------

export interface PrivacyStatusView {
  /** The database upgrade (v012) has run. */
  ready: boolean;
  cycle: number;
  state: PrivacyState;
  stateText: string;
  inProgress: boolean;
  lastRunAtMs: number | null;
  finishedAtMs: number | null;
  /** When the next cycle may start; null while one runs or before the first. */
  nextAtMs: number | null;
  waitUntilMs: number | null;
  counts: PrivacyCounts;
  /** Development only (P13): whether the closed test account's seed is present. */
  testSeed: { directory: boolean; ref: boolean } | null;
}
export type PrivacyStatusResponse = PrivacyStatusView | Failure;

export interface RetentionPreviewPayload {
  days?: number | string;
}

export type RetentionPreviewResponse =
  { days: number; count: number; capped: boolean; text: string } | Failure;

export interface RetentionStatusView {
  ready: boolean;
  /** The newest retention.purged entry, or null. */
  last: { atMs: number; checks: number } | null;
}
export type RetentionStatusResponse = RetentionStatusView | Failure;

export interface PurgeOnePayload {
  issueKey?: string;
}
