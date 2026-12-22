// Portal request panel (module owner-check). Shown only on Countersign's confirmation requests
// (display condition on the countersign-confirmation issue property, D4). Only the stored
// subject ever sees a code (D3); anyone else sees "Waiting for the owner to respond".
// The same panel shows a manager approval (step 4, D34) to its approver only.
import React, { useCallback, useEffect, useState } from 'react';
import ForgeReconciler, {
  Button,
  Checkbox,
  Heading,
  Inline,
  LoadingButton,
  SectionMessage,
  Spinner,
  Stack,
  Text,
} from '@forge/react';
import { call, errorText, formatClock, type Loadable } from './shared/call';
import { approvalViewText } from '../core/approval';
import {
  isFailure,
  type ActionResponse,
  type ApprovalViewData,
  type CodeResponse,
  type OwnerViewResponse,
} from '../forge/contracts';

type PortalViewData = Exclude<OwnerViewResponse, { error: string }>;
type Busy = 'confirm' | 'deny' | 'newCode' | null;

function checkedOf(e: unknown): boolean {
  return (e as { target?: { checked?: unknown } } | null)?.target?.checked === true;
}

/**
 * The approver's side of a manager approval (D34) or a teammate vouch (D60). The server checks
 * every rule again.
 */
function Approval({ v, onChanged }: { v: ApprovalViewData; onChanged: () => void }) {
  const [spoke, setSpoke] = useState(false);
  const [asked, setAsked] = useState(false);
  const [busy, setBusy] = useState<'approve' | 'reject' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [answered, setAnswered] = useState<'done_approved' | 'done_rejected' | null>(null);

  const answer = async (kind: 'approve' | 'reject') => {
    setBusy(kind);
    setError(null);
    try {
      const r = await call<ActionResponse>(
        kind,
        kind === 'approve' ? { spokeDirectly: spoke, subjectAsked: asked } : {},
      );
      if (isFailure(r)) setError(r.error);
      else if (!r.ok) setError(r.message);
      else setAnswered(kind === 'approve' ? 'done_approved' : 'done_rejected');
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
      onChanged();
    }
  };

  const view = answered ?? v.view;
  if (view === 'done_approved' || view === 'done_rejected') {
    return (
      <SectionMessage appearance="success">
        <Text>{approvalViewText(view, true, v.type)}</Text>
      </SectionMessage>
    );
  }
  if (view !== 'approve' || !v.question) {
    return <Text>{approvalViewText(view, v.requestKey !== null, v.type)}</Text>;
  }
  const q = v.question;
  return (
    <Stack space="space.150">
      <Heading as="h3" size="small">
        {q.heading}
      </Heading>
      <Text>{q.body}</Text>
      <Checkbox
        name="spokeDirectly"
        label={q.spokeDirectly}
        isChecked={spoke}
        isDisabled={busy !== null}
        onChange={(e) => setSpoke(checkedOf(e))}
      />
      <Checkbox
        name="subjectAsked"
        label={q.subjectAsked}
        isChecked={asked}
        isDisabled={busy !== null}
        onChange={(e) => setAsked(checkedOf(e))}
      />
      {v.expiresAtMs ? (
        <Text>{`This approval expires at ${formatClock(v.expiresAtMs)}.`}</Text>
      ) : null}
      {error ? (
        <SectionMessage appearance="error">
          <Text>{error}</Text>
        </SectionMessage>
      ) : null}
      <Inline space="space.100">
        <LoadingButton
          appearance="primary"
          isLoading={busy === 'approve'}
          isDisabled={busy !== null || !spoke || !asked}
          onClick={() => answer('approve')}
        >
          Approve
        </LoadingButton>
        <LoadingButton
          appearance="danger"
          isLoading={busy === 'reject'}
          isDisabled={busy !== null}
          onClick={() => answer('reject')}
        >
          Reject: they didn't ask for this
        </LoadingButton>
      </Inline>
    </Stack>
  );
}

function spaced(code: string): string {
  return `${code.slice(0, 3)} ${code.slice(3)}`;
}

function OwnerCheck() {
  const [view, setView] = useState<Loadable<PortalViewData>>({ state: 'loading' });
  const [code, setCode] = useState<{ code: string; expiresAtMs: number } | null>(null);
  const [busy, setBusy] = useState<Busy>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [denied, setDenied] = useState(false);

  const load = useCallback(() => {
    call<OwnerViewResponse>('getOwnerView')
      .then((r) =>
        setView(isFailure(r) ? { state: 'error', message: r.error } : { state: 'ready', value: r }),
      )
      .catch((e: unknown) => setView({ state: 'error', message: errorText(e) }));
  }, []);

  useEffect(load, [load]);

  const getCode = async (functionKey: 'confirm' | 'getNewCode') => {
    setBusy(functionKey === 'confirm' ? 'confirm' : 'newCode');
    setActionError(null);
    try {
      const r = await call<CodeResponse>(functionKey);
      if (isFailure(r)) setActionError(r.error);
      else setCode(r);
    } catch (e) {
      setActionError(errorText(e));
    } finally {
      setBusy(null);
      load();
    }
  };

  const deny = async () => {
    setBusy('deny');
    setActionError(null);
    try {
      const r = await call<ActionResponse>('deny');
      if (isFailure(r)) setActionError(r.error);
      else {
        setDenied(true);
        setCode(null);
      }
    } catch (e) {
      setActionError(errorText(e));
    } finally {
      setBusy(null);
      load();
    }
  };

  if (view.state === 'loading') return <Spinner size="small" label="Loading" />;
  if (view.state === 'error') {
    return (
      <SectionMessage appearance="error" title="Countersign couldn't load this check">
        <Text>{view.message}</Text>
        <Button onClick={load}>Try again</Button>
      </SectionMessage>
    );
  }

  if (view.value.kind === 'approval') return <Approval v={view.value} onChanged={load} />;
  const v = view.value;
  const errorBox = actionError ? (
    <SectionMessage appearance="error">
      <Text>{actionError}</Text>
    </SectionMessage>
  ) : null;

  if ((denied || v.view === 'done_denied') && v.override === 'used') {
    return (
      <SectionMessage appearance="warning" title="Thanks for telling us. Contact your IT team now.">
        <Text>
          The help desk had already acted on this request without your answer. Security has been
          told, and nothing more can be done on it.
        </Text>
      </SectionMessage>
    );
  }
  if (denied || v.view === 'done_denied') {
    return (
      <SectionMessage appearance="success" title="Thanks, we've stopped this request.">
        <Text>
          The help desk can't complete it. If you're worried about your account, contact your IT
          team.
        </Text>
      </SectionMessage>
    );
  }

  const denyButton = v.actions.canDeny ? (
    <LoadingButton
      appearance="danger"
      isLoading={busy === 'deny'}
      isDisabled={busy !== null}
      onClick={deny}
    >
      This wasn't me
    </LoadingButton>
  ) : null;

  // D90: an override was asked for, so the owner can still say no after the owner check is over.
  const lateDeny =
    v.actions.canDeny && v.override ? (
      <Stack space="space.100">
        <Text>
          {v.override === 'used'
            ? "The help desk acted on this request without your answer. If you didn't ask for it, tell us now."
            : "The help desk may act on this request without your answer. If you didn't ask for it, tell us."}
        </Text>
        {errorBox}
        <Inline space="space.100">{denyButton}</Inline>
      </Stack>
    ) : null;

  if (code && v.view === 'code_issued') {
    return (
      <Stack space="space.150">
        <Text>Read this code to the help desk agent who is on the phone with you:</Text>
        <Heading as="h2" size="xlarge">
          {spaced(code.code)}
        </Heading>
        <Text>{`It works once and expires at ${formatClock(code.expiresAtMs)} (10 minutes).`}</Text>
        <Text>
          Only read it to the help desk if you contacted them yourself. Never give it to anyone who
          calls you.
        </Text>
        {errorBox}
        <Inline space="space.100">{denyButton}</Inline>
      </Stack>
    );
  }

  switch (v.view) {
    case 'none':
      return <Text>This request has no active Countersign check.</Text>;
    case 'waiting':
      return <Text>Waiting for the owner to respond.</Text>;
    case 'closed':
      return (
        <Stack space="space.150">
          <Text>This check is closed.</Text>
          {lateDeny}
        </Stack>
      );
    case 'ask':
      return (
        <Stack space="space.150">
          <Heading as="h3" size="small">
            Did you ask for this?
          </Heading>
          <Text>
            {`Someone asked the help desk to ${v.action ?? 'make a sensitive change for you'}` +
              `${v.requestKey ? ` (request ${v.requestKey})` : ''}. If you are on the phone with the help desk right now, ` +
              'choose Yes and read them the code. If you are not, choose "This wasn\'t me".'}
          </Text>
          {errorBox}
          <Inline space="space.100">
            <LoadingButton
              appearance="primary"
              isLoading={busy === 'confirm'}
              isDisabled={busy !== null}
              onClick={() => getCode('confirm')}
            >
              Yes, it was me
            </LoadingButton>
            {denyButton}
          </Inline>
        </Stack>
      );
    case 'code_issued':
    case 'code_expired':
      return (
        <Stack space="space.150">
          <Text>
            {v.view === 'code_expired'
              ? 'Your code has expired.'
              : 'You were already shown a code. If you no longer have it, get a new one.'}
          </Text>
          <Text>{`New codes left: ${v.codesLeft}.`}</Text>
          {errorBox}
          <Inline space="space.100">
            {v.actions.canGetNewCode ? (
              <LoadingButton
                appearance="primary"
                isLoading={busy === 'newCode'}
                isDisabled={busy !== null}
                onClick={() => getCode('getNewCode')}
              >
                Get a new code
              </LoadingButton>
            ) : null}
            {denyButton}
          </Inline>
        </Stack>
      );
    case 'done_confirmed':
      return (
        <Stack space="space.150">
          <SectionMessage appearance="success" title="Thanks, you're verified.">
            <Text>The help desk can continue with your request.</Text>
          </SectionMessage>
          {lateDeny}
        </Stack>
      );
    case 'locked':
      return (
        <Stack space="space.150">
          <SectionMessage appearance="warning" title="This check is locked">
            <Text>
              Too many wrong codes were entered. If you didn't ask the help desk for anything,
              contact your IT team.
            </Text>
          </SectionMessage>
          {lateDeny}
        </Stack>
      );
    case 'expired':
      return (
        <Stack space="space.150">
          <Text>This check has expired. The help desk can send a new one if needed.</Text>
          {lateDeny}
        </Stack>
      );
    case 'void':
      return (
        <Stack space="space.150">
          <Text>This check was cancelled. No code is needed.</Text>
          {lateDeny}
        </Stack>
      );
  }
}

ForgeReconciler.render(
  <React.StrictMode>
    <OwnerCheck />
  </React.StrictMode>,
);
