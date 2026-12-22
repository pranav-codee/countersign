// Agent issue panel (module identity-check): risk tier and score with every reason, the proof
// the tier needs, the factors, "Caller can't sign in", the owner check and code entry, the
// manager approval, the callback to the number on file (step 5), the impersonation response,
// Report impersonation and the number the caller gave (step 6), the two-person override (Phase 4),
// withdraw, and this request's ledger.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import ForgeReconciler, {
  Button,
  Checkbox,
  DynamicTable,
  Heading,
  Inline,
  Label,
  Link,
  LoadingButton,
  Lozenge,
  RadioGroup,
  SectionMessage,
  Spinner,
  Stack,
  Text,
  TextArea,
  Textfield,
  User,
} from '@forge/react';
import { rovo } from '@forge/bridge';
import { call, errorText, formatClock, formatTime, type Loadable } from './shared/call';
import { LedgerTable, LockdownBanner } from './shared/ledger';
import { OverrideBanners, OverrideSection } from './shared/override';
import { AGENT_KEY, AGENT_NAME, askPrompt } from '../core/rovo';
import {
  isFailure,
  type ActionResponse,
  type FactorView,
  type GraphDiagnosticsResponse,
  type VouchShortlistResponse,
  type PanelData,
  type PanelResponse,
  type PanelState,
  type SignalView,
} from '../forge/contracts';
import { SETUP_PAGE_NAME } from '../core/adminPages';
import {
  PROOF_BLOCK_TITLES,
  PROOF_UNKNOWN_TEXT,
  PROOF_UNKNOWN_TITLE,
  proofBlockNextStep,
} from '../core/proofLife';
import { NO_MANAGER_MESSAGE, VIEWER_IS_MANAGER_MESSAGE } from '../core/approval';
import {
  ATTEST_ASKED_TEXT,
  ATTEST_CALLED_TEXT,
  attemptsText as callbackAttemptsText,
  CALLBACK_INSTRUCTION,
  CALLBACK_OUTCOMES,
  IS_MANAGER_MESSAGE,
  isCallbackOutcome,
  NO_NUMBER_MESSAGE,
  NO_ROW_MESSAGE,
  OUTCOME_LABELS,
  type CallbackOutcome,
} from '../core/callback';
import {
  LOCKED_BEFORE_TEXT,
  REASON_MAX,
  REASON_MIN,
  type ResponseView,
} from '../core/impersonation';
import { ledgerPointer } from '../core/ledgerText';
import { PHONE_FORMAT_HINT, readablePhone } from '../core/phoneText';
import { GRAPH_UNAVAILABLE_TEXT } from '../core/graph';
import { VOUCH_TEXT, type ShortlistView } from '../core/vouch';
import {
  ALL_APPROVALS_USED_TEXT,
  ALL_VOUCHES_USED_TEXT,
  approvalRetryText,
  vouchRetryText,
  attemptsLeftText,
  DEMO_SEPARATION_TEXT,
  DEMO_TEXT,
  DENIED_TITLES,
  factorOrder,
  factorStatusLabel,
  factorTypeLabel,
  isFinalCheck,
  keepActionResult,
  NOT_IN_DIRECTORY_TEXT,
  NOT_IN_DIRECTORY_TITLE,
  VERIFIED_NOT_IN_DIRECTORY_TEXT,
  panelControls,
  pollDelay,
  readOnlyText,
  shouldPoll,
  showNotInDirectory,
  TRIPWIRE_NOTE,
  UPGRADE_PENDING_PANEL_TEXT,
  UPGRADE_PENDING_TITLE,
  type FactorSection,
  type PanelAction,
} from '../core/panelView';
import { isActiveFactor, TIER_LABELS, type FactorStatus, type Tier } from '../core/types';

type CheckState = Extract<PanelState, { kind: 'check' }>;
type LozengeAppearance = 'success' | 'moved' | 'removed' | 'inprogress' | 'default' | 'new';

// Poll every 5 s for the first minute, then every 15 s, for up to 10 minutes (finding 22).

const TIER_APPEARANCE: Record<Tier, LozengeAppearance> = {
  low: 'success',
  elevated: 'moved',
  high: 'removed',
  critical: 'removed',
};

const FACTOR_APPEARANCE: Record<FactorStatus, LozengeAppearance> = {
  awaiting_owner: 'inprogress',
  awaiting_approver: 'inprogress',
  code_issued: 'inprogress',
  passed: 'success',
  denied: 'removed',
  locked: 'removed',
  expired: 'default',
  void: 'default',
  not_reached: 'default',
};

function checkedOf(e: unknown): boolean {
  return (e as { target?: { checked?: unknown } } | null)?.target?.checked === true;
}

function textOf(e: unknown): string {
  const target = (e as { target?: { value?: unknown } } | null)?.target;
  return typeof target?.value === 'string' ? target.value : '';
}

function Result({ result }: { result: ActionResponse | null }) {
  if (!result) return null;
  if (isFailure(result)) {
    return (
      <SectionMessage appearance="error">
        <Text>{result.error}</Text>
      </SectionMessage>
    );
  }
  return (
    <SectionMessage appearance={result.tone}>
      <Text>{result.message}</Text>
      {result.verifiedAccountId ? (
        <Inline space="space.100" alignBlock="center">
          <Text>Verified account:</Text>
          <User accountId={result.verifiedAccountId} />
        </Inline>
      ) : null}
    </SectionMessage>
  );
}

/** Finding 1: the agent must see which account was verified, and reset only that one. */
function Subject({ s }: { s: CheckState }) {
  if (!s.subjectAccountId) {
    return (
      <SectionMessage appearance="warning">
        <Text>This check has no recorded requester, so it cannot be verified.</Text>
      </SectionMessage>
    );
  }
  return (
    <Stack space="space.050">
      <Inline space="space.100" alignBlock="center">
        <Text as="strong">Verifying:</Text>
        <User accountId={s.subjectAccountId} />
      </Inline>
      <Text>Reset or change only this account, whatever the request text says.</Text>
    </Stack>
  );
}

function Reasons({ signals }: { signals: SignalView[] }) {
  const ordered = [...signals].sort(
    (a, b) => Number(b.available) - Number(a.available) || b.points - a.points,
  );
  return (
    <DynamicTable
      head={{
        cells: [
          { key: 'points', content: 'Points' },
          { key: 'reason', content: 'Reason' },
        ],
      }}
      rows={ordered.map((s) => ({
        key: s.key,
        cells: [
          {
            key: 'points',
            content: <Text>{s.available ? (s.points > 0 ? `+${s.points}` : '0') : '-'}</Text>,
          },
          {
            key: 'reason',
            content: s.available ? <Text>{s.reason}</Text> : <Text as="em">{s.reason}</Text>,
          },
        ],
      }))}
      emptyView={<Text>No signals recorded.</Text>}
    />
  );
}

function Factors({ factors }: { factors: FactorView[] }) {
  if (factors.length === 0) return <Text>No factors yet.</Text>;
  return (
    <DynamicTable
      head={{
        cells: [
          { key: 'type', content: 'Factor' },
          { key: 'status', content: 'State' },
          { key: 'request', content: 'Request' },
          { key: 'by', content: 'Sent by' },
          { key: 'attempts', content: 'Attempts left' },
          { key: 'expires', content: 'Expires' },
        ],
      }}
      rows={factors.map((f) => {
        return {
          key: f.id,
          cells: [
            { key: 'type', content: <Text>{factorTypeLabel(f.type)}</Text> },
            {
              key: 'status',
              content: (
                <Lozenge appearance={FACTOR_APPEARANCE[f.status]}>
                  {factorStatusLabel(f.status, f.type)}
                </Lozenge>
              ),
            },
            { key: 'request', content: <Text>{f.confirmationIssueKey ?? '-'}</Text> },
            {
              key: 'by',
              content: f.sentByAccountId ? <User accountId={f.sentByAccountId} /> : <Text>-</Text>,
            },
            {
              key: 'attempts',
              content: (
                <Text>
                  {attemptsLeftText({
                    status: f.status,
                    attemptsLeft: f.attemptsLeft,
                    codeExpiresAtMs: f.codeExpiresAtMs,
                    formatClock,
                  })}
                </Text>
              ),
            },
            {
              key: 'expires',
              content: <Text>{f.expiresAtMs ? formatClock(f.expiresAtMs) : '-'}</Text>,
            },
          ],
        };
      })}
    />
  );
}

/** On a confirmation request: its entries are on the request it confirms. */
function LedgerPointer({ issueKey }: { issueKey: string | null }) {
  if (!issueKey) return <Text>This check's ledger is on the original request.</Text>;
  return (
    <Text>
      This check's ledger is on <Link href={`/browse/${issueKey}`}>{issueKey}</Link>
    </Text>
  );
}

/** D43: the request was completed by a transition the gate doesn't guard. */
function BypassBanner({ s }: { s: CheckState }) {
  if (!s.bypassed) return null;
  return (
    <SectionMessage appearance="error" title="Completed without passing Countersign">
      <Text>
        {`This request reached ${s.bypassed.statusName ?? 'a Done status'} while its identity check was ${s.check.status}. The transition used doesn't have the Countersign condition. Treat what was done as unverified, and ask your Jira admin to add the condition to that transition. Found ${formatTime(s.bypassed.atMs)}.`}
      </Text>
    </SectionMessage>
  );
}

/** D81, D82: a proof that can't complete the request, with what to do next. */
function ProofBlockBanner({ s }: { s: CheckState }) {
  const block = s.proofLife?.block ?? null;
  if (!s.proofLife || block === null) return null;
  return (
    <SectionMessage
      appearance="error"
      title={block === 'unknown' ? PROOF_UNKNOWN_TITLE : PROOF_BLOCK_TITLES[block]}
    >
      <Text>
        {block === 'unknown' ? PROOF_UNKNOWN_TEXT : proofBlockNextStep(block, s.proofLife.hours)}
      </Text>
      {block === 'reporter' && s.subjectAccountId ? (
        <Inline space="space.100" alignBlock="center">
          <Text>
            {s.check.status === 'verified' ? 'Verified account:' : 'Account being checked:'}
          </Text>
          <User accountId={s.subjectAccountId} />
        </Inline>
      ) : null}
    </SectionMessage>
  );
}

function StatusBanner({ s }: { s: CheckState }) {
  const blocked = s.proofLife !== null && s.proofLife.block !== null;
  if (s.check.status === 'verified' && blocked) return <ProofBlockBanner s={s} />;
  return (
    <>
      <ProofBlockBanner s={s} />
      <CheckStatusBanner s={s} />
    </>
  );
}

function CheckStatusBanner({ s }: { s: CheckState }) {
  switch (s.check.status) {
    case 'verified':
      return (
        <SectionMessage appearance="success" title="Requester verified">
          <Text>
            {s.request.done
              ? 'The proof for this tier was complete.'
              : 'The proof for this tier is complete. The request can be resolved.'}
          </Text>
          {s.proofLife?.validUntilMs && !s.request.done ? (
            <Text>
              {`Proof valid until ${formatTime(s.proofLife.validUntilMs)}. After that the request is blocked, and the requester raises a new one.`}
            </Text>
          ) : null}
          {s.subjectAccountId ? (
            <Inline space="space.100" alignBlock="center">
              <Text>Reset only this account:</Text>
              <User accountId={s.subjectAccountId} />
            </Inline>
          ) : null}
          {s.subjectInDirectory === false ? (
            <Text as="strong">{VERIFIED_NOT_IN_DIRECTORY_TEXT}</Text>
          ) : null}
        </SectionMessage>
      );
    case 'denied':
      return (
        <Stack space="space.100">
          <SectionMessage appearance="error" title={DENIED_TITLES[s.deniedBy ?? 'owner']}>
            <Text>
              Do not complete this request. It is now Critical and can only be cancelled. Treat the
              caller as a possible impersonator.
            </Text>
            {s.response?.lockedBeforeReport ? <Text>{LOCKED_BEFORE_TEXT}</Text> : null}
          </SectionMessage>
          {s.response ? <ResponseList response={s.response} /> : null}
        </Stack>
      );
    case 'locked':
      return (
        <SectionMessage appearance="error" title="Check locked">
          <Text>
            Two owner checks were locked by wrong codes, so this request can't be verified. Withdraw
            the check with a reason, then cancel the request.
          </Text>
        </SectionMessage>
      );
    case 'withdrawn':
      return (
        <SectionMessage appearance="information" title="Check withdrawn">
          <Text>The request can be cancelled, but not resolved.</Text>
        </SectionMessage>
      );
    case 'open':
      return s.factors.some((f) => f.status === 'locked') ? (
        <SectionMessage appearance="error" title="3 wrong codes entered">
          <Text>
            An owner check was locked after 3 wrong codes, and 20 risk points were added. The caller
            may not be the owner.
          </Text>
        </SectionMessage>
      ) : null;
  }
}

/** Step 6: what Countersign did about the impersonation, under the red banner. */
function ResponseList({ response }: { response: ResponseView }) {
  if (response.state === 'none') return null;
  return (
    <Stack space="space.050">
      <Heading as="h3" size="small">
        Response
      </Heading>
      {response.state === 'in_progress' ? (
        <Inline space="space.100" alignBlock="center">
          <Spinner size="small" label="Response in progress" />
          <Text>Response in progress</Text>
        </Inline>
      ) : null}
      {response.items.map((item) =>
        item.key ? (
          <Text key={item.step}>
            {'Security request '}
            <Link href={`/browse/${item.key}`}>{item.key}</Link>
          </Text>
        ) : (
          <Text key={item.step}>{item.text}</Text>
        ),
      )}
    </Stack>
  );
}

type Busy = PanelAction | null;

/** D33: the mark, at the top of the factor sections. It changes their order and nothing else. */
function CantSignIn({
  s,
  editable,
  busy,
  onMark,
  onClear,
}: {
  s: CheckState;
  editable: boolean;
  busy: Busy;
  onMark: () => void;
  onClear: () => void;
}) {
  const mark = s.cantSignIn;
  if (mark) {
    return (
      <Inline space="space.100" alignBlock="center">
        <Lozenge appearance="moved">Caller can't sign in</Lozenge>
        {mark.byAccountId ? (
          <>
            <Text>marked by</Text>
            <User accountId={mark.byAccountId} />
          </>
        ) : null}
        <Text>{`at ${formatClock(mark.atMs)}`}</Text>
        {editable ? (
          <LoadingButton
            appearance="subtle"
            isLoading={busy === 'cant_sign_in'}
            isDisabled={busy !== null}
            onClick={onClear}
          >
            Clear
          </LoadingButton>
        ) : null}
      </Inline>
    );
  }
  if (!editable) return null;
  return (
    <Inline space="space.100" alignBlock="center">
      <LoadingButton
        isLoading={busy === 'cant_sign_in'}
        isDisabled={busy !== null}
        onClick={onMark}
      >
        Caller can't sign in
      </LoadingButton>
      <Text>
        If the caller is locked out of their account, the factors that don't need it come first.
        Nothing else changes.
      </Text>
    </Inline>
  );
}

/**
 * Step 5: the Callback section. The number on file shows masked until this agent reveals it
 * (ledgered on the server); the outcome is recorded with the attestations a confirmation needs.
 * The server checks every rule again.
 */
function CallbackBody(p: {
  s: CheckState;
  actions: boolean;
  revealed: string | null;
  outcome: CallbackOutcome | null;
  calledOnFile: boolean;
  personAsked: boolean;
  busy: Busy;
  onReveal: () => void;
  onOutcome: (o: CallbackOutcome | null) => void;
  onCalled: (v: boolean) => void;
  onAsked: (v: boolean) => void;
  onRecord: () => void;
}) {
  const c = p.s.callback;
  const used = <Text>{callbackAttemptsText(c.used)}</Text>;
  switch (c.section) {
    case 'unavailable_no_row':
      return <Text>{NO_ROW_MESSAGE}</Text>;
    case 'unavailable_no_number':
      return <Text>{NO_NUMBER_MESSAGE}</Text>;
    case 'viewer_is_manager':
      return <Text>{IS_MANAGER_MESSAGE}</Text>;
    case 'confirmed':
      return <Text>The callback to the number on file confirmed this request.</Text>;
    case 'denied':
      return (
        <Text>
          On the callback to their number on file, the person said they didn't ask for this.
        </Text>
      );
    case 'all_used':
      return (
        <Stack space="space.050">
          {used}
          <Text>Both callback attempts for this request have been used.</Text>
        </Stack>
      );
    case 'ready':
    case 'retry':
      break;
  }
  const confirmed = p.outcome === 'confirmed';
  const canRecord =
    p.outcome !== null && (!confirmed || (p.calledOnFile && p.personAsked)) && p.busy === null;
  return (
    <Stack space="space.100">
      <Text>{`Number on file: ${p.revealed ? readablePhone(p.revealed) : (c.masked ?? '-')}`}</Text>
      <Text as="em">{CALLBACK_INSTRUCTION}</Text>
      <Text>
        {c.section === 'retry'
          ? `${callbackAttemptsText(c.used)} The last callback didn't reach the person.`
          : callbackAttemptsText(c.used)}
      </Text>
      {!p.actions ? null : p.revealed === null ? (
        <Inline space="space.100" alignBlock="center">
          <LoadingButton
            appearance="primary"
            isLoading={p.busy === 'callback_reveal'}
            isDisabled={!c.canReveal.allowed || p.busy !== null}
            onClick={p.onReveal}
          >
            Reveal number
          </LoadingButton>
          {c.canReveal.reason ? <Text>{c.canReveal.reason}</Text> : null}
        </Inline>
      ) : (
        <Stack space="space.100">
          <RadioGroup
            name="callbackOutcome"
            value={p.outcome ?? undefined}
            options={CALLBACK_OUTCOMES.map((o) => ({
              name: 'callbackOutcome',
              value: o,
              label: OUTCOME_LABELS[o],
            }))}
            onChange={(e) => {
              const value = (e as { target?: { value?: unknown } }).target?.value;
              p.onOutcome(isCallbackOutcome(value) ? value : null);
            }}
          />
          {confirmed ? (
            <>
              <Checkbox
                name="calledNumberOnFile"
                label={ATTEST_CALLED_TEXT}
                isChecked={p.calledOnFile}
                isDisabled={p.busy !== null}
                onChange={(e) => p.onCalled(checkedOf(e))}
              />
              <Checkbox
                name="personAsked"
                label={ATTEST_ASKED_TEXT}
                isChecked={p.personAsked}
                isDisabled={p.busy !== null}
                onChange={(e) => p.onAsked(checkedOf(e))}
              />
            </>
          ) : null}
          <LoadingButton
            appearance={p.outcome === 'denied' ? 'danger' : 'primary'}
            isLoading={p.busy === 'callback_record'}
            isDisabled={!canRecord}
            onClick={p.onRecord}
          >
            Record
          </LoadingButton>
        </Stack>
      )}
    </Stack>
  );
}

/**
 * Phase 3 (D60): the Teammate vouch section. The shortlist is read from the Teamwork Graph as
 * this agent, only when asked ("Find teammates"), and the server builds it again on send.
 */
function VouchSection({
  s,
  readOnly,
  onChanged,
}: {
  s: CheckState;
  readOnly: boolean;
  onChanged: () => void;
}) {
  const v = s.vouch;
  const [list, setList] = useState<Loadable<ShortlistView> | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [result, setResult] = useState<ActionResponse | null>(null);
  const [resultAction, setResultAction] = useState<PanelAction | null>(null);
  const [showCancel, setShowCancel] = useState(false);
  const [reason, setReason] = useState('');
  const factor = v.factorId ? s.factors.find((f) => f.id === v.factorId) : undefined;
  // Item 5: "Vouch request sent" goes once its factor is no longer waiting for the teammate.
  const sentFactorId = result && !isFailure(result) ? (result.factorId ?? null) : null;
  const sentFactorStatus = sentFactorId
    ? (s.factors.find((f) => f.id === sentFactorId)?.status ?? null)
    : null;
  const sendable = (v.section === 'ready' || v.section === 'retry') && !readOnly;

  const load = () => {
    setList({ state: 'loading' });
    call<VouchShortlistResponse>('getVouchShortlist')
      .then((r) =>
        setList(isFailure(r) ? { state: 'error', message: r.error } : { state: 'ready', value: r }),
      )
      .catch((e: unknown) => setList({ state: 'error', message: errorText(e) }));
  };

  const act = async (key: string, fn: string, payload: object) => {
    setBusy(key);
    setResult(null);
    setResultAction(key === 'cancel' ? 'vouch_cancel' : 'vouch_send');
    try {
      const r = await call<ActionResponse>(fn, payload);
      setResult(r);
      if (!isFailure(r) && r.ok) {
        setList(null);
        setShowCancel(false);
        setReason('');
      }
    } catch (e) {
      setResult({ error: errorText(e) });
    } finally {
      setBusy(null);
      onChanged();
    }
  };

  const shortlist = (() => {
    if (!sendable || !v.canSend.allowed) return null;
    if (list === null) {
      return (
        <Inline space="space.100" alignBlock="center">
          <Button onClick={load}>Find teammates</Button>
          <Text>Lists people in the requester&apos;s teams that you can see.</Text>
        </Inline>
      );
    }
    if (list.state === 'loading') return <Spinner size="small" label="Loading teammates" />;
    if (list.state === 'error') {
      return (
        <SectionMessage appearance="error" title="Countersign couldn't load the teammates">
          <Text>{list.message}</Text>
          <Button onClick={load}>Try again</Button>
        </SectionMessage>
      );
    }
    const view = list.value;
    switch (view.state) {
      case 'unavailable':
        return (
          <SectionMessage appearance="warning">
            <Text>{GRAPH_UNAVAILABLE_TEXT}</Text>
          </SectionMessage>
        );
      case 'no_teams':
        return <Text>{VOUCH_TEXT.noTeams}</Text>;
      case 'empty':
        return <Text>{VOUCH_TEXT.empty}</Text>;
      case 'ready':
        return (
          <DynamicTable
            caption={`Teammates (${view.candidates.length}, from ${view.teams} team${view.teams === 1 ? '' : 's'})`}
            rowsPerPage={10}
            head={{
              cells: [
                { key: 'who', content: 'Teammate' },
                { key: 'team', content: 'Team' },
                { key: 'shared', content: 'Shared teams' },
                { key: 'send', content: '' },
              ],
            }}
            rows={view.candidates.map((c) => ({
              key: c.accountId,
              cells: [
                { key: 'who', content: <User accountId={c.accountId} /> },
                { key: 'team', content: c.teamName },
                { key: 'shared', content: String(c.sharedTeams) },
                {
                  key: 'send',
                  content: (
                    <LoadingButton
                      appearance="primary"
                      isLoading={busy === `send:${c.accountId}`}
                      isDisabled={busy !== null}
                      onClick={() =>
                        void act(`send:${c.accountId}`, 'sendTeammateVouch', {
                          accountId: c.accountId,
                        })
                      }
                    >
                      Send vouch request
                    </LoadingButton>
                  ),
                },
              ],
            }))}
          />
        );
    }
  })();

  const body = (() => {
    switch (v.section) {
      case 'ready':
      case 'retry':
        return (
          <Stack space="space.100">
            {v.section === 'retry' ? <Text>{vouchRetryText(v.ended)}</Text> : null}
            <Text>{VOUCH_TEXT.intro}</Text>
            {v.canSend.reason ? <Text>{v.canSend.reason}</Text> : null}
            {shortlist}
          </Stack>
        );
      case 'waiting':
        return (
          <Inline space="space.100" alignBlock="center">
            <Text>Waiting for</Text>
            {v.approverAccountId ? (
              <User accountId={v.approverAccountId} />
            ) : (
              <Text>the teammate</Text>
            )}
            <Text>
              {factor?.expiresAtMs
                ? `to answer in their help center. Expires at ${formatClock(factor.expiresAtMs)}.`
                : 'to answer in their help center.'}
            </Text>
          </Inline>
        );
      case 'approved':
        return (
          <Inline space="space.100" alignBlock="center">
            <Text>Vouched for by</Text>
            {v.approverAccountId ? (
              <User accountId={v.approverAccountId} />
            ) : (
              <Text>a teammate</Text>
            )}
            {factor?.finishedAtMs ? <Text>{`at ${formatClock(factor.finishedAtMs)}.`}</Text> : null}
          </Inline>
        );
      case 'rejected':
        return (
          <SectionMessage appearance="error">
            <Text>A teammate asked to vouch for the requester rejected this request.</Text>
          </SectionMessage>
        );
      case 'all_used':
        return <Text>{ALL_VOUCHES_USED_TEXT}</Text>;
      default:
        return null;
    }
  })();

  const cancel =
    v.canCancel && !readOnly ? (
      showCancel ? (
        <Stack space="space.100">
          <Label labelFor="countersign-vouch-cancel">
            Why are you cancelling this vouch request?
          </Label>
          <TextArea
            id="countersign-vouch-cancel"
            name="vouchCancelReason"
            value={reason}
            maxLength={500}
            onChange={(e) => setReason(textOf(e))}
          />
          <Inline space="space.100">
            <LoadingButton
              appearance="warning"
              isLoading={busy === 'cancel'}
              isDisabled={busy !== null || reason.trim().length < 5}
              onClick={() => void act('cancel', 'cancelTeammateVouch', { reason })}
            >
              Cancel this vouch request
            </LoadingButton>
            <Button appearance="subtle" onClick={() => setShowCancel(false)}>
              Keep waiting
            </Button>
          </Inline>
          <Text>
            The cancelled request still counts as one of the two. The reason is added to the request
            as an internal comment.
          </Text>
        </Stack>
      ) : (
        <Button appearance="subtle" onClick={() => setShowCancel(true)}>
          Cancel this vouch request...
        </Button>
      )
    ) : null;

  return (
    <>
      <Heading as="h3" size="small">
        Teammate vouch
      </Heading>
      {body}
      {cancel}
      {v.used > 0 ? <Text>{`${v.used} of ${v.max} vouch requests used.`}</Text> : null}
      <Result
        result={keepActionResult(resultAction, s.check.status, sentFactorStatus) ? result : null}
      />
    </>
  );
}

function CheckView({ s, onChanged }: { s: CheckState; onChanged: () => Promise<void> }) {
  const [code, setCode] = useState('');
  const [reason, setReason] = useState('');
  const [showWithdraw, setShowWithdraw] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  const [showCancel, setShowCancel] = useState(false);
  const [approvalCancelReason, setApprovalCancelReason] = useState('');
  // Step 5: the revealed number lives only here, never in storage; a reload forgets it.
  const [revealed, setRevealed] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<CallbackOutcome | null>(null);
  const [calledOnFile, setCalledOnFile] = useState(false);
  const [personAsked, setPersonAsked] = useState(false);
  const [showApprovalCancel, setShowApprovalCancel] = useState(false);
  // Step 6: Report impersonation and the number the caller gave.
  const [showReport, setShowReport] = useState(false);
  const [reportReason, setReportReason] = useState('');
  const [callerNumber, setCallerNumber] = useState('');
  const [busy, setBusy] = useState<Busy>(null);
  const [result, setResult] = useState<ActionResponse | null>(null);
  const [resultAction, setResultAction] = useState<PanelAction | null>(null);
  const final = isFinalCheck(s.check.status);
  const controls = panelControls({
    checkStatus: s.check.status,
    requestDone: s.request.done,
    startAllowed: s.start.allowed,
    ownerFactorWaiting: s.factors.some((f) => f.type === 'owner_check' && isActiveFactor(f.status)),
    canCancelOwnerCheck: s.canCancelOwnerCheck,
    canWithdraw: s.canWithdraw,
    approvalOffered: s.approval.section === 'ready' || s.approval.section === 'retry',
    canCancelApproval: s.approval.canCancel,
    callbackOffered: s.callback.section === 'ready' || s.callback.section === 'retry',
  });
  // The owner check a successful "Owner check sent" refers to, once the panel has loaded it.
  const startedFactorId = result && !isFailure(result) ? (result.factorId ?? null) : null;
  const startedFactorStatus = startedFactorId
    ? (s.factors.find((f) => f.id === startedFactorId)?.status ?? null)
    : null;

  // Once the check is final, a half-typed code is stale: clear it.
  useEffect(() => {
    if (final) setCode('');
  }, [final]);

  // Item 5: once the callback is no longer offered (recorded elsewhere, used up, or the check
  // final), a revealed number and a half-filled outcome are stale: clear them.
  const callbackOffered = s.callback.section === 'ready' || s.callback.section === 'retry';
  useEffect(() => {
    if (callbackOffered) return;
    setRevealed(null);
    setOutcome(null);
    setCalledOnFile(false);
    setPersonAsked(false);
  }, [callbackOffered]);

  const run = async (kind: Exclude<Busy, null>, fn: string, payload: object = {}) => {
    setBusy(kind);
    setResult(null);
    setResultAction(kind);
    try {
      const r = await call<ActionResponse>(fn, payload);
      setResult(r);
      if (!isFailure(r) && kind === 'code' && r.ok) setCode('');
      if (!isFailure(r) && kind === 'withdraw' && r.ok) setShowWithdraw(false);
      if (!isFailure(r) && kind === 'cancel' && r.ok) {
        setShowCancel(false);
        setCancelReason('');
      }
      if (!isFailure(r) && kind === 'approval_cancel' && r.ok) {
        setShowApprovalCancel(false);
        setApprovalCancelReason('');
      }
      if (!isFailure(r) && kind === 'report' && r.ok) {
        setShowReport(false);
        setReportReason('');
      }
      if (!isFailure(r) && kind === 'caller_number' && r.ok) setCallerNumber('');
      if (!isFailure(r) && kind === 'callback_record' && r.ok) {
        setRevealed(null);
        setOutcome(null);
        setCalledOnFile(false);
        setPersonAsked(false);
      }
    } catch (e) {
      setResult({ error: errorText(e) });
    } finally {
      setBusy(null);
      void onChanged();
    }
  };

  // Step 5: the number comes back only in this answer, and is shown, never kept.
  const revealNumber = async () => {
    setBusy('callback_reveal');
    setResult(null);
    setResultAction('callback_reveal');
    try {
      const r = await call<ActionResponse>('revealCallbackNumber', {});
      if (!isFailure(r) && r.ok && typeof r.number === 'string') setRevealed(r.number);
      else setResult(r);
    } catch (e) {
      setResult({ error: errorText(e) });
    } finally {
      setBusy(null);
      void onChanged();
    }
  };

  const { check, proof } = s;
  const attemptsText = `${s.code.attemptsLeft} attempt${s.code.attemptsLeft === 1 ? '' : 's'} left.`;

  const a = s.approval;
  const approvalFactor = a.factorId ? s.factors.find((f) => f.id === a.factorId) : undefined;
  const sendButton = controls.showApprovalSend ? (
    <Stack space="space.050">
      <Inline space="space.100" alignBlock="center">
        <LoadingButton
          appearance="primary"
          isLoading={busy === 'approval_send'}
          isDisabled={!a.canSend.allowed || busy !== null}
          onClick={() => run('approval_send', 'sendManagerApproval')}
        >
          Send manager approval
        </LoadingButton>
        {a.managerAccountId ? (
          <>
            <Text>to</Text>
            <User accountId={a.managerAccountId} />
          </>
        ) : null}
      </Inline>
      {a.canSend.reason ? <Text>{a.canSend.reason}</Text> : null}
      {a.used > 0 ? <Text>{`${a.used} of ${a.max} manager approvals used.`}</Text> : null}
    </Stack>
  ) : null;
  const approvalBody = (() => {
    switch (a.section) {
      case 'unavailable':
        return <Text>{NO_MANAGER_MESSAGE}</Text>;
      case 'viewer_is_manager':
        return <Text>{VIEWER_IS_MANAGER_MESSAGE}</Text>;
      case 'ready':
        return sendButton ?? <Text>No manager approval has been sent.</Text>;
      case 'retry':
        return (
          <Stack space="space.050">
            <Text>{approvalRetryText(a.ended)}</Text>
            {sendButton}
          </Stack>
        );
      case 'waiting':
        return (
          <Inline space="space.100" alignBlock="center">
            <Text>Waiting for</Text>
            {approvalFactor?.approverAccountId ? (
              <User accountId={approvalFactor.approverAccountId} />
            ) : (
              <Text>the manager</Text>
            )}
            <Text>
              {approvalFactor?.expiresAtMs
                ? `to approve in their help center. Expires at ${formatClock(approvalFactor.expiresAtMs)}.`
                : 'to approve in their help center.'}
            </Text>
          </Inline>
        );
      case 'approved':
        return (
          <Inline space="space.100" alignBlock="center">
            <Text>Approved by</Text>
            {approvalFactor?.approverAccountId ? (
              <User accountId={approvalFactor.approverAccountId} />
            ) : (
              <Text>the manager</Text>
            )}
            {approvalFactor?.finishedAtMs ? (
              <Text>{`at ${formatClock(approvalFactor.finishedAtMs)}.`}</Text>
            ) : null}
          </Inline>
        );
      case 'rejected':
        return (
          <SectionMessage appearance="error">
            <Text>The manager rejected this request.</Text>
          </SectionMessage>
        );
      case 'all_used':
        return <Text>{ALL_APPROVALS_USED_TEXT}</Text>;
    }
  })();
  const approvalCancel = controls.showApprovalCancel ? (
    showApprovalCancel ? (
      <Stack space="space.100">
        <Label labelFor="countersign-approval-cancel">
          Why are you cancelling this manager approval?
        </Label>
        <TextArea
          id="countersign-approval-cancel"
          name="approvalCancelReason"
          value={approvalCancelReason}
          maxLength={500}
          onChange={(e) => setApprovalCancelReason(textOf(e))}
        />
        <Inline space="space.100">
          <LoadingButton
            appearance="warning"
            isLoading={busy === 'approval_cancel'}
            isDisabled={busy !== null || approvalCancelReason.trim().length < 5}
            onClick={() =>
              run('approval_cancel', 'cancelManagerApproval', { reason: approvalCancelReason })
            }
          >
            Cancel this manager approval
          </LoadingButton>
          <Button appearance="subtle" onClick={() => setShowApprovalCancel(false)}>
            Keep waiting
          </Button>
        </Inline>
        <Text>
          The cancelled approval still counts as one of the two. The reason is added to the request
          as an internal comment.
        </Text>
      </Stack>
    ) : (
      <Button appearance="subtle" onClick={() => setShowApprovalCancel(true)}>
        Cancel this manager approval...
      </Button>
    )
  ) : null;

  const sections: Record<FactorSection, React.ReactNode> = {
    owner_check: (
      <>
        <Stack space="space.100">
          <Heading as="h3" size="small">
            Owner check
          </Heading>
          {s.cantSignIn && controls.showStart ? <Text as="em">{TRIPWIRE_NOTE}</Text> : null}
          <Text>
            {controls.showStart
              ? `${check.ownerChecksSent} of ${check.maxOwnerChecks} owner checks used. ` +
                `An owner check expires if the owner doesn't answer within ${s.responseMinutes} minute${s.responseMinutes === 1 ? '' : 's'}.`
              : `${check.ownerChecksSent} of ${check.maxOwnerChecks} owner checks used.`}
          </Text>
          {controls.showStart ? (
            <Inline space="space.100" alignBlock="center">
              <LoadingButton
                appearance="primary"
                isLoading={busy === 'start'}
                isDisabled={!s.start.allowed || busy !== null}
                onClick={() => run('start', 'startOwnerCheck')}
              >
                Start owner check
              </LoadingButton>
              {s.start.reason ? <Text>{s.start.reason}</Text> : null}
            </Inline>
          ) : null}
        </Stack>

        {controls.showCodeEntry ? (
          <Stack space="space.100">
            <Label labelFor="countersign-code">Code the caller reads to you</Label>
            <Inline space="space.100" alignBlock="center">
              <Textfield
                id="countersign-code"
                name="code"
                value={code}
                maxLength={7}
                placeholder="6 digits"
                isDisabled={!s.code.allowed || busy !== null}
                onChange={(e) => setCode(textOf(e))}
              />
              <LoadingButton
                isLoading={busy === 'code'}
                isDisabled={!s.code.allowed || busy !== null || code.trim().length === 0}
                onClick={() => run('code', 'submitCode', { code })}
              >
                Check code
              </LoadingButton>
            </Inline>
            <Text>{s.code.reason ?? attemptsText}</Text>
          </Stack>
        ) : null}

        {controls.showCancel ? (
          <Stack space="space.100">
            {showCancel ? (
              <>
                <Label labelFor="countersign-cancel">
                  Why are you cancelling this owner check?
                </Label>
                <TextArea
                  id="countersign-cancel"
                  name="cancelReason"
                  value={cancelReason}
                  maxLength={500}
                  onChange={(e) => setCancelReason(textOf(e))}
                />
                <Inline space="space.100">
                  <LoadingButton
                    appearance="warning"
                    isLoading={busy === 'cancel'}
                    isDisabled={busy !== null || cancelReason.trim().length < 5}
                    onClick={() => run('cancel', 'cancelOwnerCheck', { reason: cancelReason })}
                  >
                    Cancel this owner check
                  </LoadingButton>
                  <Button appearance="subtle" onClick={() => setShowCancel(false)}>
                    Keep waiting
                  </Button>
                </Inline>
                <Text>
                  The cancelled owner check still counts as one of the two. The reason is added to
                  the request as an internal comment.
                </Text>
              </>
            ) : (
              <Button appearance="subtle" onClick={() => setShowCancel(true)}>
                Cancel this owner check...
              </Button>
            )}
          </Stack>
        ) : null}
      </>
    ),
    manager_approval: (
      <>
        <Heading as="h3" size="small">
          Manager approval
        </Heading>
        {approvalBody}
        {approvalCancel}
      </>
    ),
    teammate_vouch: <VouchSection s={s} readOnly={controls.readOnly} onChanged={onChanged} />,
    callback: (
      <>
        <Heading as="h3" size="small">
          Callback
        </Heading>
        <CallbackBody
          s={s}
          actions={controls.showCallbackActions}
          revealed={controls.showCallbackActions ? revealed : null}
          outcome={outcome}
          calledOnFile={calledOnFile}
          personAsked={personAsked}
          busy={busy}
          onReveal={() => void revealNumber()}
          onOutcome={setOutcome}
          onCalled={setCalledOnFile}
          onAsked={setPersonAsked}
          onRecord={() =>
            void run('callback_record', 'recordCallback', {
              outcome,
              calledNumberOnFile: calledOnFile,
              personAsked,
            })
          }
        />
      </>
    ),
  };
  return (
    <Stack space="space.200">
      {controls.readOnly ? (
        <SectionMessage appearance="information" title="Read-only">
          <Text>{readOnlyText(s.request.statusName)}</Text>
        </SectionMessage>
      ) : null}
      {s.check.demo ? (
        <SectionMessage appearance="information">
          <Text>{s.check.separationRelaxed ? DEMO_TEXT : DEMO_SEPARATION_TEXT}</Text>
        </SectionMessage>
      ) : null}
      <BypassBanner s={s} />
      <OverrideBanners o={s.override} />
      <StatusBanner s={s} />
      {showNotInDirectory({ status: check.status, signals: s.signals }) ? (
        <SectionMessage appearance="warning" title={NOT_IN_DIRECTORY_TITLE}>
          <Text>{NOT_IN_DIRECTORY_TEXT}</Text>
        </SectionMessage>
      ) : null}
      <Subject s={s} />

      <Stack space="space.100">
        <Heading as="h3" size="small">
          Risk
        </Heading>
        <Inline space="space.100" alignBlock="center">
          <Lozenge appearance={TIER_APPEARANCE[check.tier]} isBold={check.tier === 'critical'}>
            {TIER_LABELS[check.tier]}
          </Lozenge>
          <Text>{`Score ${check.score} of 100`}</Text>
          {check.tierFloor ? (
            <Text as="em">{`(raised to at least ${TIER_LABELS[check.tierFloor]})`}</Text>
          ) : null}
        </Inline>
        <Reasons signals={s.signals} />
      </Stack>

      <Stack space="space.100">
        <Heading as="h3" size="small">
          Proof
        </Heading>
        {proof.final ? null : (
          <Text>{`Required for ${TIER_LABELS[check.tier]}: ${proof.required}.`}</Text>
        )}
        <Text>{proof.sentence}</Text>
      </Stack>

      <Stack space="space.100">
        <Heading as="h3" size="small">
          Factors
        </Heading>
        <Factors factors={s.factors} />
      </Stack>

      {s.viewerIsSubject && !controls.readOnly ? (
        <SectionMessage appearance="warning">
          <Text>You can't verify your own request. Ask another agent.</Text>
        </SectionMessage>
      ) : null}

      <CantSignIn
        s={s}
        editable={controls.showCantSignIn}
        busy={busy}
        onMark={() => run('cant_sign_in', 'markCantSignIn')}
        onClear={() => run('cant_sign_in', 'clearCantSignIn')}
      />
      {factorOrder({ cantSignIn: s.cantSignIn !== null })
        .filter((section) => sections[section] !== null)
        .map((section) => (
          <Stack key={section} space="space.100">
            {sections[section]}
          </Stack>
        ))}

      {s.callerNumber.allowed && s.callerNumber.recorded !== null && !controls.readOnly ? (
        <Stack space="space.100">
          <Label labelFor="countersign-caller-number">Number the caller gave</Label>
          <Inline space="space.100" alignBlock="center">
            <Textfield
              id="countersign-caller-number"
              name="callerNumber"
              value={callerNumber}
              maxLength={32}
              placeholder="+1 202 555 0100"
              isDisabled={busy !== null}
              onChange={(e) => setCallerNumber(textOf(e))}
            />
            <LoadingButton
              isLoading={busy === 'caller_number'}
              isDisabled={busy !== null || callerNumber.trim().length === 0}
              onClick={() => run('caller_number', 'recordCallerNumber', { number: callerNumber })}
            >
              Save
            </LoadingButton>
          </Inline>
          <Text>
            {`${PHONE_FORMAT_HINT} Countersign keeps only a keyed hash, to compare it with the number on file and with reported impersonations.` +
              (s.callerNumber.recorded > 0
                ? ` ${s.callerNumber.recorded} recorded on this request.`
                : '')}
          </Text>
        </Stack>
      ) : null}

      <Result
        result={keepActionResult(resultAction, check.status, startedFactorStatus) ? result : null}
      />

      <OverrideSection
        o={s.override}
        check={check}
        readOnly={controls.readOnly}
        onChanged={onChanged}
      />

      {s.report.allowed && !controls.readOnly ? (
        <Stack space="space.100">
          {showReport ? (
            <>
              <Label labelFor="countersign-report">
                Why do you think the caller is impersonating the requester?
              </Label>
              <TextArea
                id="countersign-report"
                name="reportReason"
                value={reportReason}
                maxLength={REASON_MAX}
                onChange={(e) => setReportReason(textOf(e))}
              />
              <Text size="small">{`${reportReason.trim().length} of ${REASON_MAX} characters`}</Text>
              <Inline space="space.100">
                <LoadingButton
                  appearance="danger"
                  isLoading={busy === 'report'}
                  isDisabled={
                    busy !== null ||
                    reportReason.trim().length < REASON_MIN ||
                    reportReason.trim().length > REASON_MAX
                  }
                  onClick={() => run('report', 'reportImpersonation', { reason: reportReason })}
                >
                  Report impersonation
                </LoadingButton>
                <Button appearance="subtle" onClick={() => setShowReport(false)}>
                  Cancel
                </Button>
              </Inline>
              <Text>
                {(check.status === 'verified'
                  ? 'This check passed, but a report still stops it. '
                  : '') +
                  'The request becomes Critical and can only be cancelled. Countersign flags it, raises its priority and tells security. The reason goes into an internal note, not the ledger.'}
              </Text>
            </>
          ) : (
            <Button appearance="subtle" onClick={() => setShowReport(true)}>
              Report impersonation...
            </Button>
          )}
        </Stack>
      ) : null}

      {controls.showWithdraw ? (
        <Stack space="space.100">
          {showWithdraw ? (
            <>
              <Label labelFor="countersign-withdraw">Why are you withdrawing this check?</Label>
              <TextArea
                id="countersign-withdraw"
                name="reason"
                value={reason}
                maxLength={500}
                onChange={(e) => setReason(textOf(e))}
              />
              <Inline space="space.100">
                <LoadingButton
                  appearance="warning"
                  isLoading={busy === 'withdraw'}
                  isDisabled={busy !== null || reason.trim().length < 5}
                  onClick={() => run('withdraw', 'withdrawCheck', { reason })}
                >
                  Withdraw check
                </LoadingButton>
                <Button appearance="subtle" onClick={() => setShowWithdraw(false)}>
                  Keep the check
                </Button>
              </Inline>
              <Text>
                A withdrawn check lets the request be cancelled, never resolved. The reason is added
                to the request as an internal comment.
              </Text>
            </>
          ) : (
            <Button appearance="subtle" onClick={() => setShowWithdraw(true)}>
              Withdraw check...
            </Button>
          )}
        </Stack>
      ) : null}
    </Stack>
  );
}

function AssessNow({ onDone }: { onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ActionResponse | null>(null);
  const run = async () => {
    setBusy(true);
    setResult(null);
    try {
      setResult(await call<ActionResponse>('assessNow'));
    } catch (e) {
      setResult({ error: errorText(e) });
    } finally {
      setBusy(false);
      onDone();
    }
  };
  return (
    <Stack space="space.100">
      <Inline space="space.100" alignBlock="center">
        <LoadingButton isLoading={busy} isDisabled={busy} onClick={run}>
          Assess now
        </LoadingButton>
        <Text>If this takes more than a minute, assess the request now.</Text>
      </Inline>
      <Result result={result} />
    </Stack>
  );
}

function StateView({ state, onRefresh }: { state: PanelState; onRefresh: () => void }) {
  switch (state.kind) {
    case 'upgrade_pending':
      return (
        <Stack space="space.100">
          <SectionMessage appearance="warning" title={UPGRADE_PENDING_TITLE}>
            <Text>{UPGRADE_PENDING_PANEL_TEXT}</Text>
          </SectionMessage>
          <Button onClick={onRefresh}>Refresh</Button>
        </Stack>
      );
    case 'not_set_up':
      return (
        <SectionMessage appearance="information" title="Countersign isn't set up yet">
          <Text>{`A Jira admin can choose the sensitive request types on ${SETUP_PAGE_NAME}.`}</Text>
        </SectionMessage>
      );
    case 'not_sensitive':
      return (
        <Stack space="space.100">
          <Text>This request type isn't marked as sensitive, so no identity check is needed.</Text>
          {state.flagged ? (
            <SectionMessage appearance="warning" title="Check this request by hand">
              <Text>{state.flagged}</Text>
              <Text>
                Its words ask for a sensitive change. Countersign doesn't block it; if it is one,
                ask the requester to raise it with the right request type.
              </Text>
            </SectionMessage>
          ) : null}
        </Stack>
      );
    case 'assessing':
      return (
        <Stack space="space.100">
          <Inline space="space.100" alignBlock="center">
            <Spinner size="small" label="Assessing" />
            <Text>Countersign is assessing this request. This takes a few seconds.</Text>
          </Inline>
          <Button onClick={onRefresh}>Refresh</Button>
          {state.canAssessNow ? <AssessNow onDone={onRefresh} /> : null}
        </Stack>
      );
    case 'purged':
      return (
        <SectionMessage appearance="warning" title="Record purged">
          <Text>
            {`Countersign's check for this request was purged under the retention policy on ${formatTime(state.purgedAtMs)}, so it can't be completed. Ask the requester to raise a new request. The ledger keeps its history.`}
          </Text>
        </SectionMessage>
      );
    case 'confirmation_request':
      return (
        <SectionMessage appearance="information" title="Countersign confirmation request">
          <Text>
            {state.factorType === 'manager_approval'
              ? `This request asks the person's manager to approve ${state.forIssueKey ?? 'a sensitive request'}. ` +
                'Only the manager can answer it, in their help center. Leave it alone.'
              : `This request asks the owner to confirm ${state.forIssueKey ?? 'a sensitive request'}. ` +
                'Only the owner can answer it, in their help center. Leave it alone.'}
          </Text>
        </SectionMessage>
      );
    case 'check':
      return null;
  }
}

/**
 * Phase 3: opens Rovo chat with the Countersign agent, asking about this request. Hidden when
 * Rovo isn't on for the site; the panel works without it.
 */
function AskCountersign({ issueKey }: { issueKey: string }) {
  const [enabled, setEnabled] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    rovo
      .isEnabled()
      .then((on) => {
        if (live) setEnabled(on);
      })
      .catch(() => {
        if (live) setEnabled(false);
      });
    return () => {
      live = false;
    };
  }, []);
  if (!enabled) return null;
  const open = () => {
    setError(null);
    rovo
      .open({
        type: 'forge',
        agentKey: AGENT_KEY,
        agentName: AGENT_NAME,
        prompt: askPrompt(issueKey),
      })
      .catch((e: unknown) => setError(errorText(e)));
  };
  return (
    <Inline space="space.100" alignBlock="center">
      <Button onClick={open}>Ask Countersign</Button>
      {error ? <Text>Rovo couldn't open: {error}</Text> : null}
    </Inline>
  );
}

/** P11 (development only): the Teamwork Graph as this agent sees it. Counts, ms and codes. */
function GraphDiagnostics() {
  const [busy, setBusy] = useState(false);
  const [text, setText] = useState<string | null>(null);
  const run = async () => {
    setBusy(true);
    setText(null);
    try {
      const r = await call<GraphDiagnosticsResponse>('graphDiagnostics');
      setText(
        isFailure(r)
          ? r.error
          : `Teams: ${r.teams ?? '-'} (${r.teamsMs} ms). Members of the first team: ${r.members ?? '-'} (${r.membersMs} ms). Error: ${r.code ?? 'none'}${r.status ? ` (HTTP ${r.status})` : ''}.`,
      );
    } catch (e) {
      setText(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Stack space="space.100">
      <Heading as="h3" size="small">
        Diagnostics (development only)
      </Heading>
      <Inline space="space.100" alignBlock="center">
        <LoadingButton isLoading={busy} onClick={() => void run()}>
          P11: Teamwork Graph
        </LoadingButton>
      </Inline>
      {text ? <Text>{text}</Text> : null}
    </Stack>
  );
}

function Panel() {
  const [data, setData] = useState<Loadable<PanelData>>({ state: 'loading' });
  const pollStarted = useRef<number | null>(null);

  const asked = useRef(0);
  const shown = useRef(0);

  // Answers can arrive out of order: a poll sent before an action finished must not put the old
  // state back over the reload that followed it. Resolves once its answer is shown or dropped.
  const load = useCallback((): Promise<void> => {
    asked.current += 1;
    const turn = asked.current;
    const show = (next: Loadable<PanelData>) => {
      if (turn < shown.current) return;
      shown.current = turn;
      setData(next);
    };
    return call<PanelResponse>('getPanel')
      .then((r) =>
        show(isFailure(r) ? { state: 'error', message: r.error } : { state: 'ready', value: r }),
      )
      .catch((e: unknown) => show({ state: 'error', message: errorText(e) }));
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // An action in the panel (or Refresh) starts the 10-minute polling window again.
  const reload = useCallback((): Promise<void> => {
    pollStarted.current = null;
    return load();
  }, [load]);

  // Poll while something can change outside the panel (item 1): scoring, the database upgrade,
  // and an open check, which a Rovo tool or a help-center answer can change at any time.
  const pending =
    data.state === 'ready' &&
    shouldPoll(
      data.value.state.kind === 'check'
        ? {
            kind: 'check',
            checkStatus: data.value.state.check.status,
            requestDone: data.value.state.request.done,
            anyFactorActive: data.value.state.factors.some((f) => isActiveFactor(f.status)),
            responseInProgress: data.value.state.response?.state === 'in_progress',
          }
        : { kind: data.value.state.kind },
    );
  useEffect(() => {
    if (!pending) {
      pollStarted.current = null;
      return undefined;
    }
    pollStarted.current ??= Date.now();
    const delay = pollDelay(Date.now() - pollStarted.current);
    if (delay === null) return undefined;
    const timer = setTimeout(() => void load(), delay);
    return () => clearTimeout(timer);
  }, [pending, data, load]);

  if (data.state === 'loading') return <Spinner size="medium" label="Loading Countersign" />;
  if (data.state === 'error') {
    return (
      <SectionMessage appearance="error" title="Countersign couldn't load">
        <Text>{data.message}</Text>
        <Button onClick={reload}>Try again</Button>
      </SectionMessage>
    );
  }

  const { state, mode, codeKeyPresent, ledger, issueKey, isDevelopment, lockdown } = data.value;
  const pointer = ledgerPointer(state);
  return (
    <Stack space="space.200">
      <Inline space="space.100" alignBlock="center">
        <Lozenge appearance={mode === 'enforce' ? 'new' : 'default'}>
          {mode === 'enforce' ? 'Enforce mode' : 'Monitor mode'}
        </Lozenge>
        {mode === 'monitor' ? <Text>Nothing is blocked; would-be blocks are logged.</Text> : null}
        <Button appearance="subtle" spacing="compact" iconBefore="refresh" onClick={reload}>
          Refresh
        </Button>
      </Inline>
      {state.kind === 'check' ? <LockdownBanner lockdown={lockdown} /> : null}
      {state.kind === 'check' ? <AskCountersign issueKey={issueKey} /> : null}
      {!codeKeyPresent && state.kind === 'check' ? (
        <SectionMessage appearance="warning">
          <Text>Countersign isn't fully set up: the code key is missing. Ask your admin.</Text>
        </SectionMessage>
      ) : null}
      <StateView state={state} onRefresh={reload} />
      {state.kind === 'check' ? <CheckView s={state} onChanged={reload} /> : null}
      {state.kind === 'upgrade_pending' ? null : (
        <Stack space="space.100">
          <Heading as="h3" size="small">
            Ledger
          </Heading>
          {pointer ? <LedgerPointer issueKey={pointer.issueKey} /> : <LedgerTable rows={ledger} />}
        </Stack>
      )}
      {isDevelopment && state.kind === 'check' ? <GraphDiagnostics /> : null}
    </Stack>
  );
}

ForgeReconciler.render(
  <React.StrictMode>
    <Panel />
  </React.StrictMode>,
);
