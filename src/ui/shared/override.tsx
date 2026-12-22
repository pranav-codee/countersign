// The agent panel's Override section and its banners (D86 to D90). Every rule is checked again on
// the server: the button states here only explain them.
import React, { useCallback, useEffect, useState } from 'react';
import {
  Button,
  Checkbox,
  Heading,
  Inline,
  Label,
  LoadingButton,
  SectionMessage,
  Spinner,
  Stack,
  Text,
  TextArea,
  User,
} from '@forge/react';
import {
  approvedText,
  historyText,
  OVERRIDE_REASON_MAX,
  OVERRIDE_REASON_MIN,
  OVERRIDE_TEXT,
  riskLine,
} from '../../core/override';
import type { Tier } from '../../core/types';
import {
  isFailure,
  type ActionResponse,
  type OverridePanelView,
  type OverrideReviewResponse,
} from '../../forge/contracts';
import { call, errorText, formatClock, formatTime, type Loadable } from './call';

const textOf = (e: unknown): string => {
  const value = (e as { target?: { value?: unknown } } | null)?.target?.value;
  return typeof value === 'string' ? value : '';
};
const checkedOf = (e: unknown): boolean =>
  (e as { target?: { checked?: unknown } } | null)?.target?.checked === true;

/** Above the check's own banner: what an override is doing, or did, to this request. */
export function OverrideBanners({ o }: { o: OverridePanelView | null }) {
  if (!o) return null;
  const c = o.current;
  return (
    <>
      {o.used ? (
        <SectionMessage appearance="warning" title={OVERRIDE_TEXT.usedTitle}>
          <Text>{`${OVERRIDE_TEXT.usedText} Used ${formatTime(o.used.atMs)}.`}</Text>
          {o.used.samePerson ? <Text>{OVERRIDE_TEXT.demoSamePerson}</Text> : null}
        </SectionMessage>
      ) : null}
      {c?.state === 'approved' ? (
        <SectionMessage appearance="warning" title="Override approved, requester not verified">
          <Text>{approvedText(c.endsAtMs === null ? '-' : formatClock(c.endsAtMs))}</Text>
          {c.samePerson ? <Text>{OVERRIDE_TEXT.demoSamePerson}</Text> : null}
        </SectionMessage>
      ) : null}
      {c && c.state !== 'approved' ? (
        <SectionMessage appearance="information" title="Override asked for">
          <Text>{OVERRIDE_TEXT.waiting}</Text>
        </SectionMessage>
      ) : null}
    </>
  );
}

type Review = Extract<OverrideReviewResponse, { kind: 'review' }>;

/** What a Jira admin reads and ticks before deciding (question 3). */
function Decide({
  r,
  tier,
  score,
  viewerIsAsker,
  busy,
  onApprove,
  onRefuse,
}: {
  r: Review;
  tier: Tier;
  score: number;
  viewerIsAsker: boolean;
  busy: string | null;
  onApprove: (ticks: { needConfirmed: boolean; knowsUnverified: boolean }) => void;
  onRefuse: () => void;
}) {
  const [need, setNeed] = useState(false);
  const [knows, setKnows] = useState(false);
  return (
    <Stack space="space.100">
      <Text as="strong">Reason given</Text>
      <Text>{r.reason ?? OVERRIDE_TEXT.reasonMissing}</Text>
      <Text>{riskLine(tier, score)}</Text>
      <Text>
        {r.ownerCheckAtMs === null
          ? 'No owner check counts as sent.'
          : `The owner check was sent ${formatTime(r.ownerCheckAtMs)}. What was tried is under Factors above.`}
      </Text>
      <Text>{r.ownerToldAtMs === null ? OVERRIDE_TEXT.ownerNotTold : OVERRIDE_TEXT.ownerTold}</Text>
      {r.managerMissing ? <Text>{OVERRIDE_TEXT.managerMissing}</Text> : null}
      <Text as="strong">This person, last 30 days</Text>
      {r.history === null ? <Text>{OVERRIDE_TEXT.historyUnknown}</Text> : null}
      {r.history?.length === 0 ? <Text>{OVERRIDE_TEXT.noHistory}</Text> : null}
      {r.history?.map((item) => (
        <Text key={`${item.kind}:${item.issueKey}:${item.atMs}`}>
          {historyText(item, formatTime)}
        </Text>
      ))}
      {r.onePerson ? <Text as="em">{OVERRIDE_TEXT.demoOffer}</Text> : null}
      <Checkbox
        name="overrideNeedConfirmed"
        label={
          r.onePerson && viewerIsAsker
            ? OVERRIDE_TEXT.needConfirmedDemo
            : OVERRIDE_TEXT.needConfirmed
        }
        isChecked={need}
        isDisabled={busy !== null || !r.canApprove.allowed}
        onChange={(e) => setNeed(checkedOf(e))}
      />
      <Checkbox
        name="overrideKnowsUnverified"
        label={OVERRIDE_TEXT.knowsUnverified}
        isChecked={knows}
        isDisabled={busy !== null || !r.canApprove.allowed}
        onChange={(e) => setKnows(checkedOf(e))}
      />
      {r.canApprove.reason ? <Text>{r.canApprove.reason}</Text> : null}
      <Inline space="space.100">
        <LoadingButton
          appearance="warning"
          isLoading={busy === 'approve'}
          isDisabled={busy !== null || !r.canApprove.allowed || !need || !knows}
          onClick={() => onApprove({ needConfirmed: need, knowsUnverified: knows })}
        >
          Approve this override
        </LoadingButton>
        {r.canRefuse ? (
          <LoadingButton
            isLoading={busy === 'refuse'}
            isDisabled={busy !== null}
            onClick={onRefuse}
          >
            Refuse
          </LoadingButton>
        ) : null}
      </Inline>
    </Stack>
  );
}

function ReviewLoader(p: {
  overrideId: string;
  tier: Tier;
  score: number;
  viewerIsAsker: boolean;
  busy: string | null;
  onApprove: (ticks: { needConfirmed: boolean; knowsUnverified: boolean }) => void;
  onRefuse: () => void;
}) {
  const [review, setReview] = useState<
    Loadable<Exclude<OverrideReviewResponse, { error: string }>>
  >({ state: 'loading' });
  const { overrideId } = p;
  const load = useCallback(() => {
    setReview({ state: 'loading' });
    call<OverrideReviewResponse>('getOverrideReview')
      .then((r) =>
        setReview(
          isFailure(r) ? { state: 'error', message: r.error } : { state: 'ready', value: r },
        ),
      )
      .catch((e: unknown) => setReview({ state: 'error', message: errorText(e) }));
    // Loaded again when another override takes this one's place.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [overrideId]);
  useEffect(load, [load]);

  if (review.state === 'loading') return <Spinner size="small" label="Loading the override" />;
  if (review.state === 'error') {
    return (
      <SectionMessage appearance="error" title="Countersign couldn't load the override">
        <Text>{review.message}</Text>
        <Button onClick={load}>Try again</Button>
      </SectionMessage>
    );
  }
  const v = review.value;
  if (v.kind === 'none') return <Text>{OVERRIDE_TEXT.decided}</Text>;
  if (v.kind === 'not_admin') return <Text>Only a Jira admin can approve or refuse it.</Text>;
  return <Decide {...p} r={v} />;
}

export function OverrideSection({
  o,
  check,
  readOnly,
  onChanged,
}: {
  o: OverridePanelView | null;
  check: { status: string; tier: Tier; score: number };
  readOnly: boolean;
  /** Reloads the panel, as Refresh does; resolves once the new state is shown. */
  onChanged: () => Promise<void>;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [result, setResult] = useState<ActionResponse | null>(null);
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');

  const act = async (key: string, fn: string, payload: object) => {
    setBusy(key);
    setResult(null);
    try {
      const r = await call<ActionResponse>(fn, payload);
      setResult(r);
      if (!isFailure(r) && r.ok && key === 'ask') {
        setOpen(false);
        setReason('');
      }
    } catch (e) {
      setResult({ error: errorText(e) });
    }
    // Busy until the panel shows the new state, so an answered review can't be used again.
    await onChanged();
    setBusy(null);
  };

  if (o === null) {
    return (
      <Stack space="space.100">
        <Heading as="h3" size="small">
          {OVERRIDE_TEXT.heading}
        </Heading>
        <SectionMessage appearance="error">
          <Text>Countersign couldn't read this request's overrides. Refresh the panel.</Text>
        </SectionMessage>
      </Stack>
    );
  }
  const c = o.current;
  const canAskHere = check.status === 'open' && !readOnly;
  if (!o.show || (!c && !canAskHere)) return null;
  const length = reason.trim().length;

  return (
    <Stack space="space.100">
      <Heading as="h3" size="small">
        {OVERRIDE_TEXT.heading}
      </Heading>
      {!c ? (
        <>
          <Text>{OVERRIDE_TEXT.intro}</Text>
          {o.ended ? <Text>{o.ended}</Text> : null}
          {o.count > 0 ? <Text>{`${o.count} of ${o.max} overrides used.`}</Text> : null}
          {o.onePerson ? <Text as="em">{OVERRIDE_TEXT.demoOffer}</Text> : null}
          {open && o.ask.allowed ? (
            <>
              <Label labelFor="countersign-override-reason">{OVERRIDE_TEXT.reasonLabel}</Label>
              <TextArea
                id="countersign-override-reason"
                name="overrideReason"
                value={reason}
                maxLength={OVERRIDE_REASON_MAX}
                onChange={(e) => setReason(textOf(e))}
              />
              <Text>{OVERRIDE_TEXT.reasonHint}</Text>
              <Inline space="space.100">
                <LoadingButton
                  appearance="warning"
                  isLoading={busy === 'ask'}
                  isDisabled={
                    busy !== null || length < OVERRIDE_REASON_MIN || length > OVERRIDE_REASON_MAX
                  }
                  onClick={() => void act('ask', 'askOverride', { reason })}
                >
                  {OVERRIDE_TEXT.askButton}
                </LoadingButton>
                <Button appearance="subtle" onClick={() => setOpen(false)}>
                  Cancel
                </Button>
              </Inline>
            </>
          ) : (
            <Inline space="space.100" alignBlock="center">
              <Button isDisabled={!o.ask.allowed || busy !== null} onClick={() => setOpen(true)}>
                {`${OVERRIDE_TEXT.askButton}...`}
              </Button>
              {o.ask.reason ? <Text>{o.ask.reason}</Text> : null}
            </Inline>
          )}
        </>
      ) : (
        <>
          <Inline space="space.100" alignBlock="center">
            <Text>Asked for by</Text>
            {c.askedByAccountId ? <User accountId={c.askedByAccountId} /> : <Text>an agent</Text>}
            <Text>{`at ${formatTime(c.askedAtMs)}.`}</Text>
          </Inline>
          {c.state === 'approved' ? (
            <Inline space="space.100" alignBlock="center">
              <Text>Approved by</Text>
              {c.decidedByAccountId ? (
                <User accountId={c.decidedByAccountId} />
              ) : (
                <Text>a Jira admin</Text>
              )}
              <Text>{c.endsAtMs === null ? '' : `until ${formatClock(c.endsAtMs)}.`}</Text>
            </Inline>
          ) : c.endsAtMs !== null ? (
            <Text>{`It can be approved until ${formatClock(c.endsAtMs)}.`}</Text>
          ) : null}
          {c.state === 'approving' ? <Text>{OVERRIDE_TEXT.approving}</Text> : null}
          {(c.state === 'asked' || c.state === 'approving') && !readOnly ? (
            <ReviewLoader
              overrideId={c.id}
              tier={check.tier}
              score={check.score}
              viewerIsAsker={c.viewerIsAsker}
              busy={busy}
              onApprove={(ticks) =>
                void act('approve', 'approveOverride', { overrideId: c.id, ...ticks })
              }
              onRefuse={() => void act('refuse', 'refuseOverride', { overrideId: c.id })}
            />
          ) : null}
          <Inline space="space.100" alignBlock="center">
            <LoadingButton
              appearance="subtle"
              isLoading={busy === 'withdraw'}
              isDisabled={busy !== null}
              onClick={() => void act('withdraw', 'withdrawOverride', { overrideId: c.id })}
            >
              Withdraw this override
            </LoadingButton>
            {c.viewerIsAsker ? null : <Text>{OVERRIDE_TEXT.notWithdrawable}</Text>}
          </Inline>
        </>
      )}
      {result ? (
        <SectionMessage appearance={isFailure(result) ? 'error' : result.tone}>
          <Text>{isFailure(result) ? result.error : result.message}</Text>
        </SectionMessage>
      ) : null}
    </Stack>
  );
}
