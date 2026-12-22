// Setup (module setup, Countersign's Configure page): the status, which request types are
// sensitive and their category, the confirmation request type, the mode and the other settings,
// the directory, and the demo data. The resolver checks on the server that the caller is a Jira admin.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import ForgeReconciler, {
  Box,
  Button,
  Checkbox,
  DynamicTable,
  Heading,
  Inline,
  Label,
  Link,
  LoadingButton,
  Lozenge,
  Modal,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  ModalTransition,
  RadioGroup,
  SectionMessage,
  Select,
  Spinner,
  Stack,
  Text,
  TextArea,
  Textfield,
  User,
  UserPicker,
  useProductContext,
} from '@forge/react';
import { call, errorText, formatTime, type Loadable } from './shared/call';
import { adminPagePaths, LEDGER_EXPORT_PAGE_NAME } from '../core/adminPages';
import {
  isFailure,
  type ActionResponse,
  type AdminDesk,
  type DemoStatusResponse,
  type DirectoryResponse,
  type ImportResponse,
  type ImportStatusResponse,
  type ImportStatusView,
  type MissingType,
  type PreviewResponse,
  type PrivacyStatusResponse,
  type RetentionPreviewResponse,
  type RetentionStatusResponse,
  type SaveResponse,
  type SetupData,
  type SetupResponse,
  type StatusData,
  type StatusResponse,
} from '../forge/contracts';
import {
  BASELINE_PENDING_MESSAGE,
  importAcceptedText,
  importErrorLines,
} from '../core/directoryText';
import { DEMO_TEXT, SCENARIO_KEYS } from '../core/demoData';
import { DEMO_HISTORY_TEXT } from '../core/demoHistory';
import {
  enforceWarningText,
  MAX_LOCKDOWN_HOURS,
  MAX_RETENTION_DAYS,
  MIN_RETENTION_DAYS,
  type Policy,
} from '../core/policy';
import {
  CONFIRMATION_MISSING_TEXT,
  EMPTY_DIRECTORY_TEXT,
  EMPTY_DIRECTORY_TITLE,
  enforceSwitchLines,
  GATE_UNSEEN_TEXT,
  GATE_UNSEEN_TITLE,
  gateSeenText,
  MISSING_TYPES_TEXT,
  MISSING_TYPES_TITLE,
  RESET_ORDER_TEXT,
  RESET_ORDER_TITLE,
  OVERRIDES_LABEL,
  OVERRIDES_TEXT,
  OVERRIDES_TITLE,
  RUNBOOK_AUTOMATION,
  RUNBOOK_GATE,
  RUNBOOK_INTRO,
  RUNBOOK_STEPS,
  RUNBOOK_TITLE,
  SETUP_INTRO,
  showEmptyDirectoryWarning,
  SKIPPED_TRANSITIONS_TEXT,
  SKIPPED_TRANSITIONS_TITLE,
  UNINSTALL_TEXT,
  UNINSTALL_TITLE,
  UNREADABLE_TYPES_TEXT,
  UNREADABLE_TYPES_TITLE,
} from '../core/setupText';
import { MAX_PROOF_HOURS, MIN_PROOF_HOURS } from '../core/proofLife';
import {
  noBypassesText,
  SWEEP_PART_LABELS,
  sweepPartState,
  sweepPartStateText,
  sweepWarning,
} from '../core/sweepParts';
import { CATEGORIES, CATEGORY_LABELS, type Category, type Mode } from '../core/types';

interface Option {
  label: string;
  value: string;
}

const NOT_SENSITIVE = 'none';
const CATEGORY_OPTIONS: Option[] = [
  { label: 'Not sensitive', value: NOT_SENSITIVE },
  ...CATEGORIES.map((c) => ({ label: CATEGORY_LABELS[c], value: c })),
];

type Message = { tone: 'success' | 'information' | 'warning' | 'error'; text: string } | null;

/**
 * D43: sensitive requests completed without passing Countersign, found by the hourly sweep.
 * Each one means a transition to Done that the condition doesn't guard.
 */
function Bypasses({ bypasses, sweep }: Pick<StatusData, 'bypasses' | 'sweep'>) {
  if (bypasses === null) {
    return (
      <Text>The list of requests completed without passing Countersign couldn't be read.</Text>
    );
  }
  if (bypasses.length === 0) {
    if (sweep === null) return <Text>When completed requests were last checked is unknown.</Text>;
    const run = sweep.find((v) => v.part === 'bypasses')?.run ?? null;
    return <Text>{noBypassesText(run, formatTime)}</Text>;
  }
  return (
    <SectionMessage appearance="error" title="Requests completed without passing Countersign">
      <Text>
        These reached a Done status while their identity check was unfinished. Add the Countersign
        condition to every transition into a Done status in these workflows.
      </Text>
      {bypasses.map((b, i) => (
        <Text key={`${b.issueKey ?? 'unknown'}-${i}`}>
          {b.issueKey ? <Link href={`/browse/${b.issueKey}`}>{b.issueKey}</Link> : 'A request'}
          {` reached ${b.statusName ?? 'Done'} with the check ${b.checkStatus ?? 'unfinished'} (found ${formatTime(b.atMs)}).`}
        </Text>
      ))}
    </SectionMessage>
  );
}

/** D83 (audit C8): when each part of the hourly sweep last ran, with a warning when one is stuck. */
function HourlyChecks({ sweep }: { sweep: StatusData['sweep'] }) {
  const [open, setOpen] = useState(false);
  if (sweep === null) return <Text>The hourly checks' times couldn't be read.</Text>;
  const now = Date.now();
  const warning = sweepWarning(sweep, now);
  return (
    <Stack space="space.100">
      {warning ? (
        <SectionMessage appearance="warning" title="Hourly checks need attention">
          <Text>{warning}</Text>
        </SectionMessage>
      ) : (
        <Text>
          {sweep.some((v) => v.run)
            ? 'Hourly checks: all running.'
            : 'Hourly checks: not run yet. They run every hour.'}
        </Text>
      )}
      <Inline>
        <Button appearance="subtle" onClick={() => setOpen(!open)}>
          {open ? 'Hide the hourly checks' : 'Show when each last ran'}
        </Button>
      </Inline>
      {open ? (
        <DynamicTable
          head={{
            cells: [
              { key: 'part', content: 'Hourly check' },
              { key: 'ran', content: 'Last ran' },
              { key: 'state', content: 'State' },
            ],
          }}
          rows={sweep.map((v) => {
            const state = sweepPartState(v, now);
            return {
              key: v.part,
              cells: [
                { key: 'part', content: <Text>{SWEEP_PART_LABELS[v.part]}</Text> },
                { key: 'ran', content: <Text>{v.run ? formatTime(v.run.atMs) : '-'}</Text> },
                {
                  key: 'state',
                  content: (
                    <Lozenge
                      appearance={
                        state === 'ok'
                          ? 'success'
                          : state === 'failed' || state === 'late'
                            ? 'removed'
                            : 'default'
                      }
                    >
                      {sweepPartStateText(state)}
                    </Lozenge>
                  ),
                },
              ],
            };
          })}
        />
      ) : null}
    </Stack>
  );
}

/** A request type's name as the page lists it, or its id when Jira doesn't show it. */
function typeName(desks: readonly AdminDesk[], id: string): string {
  for (const d of desks) {
    const t = d.requestTypes.find((r) => r.id === id);
    if (t) return `${t.name} (${d.projectKey})`;
  }
  return `Request type ${id}`;
}

/** D83 (audit C10): when the verified gate last asked about each sensitive type. */
function GateSeen({
  gateSeen,
  desks,
}: {
  gateSeen: StatusData['gateSeen'];
  desks: readonly AdminDesk[];
}) {
  if (gateSeen === null) return <Text>When the gate was last seen couldn't be read.</Text>;
  const rows = Object.entries(gateSeen).map(([id, seenAtMs]) => ({
    name: typeName(desks, id),
    seenAtMs,
  }));
  const unseen = rows.filter((r) => r.seenAtMs === null);
  return (
    <Stack space="space.050">
      {rows
        .filter((r) => r.seenAtMs !== null)
        .map((r) => (
          <Text key={r.name}>{gateSeenText(r, formatTime)}</Text>
        ))}
      {unseen.length > 0 ? (
        <SectionMessage appearance="warning" title={GATE_UNSEEN_TITLE}>
          {unseen.map((r) => (
            <Text key={r.name}>{gateSeenText(r, formatTime)}</Text>
          ))}
          <Text>{GATE_UNSEEN_TEXT}</Text>
        </SectionMessage>
      ) : null}
    </Stack>
  );
}

/** D77: exports moved to their own page, the Apps sidebar item in Jira admin settings. */
function LedgerExportPointer() {
  const paths = adminPagePaths(useProductContext()?.environmentId);
  return (
    <Text>
      {'Exports are on the '}
      {paths ? (
        <Link href={paths.ledgerExport}>{LEDGER_EXPORT_PAGE_NAME}</Link>
      ) : (
        LEDGER_EXPORT_PAGE_NAME
      )}
      {' (Jira admin settings, Apps).'}
    </Text>
  );
}

function Status({ setup }: { setup: SetupData }) {
  const [busy, setBusy] = useState<'upgrade' | 'refresh' | null>(null);
  const [message, setMessage] = useState<Message>(null);
  const [status, setStatus] = useState<StatusData>({
    db: setup.db,
    codeKeyPresent: setup.codeKeyPresent,
    backfill: setup.backfill,
    bypasses: setup.bypasses,
    directoryEmpty: setup.directoryEmpty,
    sweep: setup.sweep,
    gateSeen: setup.gateSeen,
  });

  // Re-reads the whole section (database, code key, backfill, directory, bypasses). The rest of the page,
  // including unsaved settings, is left as it is.
  const refresh = async () => {
    setBusy('refresh');
    setMessage(null);
    try {
      const r = await call<StatusResponse>('getStatus');
      if (isFailure(r)) setMessage({ tone: 'error', text: `Status couldn't refresh: ${r.error}` });
      else setStatus(r);
    } catch (e) {
      setMessage({ tone: 'error', text: `Status couldn't refresh: ${errorText(e)}` });
    } finally {
      setBusy(null);
    }
  };

  const upgrade = async () => {
    setBusy('upgrade');
    try {
      const r = await call<ActionResponse>('runMigrationsNow');
      setMessage(
        isFailure(r) ? { tone: 'error', text: r.error } : { tone: r.tone, text: r.message },
      );
    } catch (e) {
      setMessage({ tone: 'error', text: errorText(e) });
    } finally {
      setBusy(null);
    }
  };

  const { db, backfill } = status;
  return (
    <Stack space="space.100">
      <Inline space="space.100" alignBlock="center" spread="space-between">
        <Heading as="h2" size="medium">
          Status
        </Heading>
        <LoadingButton
          appearance="subtle"
          isLoading={busy === 'refresh'}
          isDisabled={busy !== null}
          onClick={refresh}
        >
          Refresh
        </LoadingButton>
      </Inline>
      <Inline space="space.100" alignBlock="center">
        <Text>Database:</Text>
        <Lozenge appearance={db.upToDate ? 'success' : 'moved'}>
          {db.upToDate ? 'Up to date' : 'Upgrade pending'}
        </Lozenge>
        {!db.upToDate ? (
          <LoadingButton
            isLoading={busy === 'upgrade'}
            isDisabled={busy !== null}
            onClick={upgrade}
          >
            Run upgrade now
          </LoadingButton>
        ) : null}
      </Inline>
      {db.error ? <Text>{`Database status could not be read: ${db.error}`}</Text> : null}
      <Inline space="space.100" alignBlock="center">
        <Text>Code key:</Text>
        <Lozenge appearance={status.codeKeyPresent ? 'success' : 'removed'}>
          {status.codeKeyPresent ? 'Set' : 'Missing'}
        </Lozenge>
        {!status.codeKeyPresent ? (
          <Text>
            Owner checks can't send codes until the app's encrypted COUNTERSIGN_CODE_KEY variable is
            set.
          </Text>
        ) : null}
      </Inline>
      <Text>
        {backfill
          ? `Classification of open requests: ${backfill.done ? 'finished' : 'running'}; ${backfill.classified} requests read, ${backfill.scored} scored.${backfill.lastError ? ` Last problem: ${backfill.lastError}` : ''}`
          : 'Classification of open requests: not run yet. It runs after the first save.'}
      </Text>
      {showEmptyDirectoryWarning({
        mode: setup.policy.mode,
        directoryEmpty: status.directoryEmpty,
      }) ? (
        <SectionMessage appearance="warning" title={EMPTY_DIRECTORY_TITLE}>
          <Text>{EMPTY_DIRECTORY_TEXT}</Text>
        </SectionMessage>
      ) : null}
      <GateSeen gateSeen={status.gateSeen} desks={setup.desks} />
      <Bypasses bypasses={status.bypasses} sweep={status.sweep} />
      <HourlyChecks sweep={status.sweep} />
      <Text>
        The ledger and Verify chain are on the Countersign dashboard (Apps menu, Countersign), on
        the Ledger tab.
      </Text>
      <LedgerExportPointer />
      <SectionMessage appearance="information" title={UNINSTALL_TITLE}>
        <Text>{UNINSTALL_TEXT}</Text>
      </SectionMessage>
      {message ? (
        <SectionMessage appearance={message.tone}>
          <Text>{message.text}</Text>
        </SectionMessage>
      ) : null}
    </Stack>
  );
}

function DeskTable({
  desk,
  policy,
  onChange,
}: {
  desk: AdminDesk;
  policy: Policy;
  onChange: (typeId: string, category: Category | null) => void;
}) {
  return (
    <Stack space="space.100">
      <Heading as="h3" size="small">
        {`${desk.projectName} (${desk.projectKey})`}
      </Heading>
      <DynamicTable
        head={{
          cells: [
            { key: 'type', content: 'Request type' },
            { key: 'category', content: 'Sensitive category' },
          ],
        }}
        rows={desk.requestTypes.map((t) => {
          const current = policy.mappings[t.id]?.category ?? NOT_SENSITIVE;
          const isConfirmation = policy.confirmation?.requestTypeId === t.id;
          return {
            key: t.id,
            cells: [
              {
                key: 'type',
                content: (
                  <Inline space="space.050" alignBlock="center">
                    <Text>{t.name}</Text>
                    {t.hidden ? <Lozenge>Hidden from portal</Lozenge> : null}
                    {isConfirmation ? <Lozenge appearance="new">Confirmation type</Lozenge> : null}
                  </Inline>
                ),
              },
              {
                key: 'category',
                content: (
                  <Select
                    inputId={`category-${t.id}`}
                    options={CATEGORY_OPTIONS}
                    value={CATEGORY_OPTIONS.find((o) => o.value === current)}
                    isDisabled={isConfirmation}
                    onChange={(o: Option | null) =>
                      onChange(t.id, o && o.value !== NOT_SENSITIVE ? (o.value as Category) : null)
                    }
                  />
                ),
              },
            ],
          };
        })}
        emptyView={
          <Text>
            {desk.readable
              ? 'This service project has no request types.'
              : "This service project's request types couldn't be read. Reload the page to try again."}
          </Text>
        }
      />
    </Stack>
  );
}

/** What the gate can't see, and where the reset has to happen (audit C4, C39; D79). */
function GateLimits() {
  return (
    <Stack space="space.100">
      <SectionMessage appearance="warning" title={SKIPPED_TRANSITIONS_TITLE}>
        {SKIPPED_TRANSITIONS_TEXT.map((t) => (
          <Text key={t}>{t}</Text>
        ))}
      </SectionMessage>
      <SectionMessage appearance="warning" title={RESET_ORDER_TITLE}>
        {RESET_ORDER_TEXT.map((t) => (
          <Text key={t}>{t}</Text>
        ))}
      </SectionMessage>
      <Heading as="h3" size="small">
        {RUNBOOK_TITLE}
      </Heading>
      <Text>{RUNBOOK_INTRO}</Text>
      {RUNBOOK_STEPS.map((t, i) => (
        <Text key={t}>{`Step ${i + 1}. ${t}`}</Text>
      ))}
      <Text>{RUNBOOK_AUTOMATION}</Text>
      <Text>{RUNBOOK_GATE}</Text>
    </Stack>
  );
}

/**
 * Audit C33: sensitive types Jira doesn't show. A type that is gone can be removed; one whose desk
 * didn't answer just now is only listed, so a brief failure never invites a removal.
 */
function MissingTypes({
  types,
  onRemove,
}: {
  types: readonly MissingType[];
  onRemove: (typeId: string) => void;
}) {
  const gone = types.filter((t) => t.reason === 'gone');
  const unreadable = types.filter((t) => t.reason === 'unreadable');
  const name = (t: MissingType) =>
    `Request type ${t.requestTypeId}: ${CATEGORY_LABELS[t.category]}`;
  return (
    <>
      {gone.length > 0 ? (
        <SectionMessage appearance="warning" title={MISSING_TYPES_TITLE}>
          <Text>{MISSING_TYPES_TEXT}</Text>
          {gone.map((t) => (
            <Inline key={t.requestTypeId} space="space.100" alignBlock="center">
              <Text>{name(t)}</Text>
              <Button onClick={() => onRemove(t.requestTypeId)}>Remove</Button>
            </Inline>
          ))}
        </SectionMessage>
      ) : null}
      {unreadable.length > 0 ? (
        <SectionMessage appearance="information" title={UNREADABLE_TYPES_TITLE}>
          <Text>{UNREADABLE_TYPES_TEXT}</Text>
          {unreadable.map((t) => (
            <Text key={t.requestTypeId}>{name(t)}</Text>
          ))}
        </SectionMessage>
      ) : null}
    </>
  );
}

const NONE = '__none__';

/**
 * Step 6: where Countersign opens a security request when a check is denied. "None" turns that
 * step off; the rest of the response (flag, priority, internal note) still runs.
 */
function SecurityDestination({
  projects,
  value,
  onChange,
}: {
  projects: SetupData['securityProjects'];
  value: Policy['securityDestination'];
  onChange: (next: Policy['securityDestination']) => void;
}) {
  const projectOptions: Option[] = [
    { label: 'None', value: NONE },
    ...projects.map((p) => ({ label: `${p.name} (${p.key})`, value: p.id })),
  ];
  const project = value ? projects.find((p) => p.id === value.projectId) : undefined;
  const typeOptions: Option[] = (project?.issueTypes ?? []).map((t) => ({
    label: t.name,
    value: t.id,
  }));
  return (
    <Stack space="space.100">
      <Heading as="h2" size="medium">
        Security destination
      </Heading>
      <Text>
        When a check is denied, Countersign flags the request, raises its priority, adds an internal
        note and opens one security request here, as the app. The security request names the request
        key, how it was reported, the tier and the time; never the person or their number. Choose
        None to skip it.
      </Text>
      <Label labelFor="security-project">Project</Label>
      <Select
        inputId="security-project"
        options={projectOptions}
        value={projectOptions.find((o) => o.value === (value?.projectId ?? NONE)) ?? null}
        placeholder={projects.length === 0 ? 'No projects found' : 'Choose a project'}
        onChange={(o: Option | null) => {
          const next = o && o.value !== NONE ? projects.find((p) => p.id === o.value) : undefined;
          const first = next?.issueTypes[0];
          onChange(next && first ? { projectId: next.id, issueTypeId: first.id } : null);
        }}
      />
      {project ? (
        <>
          <Label labelFor="security-issue-type">Issue type</Label>
          <Select
            inputId="security-issue-type"
            options={typeOptions}
            value={typeOptions.find((o) => o.value === value?.issueTypeId) ?? null}
            onChange={(o: Option | null) =>
              onChange(o ? { projectId: project.id, issueTypeId: o.value } : null)
            }
          />
        </>
      ) : value ? (
        <Text>The chosen project is no longer visible to you. Choose another, or None.</Text>
      ) : null}
    </Stack>
  );
}

function Settings({ setup, onSaved }: { setup: SetupData; onSaved: (p: Policy) => void }) {
  const [draft, setDraft] = useState<Policy>(setup.policy);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<Message>(null);
  const [confirm, setConfirm] = useState<{ title: string; lines: string[] } | null>(null);
  const [windowText, setWindowText] = useState(String(setup.policy.ownerResponseMinutes));
  const [proofText, setProofText] = useState(String(setup.policy.proofHours));
  const [hoursText, setHoursText] = useState(String(setup.policy.lockdown.hours));
  const [daysText, setDaysText] = useState(String(setup.policy.retention.days));
  const [retentionConfirm, setRetentionConfirm] = useState<string | null>(null);
  // An empty or non-numeric entry is sent as-is (NaN becomes null), so the server refuses it.
  const outgoing = (): Policy => ({
    ...draft,
    ownerResponseMinutes: Number(windowText),
    // Blank is not 0: the server refuses it.
    proofHours: proofText.trim() === '' ? Number.NaN : Number(proofText),
    lockdown: { enabled: draft.lockdown.enabled, hours: Number(hoursText) },
    retention: { enabled: draft.retention.enabled, days: Number(daysText) },
  });

  const deskFor = (typeId: string) =>
    setup.desks.find((d) => d.requestTypes.some((t) => t.id === typeId));

  const setCategory = (typeId: string, category: Category | null) => {
    const desk = deskFor(typeId);
    // A type Jira doesn't show can only be removed.
    if (!desk && category) return;
    const mappings = Object.fromEntries(
      Object.entries(draft.mappings).filter(([id]) => id !== typeId),
    );
    if (desk && category) {
      mappings[typeId] = {
        requestTypeId: typeId,
        serviceDeskId: desk.id,
        projectId: desk.projectId,
        category,
      };
    }
    setDraft({ ...draft, mappings });
  };

  const missing = setup.missingTypes.filter((m) => draft.mappings[m.requestTypeId]);
  const confirmationMissing = !!draft.confirmation && !deskFor(draft.confirmation.requestTypeId);
  const hiddenOptions: Option[] = setup.desks.flatMap((d) =>
    d.requestTypes
      .filter((t) => t.hidden)
      .map((t) => ({ label: `${d.projectKey}: ${t.name}`, value: t.id })),
  );
  const zoneOptions: Option[] = setup.timeZones.map((z) => ({ label: z, value: z }));

  const save = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const r = await call<SaveResponse>('savePolicy', { policy: outgoing() });
      if (isFailure(r)) setMessage({ tone: 'error', text: r.error });
      else {
        setDraft(r.policy);
        setWindowText(String(r.policy.ownerResponseMinutes));
        setProofText(String(r.policy.proofHours));
        setHoursText(String(r.policy.lockdown.hours));
        setDaysText(String(r.policy.retention.days));
        setMessage({ tone: 'success', text: r.message });
        onSaved(r.policy);
      }
    } catch (e) {
      setMessage({ tone: 'error', text: errorText(e) });
    } finally {
      setBusy(false);
      setConfirm(null);
    }
  };

  const tryEnforceSave = async () => {
    if (draft.mode !== 'enforce') return save();
    setBusy(true);
    setMessage(null);
    try {
      const r = await call<PreviewResponse>('previewMappingChange', { policy: outgoing() });
      if (isFailure(r)) {
        setMessage({ tone: 'error', text: r.error });
        setBusy(false);
        return;
      }
      // Audit C10: switching Enforce on always asks first, whether or not a type was added.
      if (r.switching) {
        setConfirm({
          title: 'Turn on Enforce?',
          lines: enforceSwitchLines({
            mappedTypes: Object.keys(draft.mappings).length,
            openRequests: r.openRequests,
            capped: r.capped,
            unseen: r.unseenTypeIds.map((id) => typeName(setup.desks, id)),
          }),
        });
        setBusy(false);
        return;
      }
      if (r.added > 0) {
        setConfirm({
          title: 'Enforce on new request types?',
          lines: [enforceWarningText(r.openRequests, r.capped)],
        });
        setBusy(false);
        return;
      }
    } catch (e) {
      setMessage({ tone: 'error', text: errorText(e) });
      setBusy(false);
      return;
    }
    await save();
  };

  /** D73: turning retention on, or shortening it, first shows how many checks it would purge. */
  const trySave = async () => {
    const next = outgoing().retention;
    const saved = setup.policy.retention;
    const shortens = next.enabled && (!saved.enabled || next.days < saved.days);
    if (!shortens || !Number.isInteger(next.days)) return tryEnforceSave();
    setBusy(true);
    setMessage(null);
    try {
      const r = await call<RetentionPreviewResponse>('previewRetention', { days: next.days });
      if (isFailure(r)) setMessage({ tone: 'error', text: r.error });
      else setRetentionConfirm(r.text);
    } catch (e) {
      setMessage({ tone: 'error', text: errorText(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Stack space="space.200">
      <Stack space="space.100">
        <Heading as="h2" size="medium">
          Mode
        </Heading>
        <RadioGroup
          name="mode"
          value={draft.mode}
          options={[
            {
              name: 'mode',
              value: 'monitor',
              label: 'Monitor: score and log, never block (recommended to start)',
            },
            {
              name: 'mode',
              value: 'enforce',
              label: 'Enforce: block sensitive requests until verified',
            },
          ]}
          onChange={(e) => {
            const value = (e as { target?: { value?: string } }).target?.value;
            setDraft({ ...draft, mode: (value === 'enforce' ? 'enforce' : 'monitor') as Mode });
          }}
        />
        <GateLimits />
      </Stack>

      <Stack space="space.100">
        <Heading as="h2" size="medium">
          Confirmation request type
        </Heading>
        <Text>
          Owner checks and manager approvals are raised on this request type. It must be hidden from
          the portal and must not be mapped as sensitive.
        </Text>
        <Label labelFor="confirmation-type">Request type</Label>
        <Select
          inputId="confirmation-type"
          options={hiddenOptions}
          value={hiddenOptions.find((o) => o.value === draft.confirmation?.requestTypeId) ?? null}
          placeholder={
            hiddenOptions.length === 0
              ? 'No hidden request types found'
              : 'Choose a hidden request type'
          }
          onChange={(o: Option | null) => {
            const desk = o ? deskFor(o.value) : undefined;
            setDraft({
              ...draft,
              confirmation:
                o && desk
                  ? { requestTypeId: o.value, serviceDeskId: desk.id, projectId: desk.projectId }
                  : null,
            });
          }}
        />
        {confirmationMissing ? (
          <SectionMessage appearance="warning">
            <Text>{CONFIRMATION_MISSING_TEXT}</Text>
          </SectionMessage>
        ) : null}
        <Text>
          Managers who approve requests need the Jira Service Management customer role (an org admin
          grants it). Countersign adds them as customers of this desk when it sends; on a desk
          restricted to its customers, that lets them raise any request there.
        </Text>
      </Stack>

      <SecurityDestination
        projects={setup.securityProjects}
        value={draft.securityDestination}
        onChange={(securityDestination) => setDraft({ ...draft, securityDestination })}
      />

      <Stack space="space.100">
        <Heading as="h2" size="medium">
          Working hours
        </Heading>
        <Text>
          Requests created outside 08:00 to 18:00, Monday to Friday, in the requester's Jira time
          zone score +5. When a requester has no time zone, this one is used.
        </Text>
        <Label labelFor="fallback-zone">Fallback time zone</Label>
        <Select
          inputId="fallback-zone"
          options={zoneOptions}
          value={zoneOptions.find((o) => o.value === draft.fallbackTimeZone) ?? null}
          onChange={(o: Option | null) =>
            setDraft({ ...draft, fallbackTimeZone: o?.value ?? 'UTC' })
          }
        />
      </Stack>

      <Stack space="space.100">
        <Heading as="h2" size="medium">
          Owner response window
        </Heading>
        <Text>
          An owner check that the owner doesn't answer in this many minutes expires, and the agent
          can send the second one. After a code is shown, the owner has the same time again to ask
          for a new code. Default 30, from 1 to 1440.
        </Text>
        <Label labelFor="owner-response-minutes">Minutes</Label>
        <Textfield
          id="owner-response-minutes"
          name="ownerResponseMinutes"
          type="number"
          min={1}
          max={1440}
          width={120}
          value={windowText}
          onChange={(e) => {
            const target = (e as { target?: { value?: unknown } } | null)?.target;
            setWindowText(typeof target?.value === 'string' ? target.value : '');
          }}
        />
      </Stack>

      <Stack space="space.100">
        <Heading as="h2" size="medium">
          Proof lifetime
        </Heading>
        <Text>
          A verified request can be completed for this many hours after its newest proof. Then it is
          blocked, and the requester raises a new one. A change applies at once to requests already
          verified. Default 72, from 1 to 720.
        </Text>
        <Label labelFor="proof-hours">Hours</Label>
        <Textfield
          id="proof-hours"
          name="proofHours"
          type="number"
          min={MIN_PROOF_HOURS}
          max={MAX_PROOF_HOURS}
          width={120}
          value={proofText}
          onChange={(e) => {
            const target = (e as { target?: { value?: unknown } } | null)?.target;
            setProofText(typeof target?.value === 'string' ? target.value : '');
          }}
        />
      </Stack>

      <Stack space="space.100">
        <Heading as="h2" size="medium">
          Campaign lockdown
        </Heading>
        <Text>
          The campaign radar always records what it finds, on the Countersign dashboard. With
          lockdown on, a campaign alert also makes every open check Critical for the hours below:
          each one then needs an owner check or manager approval plus one more factor. Off by
          default.
        </Text>
        <Checkbox
          name="lockdownEnabled"
          label="Start a lockdown when the radar detects a campaign"
          isChecked={draft.lockdown.enabled}
          onChange={(e) => {
            const checked = (e as { target?: { checked?: unknown } } | null)?.target?.checked;
            setDraft({ ...draft, lockdown: { ...draft.lockdown, enabled: checked === true } });
          }}
        />
        <Label labelFor="lockdown-hours">{`Hours (1 to ${MAX_LOCKDOWN_HOURS})`}</Label>
        <Textfield
          id="lockdown-hours"
          name="lockdownHours"
          type="number"
          min={1}
          max={MAX_LOCKDOWN_HOURS}
          width={120}
          value={hoursText}
          onChange={(e) => {
            const target = (e as { target?: { value?: unknown } } | null)?.target;
            setHoursText(typeof target?.value === 'string' ? target.value : '');
          }}
        />
      </Stack>

      <Stack space="space.100">
        <Heading as="h2" size="medium">
          {OVERRIDES_TITLE}
        </Heading>
        <Text>{OVERRIDES_TEXT}</Text>
        <Checkbox
          name="overridesEnabled"
          label={OVERRIDES_LABEL}
          isChecked={draft.overrides.enabled}
          onChange={(e) => {
            const checked = (e as { target?: { checked?: unknown } } | null)?.target?.checked;
            setDraft({ ...draft, overrides: { enabled: checked === true } });
          }}
        />
      </Stack>

      <Stack space="space.100">
        <Heading as="h2" size="medium">
          Retention
        </Heading>
        <Text>
          Finished checks (verified, denied or withdrawn) that haven't changed for longer than this
          are purged once a day, with their signals, factors, caller numbers and phrase matches. The
          ledger keeps every entry, and the dashboard's numbers stay. A purged request can't be
          completed; the requester raises a new one. Off by default.
        </Text>
        <Checkbox
          name="retentionEnabled"
          label="Purge finished checks after the period below"
          isChecked={draft.retention.enabled}
          onChange={(e) => {
            const checked = (e as { target?: { checked?: unknown } } | null)?.target?.checked;
            setDraft({ ...draft, retention: { ...draft.retention, enabled: checked === true } });
          }}
        />
        <Label labelFor="retention-days">{`Keep finished checks for (days, ${MIN_RETENTION_DAYS} to ${MAX_RETENTION_DAYS})`}</Label>
        <Textfield
          id="retention-days"
          name="retentionDays"
          type="number"
          min={MIN_RETENTION_DAYS}
          max={MAX_RETENTION_DAYS}
          width={120}
          value={daysText}
          onChange={(e) => {
            const target = (e as { target?: { value?: unknown } } | null)?.target;
            setDaysText(typeof target?.value === 'string' ? target.value : '');
          }}
        />
        <RetentionStatus enabled={setup.policy.retention.enabled} />
      </Stack>

      <Stack space="space.100">
        <Heading as="h2" size="medium">
          Sensitive request types
        </Heading>
        {setup.desks.length === 0 ? (
          <Text>
            No service projects found. Countersign works with Jira Service Management projects.
          </Text>
        ) : (
          setup.desks.map((d) => (
            <DeskTable key={d.id} desk={d} policy={draft} onChange={setCategory} />
          ))
        )}
        <MissingTypes types={missing} onRemove={(id) => setCategory(id, null)} />
      </Stack>

      {message ? (
        <SectionMessage appearance={message.tone}>
          <Text>{message.text}</Text>
        </SectionMessage>
      ) : null}
      <Inline space="space.100">
        <LoadingButton appearance="primary" isLoading={busy} onClick={trySave}>
          Save
        </LoadingButton>
        <Button
          appearance="subtle"
          isDisabled={busy}
          onClick={() => {
            setDraft(setup.policy);
            setWindowText(String(setup.policy.ownerResponseMinutes));
            setProofText(String(setup.policy.proofHours));
            setHoursText(String(setup.policy.lockdown.hours));
            setDaysText(String(setup.policy.retention.days));
          }}
        >
          Discard changes
        </Button>
      </Inline>

      <ModalTransition>
        {confirm ? (
          <Modal onClose={() => setConfirm(null)}>
            <ModalHeader>
              <ModalTitle appearance="warning">{confirm.title}</ModalTitle>
            </ModalHeader>
            <ModalBody>
              <Stack space="space.100">
                {confirm.lines.map((line) => (
                  <Text key={line}>{line}</Text>
                ))}
              </Stack>
            </ModalBody>
            <ModalFooter>
              <Button appearance="subtle" onClick={() => setConfirm(null)}>
                Cancel
              </Button>
              <LoadingButton appearance="warning" isLoading={busy} onClick={save}>
                Save and enforce
              </LoadingButton>
            </ModalFooter>
          </Modal>
        ) : null}
      </ModalTransition>

      <ModalTransition>
        {retentionConfirm ? (
          <Modal onClose={() => setRetentionConfirm(null)}>
            <ModalHeader>
              <ModalTitle appearance="warning">Purge old finished checks?</ModalTitle>
            </ModalHeader>
            <ModalBody>
              <Text>{retentionConfirm}</Text>
            </ModalBody>
            <ModalFooter>
              <Button appearance="subtle" onClick={() => setRetentionConfirm(null)}>
                Cancel
              </Button>
              <LoadingButton
                appearance="warning"
                isLoading={busy}
                onClick={() => {
                  setRetentionConfirm(null);
                  void tryEnforceSave();
                }}
              >
                Save and purge
              </LoadingButton>
            </ModalFooter>
          </Modal>
        ) : null}
      </ModalTransition>
    </Stack>
  );
}

/** D73: the newest purge the ledger recorded. */
function RetentionStatus({ enabled }: { enabled: boolean }) {
  const [data, setData] = useState<Loadable<Exclude<RetentionStatusResponse, { error: string }>>>({
    state: 'loading',
  });
  useEffect(() => {
    call<RetentionStatusResponse>('getRetentionStatus')
      .then((r) =>
        setData(isFailure(r) ? { state: 'error', message: r.error } : { state: 'ready', value: r }),
      )
      .catch((e: unknown) => setData({ state: 'error', message: errorText(e) }));
  }, []);
  if (data.state === 'loading') return <Spinner size="small" label="Reading the last purge" />;
  if (data.state === 'error') return <Text>{`Last purge unavailable: ${data.message}`}</Text>;
  if (!data.value.ready) {
    return <Text>Retention starts after the database upgrade (v012) has run.</Text>;
  }
  if (!data.value.last) {
    return <Text>{enabled ? 'Nothing purged yet.' : 'Nothing has been purged.'}</Text>;
  }
  return (
    <Text>{`Last purge: ${data.value.last.checks} checks, ${formatTime(data.value.last.atMs)}.`}</Text>
  );
}

type PrivacyData = Exclude<PrivacyStatusResponse, { error: string }>;

function privacyLozenge(p: PrivacyData): {
  text: string;
  appearance: 'success' | 'inprogress' | 'moved' | 'removed' | 'default';
} {
  if (p.state === 'consent_missing') return { text: 'Consent missing', appearance: 'removed' };
  if (p.state === 'error') return { text: 'Retrying', appearance: 'removed' };
  if (p.state === 'rate_limited') return { text: 'Waiting', appearance: 'moved' };
  if (p.inProgress) return { text: 'In progress', appearance: 'inprogress' };
  if (p.cycle === 0) return { text: 'Not run yet', appearance: 'default' };
  return { text: 'Up to date', appearance: 'success' };
}

/** D71, D72: the weekly personal-data report and what it erased. */
function PersonalData() {
  const [data, setData] = useState<Loadable<PrivacyData>>({ state: 'loading' });
  const load = useCallback(() => {
    setData({ state: 'loading' });
    call<PrivacyStatusResponse>('getPrivacyStatus')
      .then((r) =>
        setData(isFailure(r) ? { state: 'error', message: r.error } : { state: 'ready', value: r }),
      )
      .catch((e: unknown) => setData({ state: 'error', message: errorText(e) }));
  }, []);
  useEffect(load, [load]);

  const body = (() => {
    if (data.state === 'loading')
      return <Spinner size="medium" label="Reading the report status" />;
    if (data.state === 'error') {
      return (
        <SectionMessage appearance="error">
          <Text>{data.message}</Text>
        </SectionMessage>
      );
    }
    const p = data.value;
    if (!p.ready) {
      return <Text>Reporting starts after the database upgrade (v012) has run.</Text>;
    }
    if (p.cycle === 0) {
      return (
        <Text>Not run yet: the first report runs in the next hourly sweep after the upgrade.</Text>
      );
    }
    const badge = privacyLozenge(p);
    const next = p.inProgress
      ? 'The current cycle carries on in each hourly sweep.'
      : p.nextAtMs !== null
        ? `Next cycle: on or after ${formatTime(p.nextAtMs)}.`
        : null;
    return (
      <Stack space="space.100">
        <Inline space="space.100" alignBlock="center">
          <Lozenge appearance={badge.appearance}>{badge.text}</Lozenge>
          <Text>{p.stateText}</Text>
        </Inline>
        <Text>
          {`Cycle ${p.cycle}: ${p.counts.reported} accounts reported, ${p.counts.closed} closed, ${p.counts.updated} updated, ${p.counts.erased} erased.`}
        </Text>
        {p.lastRunAtMs !== null ? <Text>{`Last run: ${formatTime(p.lastRunAtMs)}.`}</Text> : null}
        {p.waitUntilMs !== null ? (
          <Text>{`Waiting until ${formatTime(p.waitUntilMs)}.`}</Text>
        ) : null}
        {next ? <Text>{next}</Text> : null}
        {p.testSeed ? (
          <Text>
            {`P13 test account (development only): directory row ${p.testSeed.directory ? 'present' : 'none'}; ledger ref ${p.testSeed.ref ? 'linked' : 'not linked (erased or never seeded)'}.`}
          </Text>
        ) : null}
      </Stack>
    );
  })();

  return (
    <Stack space="space.100">
      <Heading as="h2" size="medium">
        Personal data
      </Heading>
      <Text>
        Countersign stores Atlassian account ids, never names or emails. Once a week it reports
        every stored id to Atlassian, 90 at a time. For an account that was closed it deletes the
        person's directory row and caller numbers and unlinks them from the ledger, which then shows
        "Erased person"; the ledger itself is never edited.
      </Text>
      <Text>
        Reasons that agents type when they cancel or withdraw something go on the request as
        internal comments, and the ledger keeps only their length. Reasons typed before version 4.9
        are still in the ledger as they were written.
      </Text>
      {body}
      <Inline space="space.100">
        <Button isDisabled={data.state === 'loading'} onClick={load}>
          Refresh
        </Button>
      </Inline>
    </Stack>
  );
}

type DirectoryData = Exclude<DirectoryResponse, { error: string }>;

/** D40: the import's progress is polled every 2 s while the directory queue writes it. */
const IMPORT_POLL_MS = 2000;

/** D38: the people Countersign knows: manager, number on file (masked) and privileged flag. */
function Directory({ codeKeyPresent }: { codeKeyPresent: boolean }) {
  const [data, setData] = useState<Loadable<DirectoryData>>({ state: 'loading' });
  const [csv, setCsv] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<Message>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [status, setStatus] = useState<ImportStatusView | null>(null);
  const lastPhase = useRef<string | null>(null);
  /** The "Writing the changes now" message of the import just accepted, while it may show. */
  const writing = useRef<Message>(null);

  const load = useCallback(() => {
    call<DirectoryResponse>('getDirectory')
      .then((r) => {
        setData(isFailure(r) ? { state: 'error', message: r.error } : { state: 'ready', value: r });
        if (!isFailure(r) && r.ready) setStatus(r.importStatus);
      })
      .catch((e: unknown) => setData({ state: 'error', message: errorText(e) }));
  }, []);

  useEffect(load, [load]);

  const pollStatus = useCallback(() => {
    call<ImportStatusResponse>('getImportStatus')
      .then((r) => {
        if (!isFailure(r)) setStatus(r);
      })
      .catch(() => undefined);
  }, []);

  // Poll while the import runs; it stops by itself when the import finishes or stalls.
  const running = status?.phase === 'running';
  useEffect(() => {
    if (!running) return undefined;
    const timer = setTimeout(pollStatus, IMPORT_POLL_MS);
    return () => clearTimeout(timer);
  }, [running, status, pollStatus]);

  // When a running import finishes, show the new rows.
  useEffect(() => {
    if (lastPhase.current === 'running' && status?.phase === 'done') load();
    lastPhase.current = status?.phase ?? null;
  }, [status, load]);

  // The accepted import's message stays only while it runs: the first status read after it
  // that isn't running (done, stalled, or finished before the first poll) clears it.
  useEffect(() => {
    if (!writing.current || !status || status.phase === 'running') return;
    const accepted = writing.current;
    writing.current = null;
    setMessage((current) => (current === accepted ? null : current));
  }, [status]);

  const importLocked =
    status === null ||
    !status.baselineDone ||
    status.phase === 'running' ||
    status.phase === 'stalled';

  const resume = async () => {
    setBusy('resume');
    setMessage(null);
    try {
      const r = await call<ActionResponse>('resumeImport');
      setMessage(
        isFailure(r) ? { tone: 'error', text: r.error } : { tone: r.tone, text: r.message },
      );
    } catch (e) {
      setMessage({ tone: 'error', text: errorText(e) });
    } finally {
      setBusy(null);
      pollStatus();
    }
  };

  const runImport = async () => {
    setBusy('import');
    setMessage(null);
    setProblems([]);
    writing.current = null;
    try {
      const r = await call<ImportResponse>('importDirectory', { csv });
      if (isFailure(r)) setMessage({ tone: 'error', text: r.error });
      else if (r.ok) {
        const accepted: Message = { tone: 'information', text: importAcceptedText(r.counts.rows) };
        writing.current = accepted;
        setMessage(accepted);
        setCsv('');
        pollStatus();
      } else {
        setMessage({
          tone: 'error',
          text: 'Nothing was imported. Fix these lines and import again:',
        });
        setProblems(importErrorLines(r.errors));
      }
    } catch (e) {
      setMessage({ tone: 'error', text: errorText(e) });
    } finally {
      setBusy(null);
    }
  };

  const remove = async (accountId: string) => {
    setBusy(accountId);
    setMessage(null);
    setProblems([]);
    try {
      const r = await call<ActionResponse>('removePerson', { accountId });
      setMessage(
        isFailure(r) ? { tone: 'error', text: r.error } : { tone: r.tone, text: r.message },
      );
      load();
    } catch (e) {
      setMessage({ tone: 'error', text: errorText(e) });
    } finally {
      setBusy(null);
    }
  };

  const heading = (
    <Heading as="h2" size="medium">
      Directory
    </Heading>
  );
  if (data.state === 'loading') {
    return (
      <Stack space="space.100">
        {heading}
        <Spinner label="Loading the directory" />
      </Stack>
    );
  }
  if (data.state === 'error') {
    return (
      <Stack space="space.100">
        {heading}
        <SectionMessage appearance="error" title="The directory couldn't load">
          <Text>{data.message}</Text>
          <Button onClick={load}>Try again</Button>
        </SectionMessage>
      </Stack>
    );
  }
  const d = data.value;
  return (
    <Stack space="space.100">
      {heading}
      <Text>
        Managers approve for the people who report to them, and callbacks go to the number on file.
        Paste a CSV with a header line: person, manager, phone, privileged. People and managers are
        email addresses or account ids; emails are only used to find the account and are never
        stored. Phone numbers need the country code. Re-importing a person replaces their row;
        people not in the file are left as they are.
      </Text>
      {!codeKeyPresent ? (
        <SectionMessage appearance="warning">
          <Text>
            Phone numbers can't be imported until the app's encrypted COUNTERSIGN_CODE_KEY variable
            is set. Rows without a number still import.
          </Text>
        </SectionMessage>
      ) : null}
      <Label labelFor="directory-csv">CSV</Label>
      <TextArea
        id="directory-csv"
        name="directoryCsv"
        isMonospaced
        minimumRows={5}
        placeholder={d.template}
        value={csv}
        onChange={(e) => {
          const target = (e as { target?: { value?: unknown } } | null)?.target;
          setCsv(typeof target?.value === 'string' ? target.value : '');
        }}
      />
      <Inline space="space.100">
        <LoadingButton
          appearance="primary"
          isLoading={busy === 'import'}
          isDisabled={busy !== null || !d.ready || importLocked || csv.trim().length === 0}
          onClick={runImport}
        >
          Import
        </LoadingButton>
        <Button appearance="subtle" isDisabled={busy !== null} onClick={() => setCsv(d.template)}>
          Paste the example
        </Button>
      </Inline>
      {message ? (
        <SectionMessage appearance={message.tone}>
          <Stack space="space.050">
            <Text>{message.text}</Text>
            {problems.map((line, i) => (
              <Text key={i}>{line}</Text>
            ))}
          </Stack>
        </SectionMessage>
      ) : null}
      {status && !status.baselineDone ? (
        <SectionMessage appearance="information">
          <Stack space="space.050">
            <Text>{BASELINE_PENDING_MESSAGE}</Text>
            <Button onClick={load}>Refresh</Button>
          </Stack>
        </SectionMessage>
      ) : null}
      {status?.phase === 'running' && status.text ? (
        <SectionMessage appearance="information">
          <Inline space="space.100" alignBlock="center">
            <Spinner size="small" label="Import running" />
            <Text>{status.text}</Text>
          </Inline>
        </SectionMessage>
      ) : null}
      {status?.phase === 'stalled' && status.text ? (
        <SectionMessage appearance="warning">
          <Stack space="space.050">
            <Text>{status.text}</Text>
            <LoadingButton
              isLoading={busy === 'resume'}
              isDisabled={busy !== null}
              onClick={resume}
            >
              Resume
            </LoadingButton>
          </Stack>
        </SectionMessage>
      ) : null}
      {status?.phase === 'done' && status.text ? (
        <Text>{`Last import: ${status.text}`}</Text>
      ) : null}
      {!d.ready ? (
        <SectionMessage appearance="warning">
          <Text>{d.message}</Text>
        </SectionMessage>
      ) : (
        <Stack space="space.050">
          {d.capped ? <Text>Showing the 500 most recently changed people.</Text> : null}
          <DynamicTable
            label="Directory"
            rowsPerPage={20}
            head={{
              cells: [
                { key: 'person', content: 'Person' },
                { key: 'manager', content: 'Manager' },
                { key: 'phone', content: 'Number on file' },
                { key: 'privileged', content: 'Privileged' },
                { key: 'updated', content: 'Updated' },
                { key: 'remove', content: '' },
              ],
            }}
            rows={d.entries.map((e) => ({
              key: e.accountId,
              cells: [
                { key: 'person', content: <User accountId={e.accountId} /> },
                {
                  key: 'manager',
                  content: e.managerAccountId ? (
                    <User accountId={e.managerAccountId} />
                  ) : (
                    <Text>None</Text>
                  ),
                },
                { key: 'phone', content: <Text>{e.phoneMasked ?? 'None'}</Text> },
                {
                  key: 'privileged',
                  content: e.privileged ? (
                    <Lozenge appearance="moved">Privileged</Lozenge>
                  ) : (
                    <Text>No</Text>
                  ),
                },
                { key: 'updated', content: <Text>{formatTime(e.updatedAtMs)}</Text> },
                {
                  key: 'remove',
                  content: (
                    <LoadingButton
                      appearance="subtle"
                      isLoading={busy === e.accountId}
                      isDisabled={busy !== null || running}
                      onClick={() => remove(e.accountId)}
                    >
                      Remove
                    </LoadingButton>
                  ),
                },
              ],
            }))}
            emptyView={<Text>No one is in the directory yet. Import a CSV to add people.</Text>}
          />
        </Stack>
      )}
    </Stack>
  );
}

/** D68: step 12's live demo. Each step is one call, in order: people, rows, scenarios. */
function DemoScenarios() {
  const [status, setStatus] = useState<Loadable<Exclude<DemoStatusResponse, { error: string }>>>({
    state: 'loading',
  });
  const [seat, setSeat] = useState<string | null>(null);
  const [busy, setBusy] = useState<'load' | 'remove' | null>(null);
  const [lines, setLines] = useState<{ tone: string; text: string }[]>([]);

  const refresh = useCallback(async () => {
    try {
      const r = await call<DemoStatusResponse>('getDemoStatus');
      setStatus(isFailure(r) ? { state: 'error', message: r.error } : { state: 'ready', value: r });
    } catch (e) {
      setStatus({ state: 'error', message: errorText(e) });
    }
  }, []);
  useEffect(() => {
    void refresh();
  }, [refresh]);

  const step = async (name: string, payload: object = {}): Promise<boolean> => {
    const r = await call<ActionResponse>(name, payload);
    const line = isFailure(r)
      ? { tone: 'error', text: r.error }
      : { tone: r.tone, text: r.message };
    setLines((prev) => [...prev, line]);
    return !isFailure(r) && r.ok;
  };

  const load = async () => {
    setBusy('load');
    setLines([]);
    try {
      if (!(await step('setupDemoPeople'))) return;
      if (!(await step('setupDemoDirectory', { seatAccountId: seat }))) return;
      for (const scenario of SCENARIO_KEYS) {
        if (!(await step('setupDemoScenario', { scenario }))) return;
      }
    } catch (e) {
      setLines((prev) => [...prev, { tone: 'error', text: errorText(e) }]);
    } finally {
      setBusy(null);
      await refresh();
    }
  };

  const remove = async () => {
    setBusy('remove');
    setLines([]);
    try {
      await step('removeDemoData');
    } catch (e) {
      setLines((prev) => [...prev, { tone: 'error', text: errorText(e) }]);
    } finally {
      setBusy(null);
      await refresh();
    }
  };

  return (
    <Stack space="space.100">
      <Heading as="h2" size="medium">
        Demo scenarios
      </Heading>
      <Text>{DEMO_TEXT.intro}</Text>
      <Text>{DEMO_TEXT.seat}</Text>
      <UserPicker
        name="demoSeat"
        label="Owner seat (optional: leave empty to take it yourself)"
        onChange={(u) => setSeat(u?.id ?? null)}
      />
      {status.state === 'loading' ? (
        <Spinner size="small" label="Loading the demo status" />
      ) : status.state === 'error' ? (
        <Text>{`Demo status could not be read: ${status.message}`}</Text>
      ) : status.value.scenarios.length === 0 ? (
        <Text>No demo requests yet.</Text>
      ) : (
        <Text>
          {`Demo requests: ${status.value.scenarios.map((s) => s.issueKey).join(', ')}. ${status.value.people} demo people. Owner seat: ${status.value.seatIsJudge ? 'you' : 'another account'}.`}
        </Text>
      )}
      <Inline space="space.100">
        <LoadingButton isLoading={busy === 'load'} isDisabled={busy !== null} onClick={load}>
          Load demo scenarios
        </LoadingButton>
        <LoadingButton
          appearance="subtle"
          isLoading={busy === 'remove'}
          isDisabled={busy !== null}
          onClick={remove}
        >
          Remove demo data
        </LoadingButton>
      </Inline>
      {lines.map((l, i) => (
        <SectionMessage
          key={String(i)}
          appearance={l.tone as 'success' | 'information' | 'warning' | 'error'}
        >
          <Text>{l.text}</Text>
        </SectionMessage>
      ))}
    </Stack>
  );
}

/** D65: the dashboard's synthetic history, loaded and removed with one button each. */
function DemoHistory() {
  const [busy, setBusy] = useState<'load' | 'remove' | null>(null);
  const [message, setMessage] = useState<Message>(null);
  const run = async (which: 'load' | 'remove') => {
    setBusy(which);
    setMessage(null);
    try {
      const r = await call<ActionResponse>(
        which === 'load' ? 'loadDemoHistory' : 'removeDemoHistory',
      );
      setMessage(
        isFailure(r) ? { tone: 'error', text: r.error } : { tone: r.tone, text: r.message },
      );
    } catch (e) {
      setMessage({ tone: 'error', text: errorText(e) });
    } finally {
      setBusy(null);
    }
  };
  return (
    <Stack space="space.100">
      <Heading as="h2" size="medium">
        Demo history
      </Heading>
      <Text>{DEMO_HISTORY_TEXT.intro}</Text>
      <Inline space="space.100">
        <LoadingButton
          isLoading={busy === 'load'}
          isDisabled={busy !== null}
          onClick={() => run('load')}
        >
          Load demo history
        </LoadingButton>
        <LoadingButton
          appearance="subtle"
          isLoading={busy === 'remove'}
          isDisabled={busy !== null}
          onClick={() => run('remove')}
        >
          Remove demo history
        </LoadingButton>
      </Inline>
      {message ? (
        <SectionMessage appearance={message.tone}>
          <Text>{message.text}</Text>
        </SectionMessage>
      ) : null}
    </Stack>
  );
}

function useAction() {
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<Message>(null);
  const run = async (key: string, payload: object = {}) => {
    setBusy(key);
    setMessage(null);
    try {
      const r = await call<ActionResponse>(key, payload);
      setMessage(
        isFailure(r) ? { tone: 'error', text: r.error } : { tone: r.tone, text: r.message },
      );
    } catch (e) {
      setMessage({ tone: 'error', text: errorText(e) });
    } finally {
      setBusy(null);
    }
  };
  return { busy, message, run };
}

/** Development only: P13 (a closed account to erase) and P14 (purge one check now). */
function PrivacyProbes() {
  const { busy, message, run } = useAction();
  const [purgeKey, setPurgeKey] = useState('');
  return (
    <Stack space="space.100">
      <Heading as="h3" size="small">
        P13: closed-account erasure
      </Heading>
      <Text>
        Seeds Atlassian's published closed test account as a directory row and a ledger entry. The
        next reporting cycle should report it closed and erase it. Start a cycle now clears the
        7-day wait (development only).
      </Text>
      <Inline space="space.100">
        <LoadingButton
          isLoading={busy === 'seedClosedTestAccount'}
          isDisabled={busy !== null}
          onClick={() => void run('seedClosedTestAccount')}
        >
          Seed the closed test account
        </LoadingButton>
        <LoadingButton
          isLoading={busy === 'startPrivacyCycleNow'}
          isDisabled={busy !== null}
          onClick={() => void run('startPrivacyCycleNow')}
        >
          Start a cycle now
        </LoadingButton>
        <LoadingButton
          appearance="subtle"
          isLoading={busy === 'removeClosedTestAccount'}
          isDisabled={busy !== null}
          onClick={() => void run('removeClosedTestAccount')}
        >
          Remove the seed
        </LoadingButton>
      </Inline>
      <Heading as="h3" size="small">
        P14: purge one finished check
      </Heading>
      <Text>
        Purges one finished check by request key, whatever its age, through the daily purge's own
        steps. For testing the purged state only.
      </Text>
      <Label labelFor="purge-key">Request key</Label>
      <Inline space="space.100" alignBlock="center">
        <Textfield
          id="purge-key"
          name="purge-key"
          placeholder="ITH-42"
          maxLength={64}
          value={purgeKey}
          onChange={(e) => setPurgeKey(e.target.value)}
        />
        <LoadingButton
          appearance="warning"
          isLoading={busy === 'purgeOneForTest'}
          isDisabled={busy !== null || purgeKey.trim() === ''}
          onClick={() => void run('purgeOneForTest', { issueKey: purgeKey })}
        >
          Purge now
        </LoadingButton>
      </Inline>
      {message ? (
        <SectionMessage appearance={message.tone}>
          <Text>{message.text}</Text>
        </SectionMessage>
      ) : null}
    </Stack>
  );
}

/** Development only: one-off platform probes (P7, P13, P14). */
function Diagnostics() {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<Message>(null);
  const run = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const r = await call<ActionResponse>('runPrivacyProbe');
      setMessage(
        isFailure(r) ? { tone: 'error', text: r.error } : { tone: r.tone, text: r.message },
      );
    } catch (e) {
      setMessage({ tone: 'error', text: errorText(e) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Stack space="space.100">
      <Heading as="h2" size="medium">
        Diagnostics (development only)
      </Heading>
      <Heading as="h3" size="small">
        P7: personal-data reporting
      </Heading>
      <Text>
        P7 asks Atlassian's personal-data reporting about its two published test accounts. It needs
        the report:personal-data scope, which the app holds from this version once the upgrade's
        consent is approved, so it is expected to pass.
      </Text>
      <Inline space="space.100">
        <LoadingButton isLoading={busy} onClick={run}>
          Run privacy probe (P7)
        </LoadingButton>
      </Inline>
      {message ? (
        <SectionMessage appearance={message.tone}>
          <Text>{message.text}</Text>
        </SectionMessage>
      ) : null}
      <PrivacyProbes />
    </Stack>
  );
}

/** Keeps the last section off the bottom edge of the page (1.1.3). */
function Page({ children }: { children: React.ReactNode }) {
  return <Box paddingBlockEnd="space.600">{children}</Box>;
}

function AdminPage() {
  const [setup, setSetup] = useState<Loadable<SetupData>>({ state: 'loading' });

  const load = useCallback(() => {
    setSetup({ state: 'loading' });
    call<SetupResponse>('getSetup')
      .then((r) =>
        setSetup(
          isFailure(r) ? { state: 'error', message: r.error } : { state: 'ready', value: r },
        ),
      )
      .catch((e: unknown) => setSetup({ state: 'error', message: errorText(e) }));
  }, []);

  useEffect(load, [load]);

  if (setup.state === 'loading')
    return (
      <Page>
        <Spinner size="large" label="Loading Countersign settings" />
      </Page>
    );
  if (setup.state === 'error') {
    return (
      <Page>
        <SectionMessage appearance="error" title="Countersign settings couldn't load">
          <Text>{setup.message}</Text>
          <Button onClick={load}>Try again</Button>
        </SectionMessage>
      </Page>
    );
  }
  return (
    <Page>
      <Stack space="space.300">
        <Text>{SETUP_INTRO}</Text>
        <Status setup={setup.value} />
        <Settings
          key={setup.value.policy.version}
          setup={setup.value}
          onSaved={(policy) => setSetup({ state: 'ready', value: { ...setup.value, policy } })}
        />
        <Directory codeKeyPresent={setup.value.codeKeyPresent} />
        <PersonalData />
        <DemoScenarios />
        <DemoHistory />
        {setup.value.isDevelopment ? <Diagnostics /> : null}
      </Stack>
    </Page>
  );
}

ForgeReconciler.render(
  <React.StrictMode>
    <AdminPage />
  </React.StrictMode>,
);
