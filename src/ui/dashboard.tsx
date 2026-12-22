// The Countersign dashboard (jira:globalPage, Phase 3 section 9; D61, D62, D65, D66). Three tabs:
// Overview, Ledger (search by request key, Verify chain) and Campaigns. Jira admins only: the
// resolver checks every call on the server. Live and demo numbers are never summed; demo
// history carries a banner and "(demo)" in every title.
import React, { useCallback, useEffect, useState } from 'react';
import ForgeReconciler, {
  BarChart,
  Box,
  Button,
  DonutChart,
  DynamicTable,
  Heading,
  Inline,
  Label,
  LineChart,
  Link,
  LoadingButton,
  Lozenge,
  SectionMessage,
  Select,
  Spinner,
  Stack,
  StackBarChart,
  Tab,
  TabList,
  TabPanel,
  Tabs,
  Text,
  Textfield,
  useProductContext,
} from '@forge/react';
import { call, errorText, formatTime, type Loadable } from './shared/call';
import { LedgerTable, LockdownBanner } from './shared/ledger';
import {
  isFailure,
  type CampaignsResponse,
  type LedgerSearchResponse,
  type OverviewResponse,
  type SealResponse,
  type VerifyResponse,
} from '../forge/contracts';
import {
  adminPagePaths,
  LEDGER_EXPORT_PAGE_NAME,
  SETUP_LINK_TEXT,
  type AdminPagePaths,
} from '../core/adminPages';
import { sealText, verifyChainText } from '../core/ledgerText';
import { DASHBOARD_TEXT, durationText, type MetricSource } from '../core/metrics';
import type { CampaignView } from '../core/radar';

type Ready<T> = Exclude<T, { error: string }>;

interface Option<T extends string | number> {
  label: string;
  value: T;
}

const SOURCE_OPTIONS: Option<MetricSource>[] = [
  { label: 'Live', value: 'live' },
  { label: 'Demo history', value: 'demo' },
];

const RANGE_OPTIONS: Option<number>[] = [
  { label: 'Last 7 days', value: 7 },
  { label: 'Last 30 days', value: 30 },
  { label: 'Last 90 days', value: 90 },
];

const demoTitle = (title: string, source: MetricSource) =>
  source === 'demo' ? `${title} (demo)` : title;

function Loading({ label }: { label: string }) {
  return (
    <Inline space="space.100" alignBlock="center">
      <Spinner size="medium" label={label} />
      <Text>{label}</Text>
    </Inline>
  );
}

function Failed({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <SectionMessage appearance="error" title="Couldn't load">
      <Text>{message}</Text>
      <Button onClick={onRetry}>Try again</Button>
    </SectionMessage>
  );
}

function DemoBanner({ source }: { source: MetricSource }) {
  if (source !== 'demo') return null;
  return (
    <SectionMessage appearance="warning" title="Demo history">
      <Text>{DASHBOARD_TEXT.demoBanner}</Text>
    </SectionMessage>
  );
}

function BigNumber({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <Box padding="space.150">
      <Stack space="space.050">
        <Text>{label}</Text>
        <Heading as="h3" size="large">
          {value}
        </Heading>
        {note ? <Text>{note}</Text> : null}
      </Stack>
    </Box>
  );
}

// ---------- Overview ----------

function Overview({ data, source }: { data: Ready<OverviewResponse>; source: MetricSource }) {
  const o = data.overview;
  const t = o.totals;
  return (
    <Stack space="space.200">
      <DemoBanner source={source} />
      {source === 'live' ? <LockdownBanner lockdown={data.lockdown} /> : null}
      <Inline space="space.200" shouldWrap>
        <BigNumber
          label={demoTitle('Coverage', source)}
          value={t.coverage === null ? 'No data' : `${t.coverage}%`}
          note={`${t.verified} verified, ${t.completedUnverified} completed unverified`}
        />
        <BigNumber label={demoTitle('Blocked attempts', source)} value={String(t.blocked)} />
        <BigNumber label={demoTitle('Denials', source)} value={String(t.denials)} />
        <BigNumber
          label={demoTitle('Overrides', source)}
          value={String(t.overrides)}
          note="Completed without proof, approved by a second person"
        />
        <BigNumber
          label={demoTitle('Median time to verify', source)}
          value={durationText(t.ttvMedianMs)}
        />
        <BigNumber
          label={demoTitle('Campaign alerts', source)}
          value={String(data.campaignAlerts)}
        />
        <BigNumber label={demoTitle('Checks created', source)} value={String(t.checksCreated)} />
      </Inline>
      <Inline space="space.200" alignBlock="center" shouldWrap>
        <Lozenge appearance={data.lockdownEnabled ? 'inprogress' : 'default'}>
          {data.lockdownEnabled ? 'Lockdown on alerts: on' : 'Lockdown on alerts: off'}
        </Lozenge>
        <Text>{DASHBOARD_TEXT.aiReader}</Text>
      </Inline>
      {!o.hasData ? (
        <SectionMessage appearance="information">
          <Text>{DASHBOARD_TEXT.empty}</Text>
        </SectionMessage>
      ) : (
        <Stack space="space.200">
          <LineChart
            title={demoTitle('Coverage and denials', source)}
            subtitle="Coverage in percent of completed sensitive requests; denials per day"
            data={o.coverageSeries}
            xAccessor="day"
            yAccessor="value"
            colorAccessor="series"
          />
          <BarChart
            title={demoTitle('Blocked attempts', source)}
            subtitle="Resolve stopped (Enforce) or would have been stopped (Monitor), per day"
            data={o.blockedSeries}
            xAccessor="day"
            yAccessor="value"
          />
          <StackBarChart
            title={demoTitle('Tier mix', source)}
            subtitle="Checks created per day, by risk tier"
            data={o.tierSeries}
            xAccessor="day"
            yAccessor="value"
            colorAccessor="tier"
          />
          {o.factorMix.length > 0 ? (
            <DonutChart
              title={demoTitle('Factor mix', source)}
              subtitle="Factors that passed in the range"
              data={o.factorMix}
              colorAccessor="type"
              valueAccessor="value"
              labelAccessor="label"
            />
          ) : (
            <Text>No factor passed in this range.</Text>
          )}
        </Stack>
      )}
      <Text>{`Days run ${data.fromDay} to ${data.toDay} in ${data.zone}. Numbers update every hour.`}</Text>
    </Stack>
  );
}

// ---------- Ledger ----------

/** D85 (audit C18): is the seal an export claims really in this site's ledger? */
function CheckSeal() {
  const [seq, setSeq] = useState('');
  const [hash, setHash] = useState('');
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);

  const check = async () => {
    setBusy(true);
    try {
      const r = await call<SealResponse>('checkSeal', { seq: Number(seq), hash });
      setAnswer(
        isFailure(r) ? { tone: 'error', text: r.error } : sealText(r.recordedAtMs, formatTime),
      );
    } catch (e) {
      setAnswer({ tone: 'error', text: errorText(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Stack space="space.100">
      <Heading as="h3" size="small">
        Check a seal
      </Heading>
      <Text>
        The offline verifier shows that an export is consistent, not that it is genuine: anyone can
        rebuild a consistent file. Enter the entry number and hash it printed to see whether this
        site's ledger recorded that export.
      </Text>
      <Label labelFor="seal-seq">Entry number</Label>
      <Textfield
        id="seal-seq"
        name="seal-seq"
        type="number"
        min={1}
        width={160}
        value={seq}
        onChange={(e) => setSeq(e.target.value)}
      />
      <Label labelFor="seal-hash">Hash (64 characters)</Label>
      <Textfield
        id="seal-hash"
        name="seal-hash"
        maxLength={64}
        value={hash}
        onChange={(e) => setHash(e.target.value)}
      />
      <Inline>
        <LoadingButton
          isLoading={busy}
          isDisabled={busy || seq.trim() === '' || hash.trim() === ''}
          onClick={check}
        >
          Check a seal
        </LoadingButton>
      </Inline>
      {answer ? (
        <SectionMessage appearance={answer.tone}>
          <Text>{answer.text}</Text>
        </SectionMessage>
      ) : null}
    </Stack>
  );
}

function LedgerTab({ paths }: { paths: AdminPagePaths | null }) {
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState<'search' | 'verify' | null>(null);
  const [result, setResult] = useState<Loadable<Ready<LedgerSearchResponse>> | null>(null);
  const [verify, setVerify] = useState<{
    tone: 'success' | 'information' | 'error';
    text: string;
  } | null>(null);

  const search = async () => {
    setBusy('search');
    setResult({ state: 'loading' });
    try {
      const r = await call<LedgerSearchResponse>('searchLedger', { issueKey: key });
      setResult(isFailure(r) ? { state: 'error', message: r.error } : { state: 'ready', value: r });
    } catch (e) {
      setResult({ state: 'error', message: errorText(e) });
    } finally {
      setBusy(null);
    }
  };

  const runVerify = async () => {
    setBusy('verify');
    try {
      const r = await call<VerifyResponse>('verifyLedger');
      setVerify(isFailure(r) ? { tone: 'error', text: r.error } : verifyChainText(r, formatTime));
    } catch (e) {
      setVerify({ tone: 'error', text: errorText(e) });
    } finally {
      setBusy(null);
    }
  };

  return (
    <Stack space="space.200">
      <Heading as="h3" size="small">
        Verify chain
      </Heading>
      <Text>
        Recomputes every ledger entry's hash in order and checks that the chain reaches its recorded
        head. Long ledgers are checked in steps: run it again to continue.
      </Text>
      <Inline space="space.100">
        <LoadingButton isLoading={busy === 'verify'} isDisabled={busy !== null} onClick={runVerify}>
          Verify chain
        </LoadingButton>
      </Inline>
      {verify ? (
        <SectionMessage appearance={verify.tone}>
          <Text>{verify.text}</Text>
        </SectionMessage>
      ) : null}
      <CheckSeal />
      <Heading as="h3" size="small">
        Search by request
      </Heading>
      <Stack space="space.050">
        <Label labelFor="ledger-key">Request key</Label>
        <Inline space="space.100" alignBlock="center">
          <Textfield
            id="ledger-key"
            name="ledger-key"
            placeholder="ITH-42"
            maxLength={64}
            value={key}
            onChange={(e) => setKey(e.target.value)}
          />
          <LoadingButton
            appearance="primary"
            isLoading={busy === 'search'}
            isDisabled={busy !== null || key.trim() === ''}
            onClick={search}
          >
            Search
          </LoadingButton>
        </Inline>
      </Stack>
      {result === null ? (
        <Text>Enter the key of a sensitive request to see its ledger entries.</Text>
      ) : result.state === 'loading' ? (
        <Loading label="Reading the ledger" />
      ) : result.state === 'error' ? (
        <SectionMessage appearance="error">
          <Text>{result.message}</Text>
        </SectionMessage>
      ) : !result.value.found ? (
        <SectionMessage appearance="information">
          <Text>{`${result.value.issueKey} has no Countersign check.`}</Text>
        </SectionMessage>
      ) : (
        <Stack space="space.100">
          <Inline space="space.100" alignBlock="center">
            {result.value.purgedAtMs !== null ? (
              <Text>{`${result.value.issueKey}: purged`}</Text>
            ) : (
              <Text>{`${result.value.issueKey}: ${result.value.status ?? ''}, ${result.value.tier ?? ''}`}</Text>
            )}
            {result.value.demo ? <Lozenge appearance="moved">Demo</Lozenge> : null}
          </Inline>
          {result.value.purgedAtMs !== null ? (
            <SectionMessage appearance="information">
              <Text>{`Purged under the retention policy on ${formatTime(result.value.purgedAtMs)}. The ledger keeps its history.`}</Text>
            </SectionMessage>
          ) : null}
          <LedgerTable rows={result.value.entries} />
          {result.value.capped ? <Text>Showing the newest 100 entries.</Text> : null}
        </Stack>
      )}
      <ExportPointer paths={paths} />
    </Stack>
  );
}

// ---------- links to the admin pages (D77) ----------

/** Setup is Countersign's Configure page, which has no item in the Apps sidebar. */
function SettingsPointer({ paths }: { paths: AdminPagePaths | null }) {
  return (
    <Text>
      {'Settings: open '}
      {paths ? <Link href={paths.configure}>{SETUP_LINK_TEXT}</Link> : SETUP_LINK_TEXT}
      {'.'}
    </Text>
  );
}

/** Exports moved to a Custom UI page, which can download files and write the clipboard. */
function ExportPointer({ paths }: { paths: AdminPagePaths | null }) {
  return (
    <Stack space="space.100">
      <Heading as="h3" size="small">
        Export entries
      </Heading>
      <Text>
        {'Export the ledger as a file on the '}
        {paths ? (
          <Link href={paths.ledgerExport}>{LEDGER_EXPORT_PAGE_NAME}</Link>
        ) : (
          LEDGER_EXPORT_PAGE_NAME
        )}
        {'.'}
      </Text>
    </Stack>
  );
}

// ---------- Campaigns ----------

function lockdownCell(c: CampaignView): string {
  if (c.lockdownUntilMs === null) return 'No lockdown';
  if (c.endedAtMs !== null) return `Ended ${formatTime(c.endedAtMs)}`;
  return `Until ${formatTime(c.lockdownUntilMs)}`;
}

function CampaignsTab({ source }: { source: MetricSource }) {
  const [data, setData] = useState<Loadable<Ready<CampaignsResponse>>>({ state: 'loading' });
  const load = useCallback(async () => {
    setData({ state: 'loading' });
    try {
      const r = await call<CampaignsResponse>('listCampaigns', { source });
      setData(isFailure(r) ? { state: 'error', message: r.error } : { state: 'ready', value: r });
    } catch (e) {
      setData({ state: 'error', message: errorText(e) });
    }
  }, [source]);
  useEffect(() => {
    void load();
  }, [load]);

  if (data.state === 'loading') return <Loading label="Loading campaigns" />;
  if (data.state === 'error') return <Failed message={data.message} onRetry={load} />;
  const { campaigns, lockdown } = data.value;
  return (
    <Stack space="space.200">
      <DemoBanner source={source} />
      {source === 'live' ? <LockdownBanner lockdown={lockdown} /> : null}
      <Text>
        The radar looks for patterns across requests when a check is created or denied and when a
        caller's number is recorded. Demo requests never count.
      </Text>
      <DynamicTable
        caption={demoTitle('Campaign alerts, last 90 days', source)}
        head={{
          cells: [
            { key: 'when', content: 'Detected' },
            { key: 'rule', content: 'Rule' },
            { key: 'count', content: 'Seen' },
            { key: 'checks', content: 'Checks' },
            { key: 'lockdown', content: 'Lockdown' },
          ],
        }}
        rows={campaigns.map((c) => ({
          key: c.id,
          cells: [
            { key: 'when', content: <Text>{formatTime(c.createdAtMs)}</Text> },
            { key: 'rule', content: <Text>{`${c.rule}: ${c.ruleText}`}</Text> },
            { key: 'count', content: <Text>{String(c.count)}</Text> },
            { key: 'checks', content: <Text>{String(c.checkIds.length)}</Text> },
            { key: 'lockdown', content: <Text>{lockdownCell(c)}</Text> },
          ],
        }))}
        emptyView={<Text>No campaign alerts in the last 90 days.</Text>}
      />
    </Stack>
  );
}

// ---------- the page ----------

function Dashboard() {
  const [source, setSource] = useState<MetricSource | null>(null);
  const [days, setDays] = useState(30);
  const [data, setData] = useState<Loadable<Ready<OverviewResponse>>>({ state: 'loading' });
  const paths = adminPagePaths(useProductContext()?.environmentId);

  const load = useCallback(async () => {
    setData({ state: 'loading' });
    try {
      const r = await call<OverviewResponse>('getOverview', {
        ...(source ? { source } : {}),
        days,
      });
      if (isFailure(r)) {
        setData({ state: 'error', message: r.error });
        return;
      }
      setData({ state: 'ready', value: r });
      if (!source) setSource(r.source);
    } catch (e) {
      setData({ state: 'error', message: errorText(e) });
    }
  }, [source, days]);
  useEffect(() => {
    void load();
  }, [load]);

  const shown = source ?? 'live';
  return (
    <Stack space="space.200">
      <SettingsPointer paths={paths} />
      <Inline space="space.200" alignBlock="end" shouldWrap>
        <Stack space="space.050">
          <Label labelFor="dash-source">Data</Label>
          <Select
            inputId="dash-source"
            options={SOURCE_OPTIONS}
            value={SOURCE_OPTIONS.find((o) => o.value === shown)}
            onChange={(o: Option<MetricSource> | null) => o && setSource(o.value)}
          />
        </Stack>
        <Stack space="space.050">
          <Label labelFor="dash-range">Range</Label>
          <Select
            inputId="dash-range"
            options={RANGE_OPTIONS}
            value={RANGE_OPTIONS.find((o) => o.value === days)}
            onChange={(o: Option<number> | null) => o && setDays(o.value)}
          />
        </Stack>
      </Inline>
      <Tabs id="countersign-dashboard">
        <TabList>
          <Tab>Overview</Tab>
          <Tab>Ledger</Tab>
          <Tab>Campaigns</Tab>
        </TabList>
        <TabPanel>
          <Box paddingBlock="space.200">
            {data.state === 'loading' ? (
              <Loading label="Loading the numbers" />
            ) : data.state === 'error' ? (
              <Failed message={data.message} onRetry={load} />
            ) : (
              <Overview data={data.value} source={data.value.source} />
            )}
          </Box>
        </TabPanel>
        <TabPanel>
          <Box paddingBlock="space.200">
            <LedgerTab paths={paths} />
          </Box>
        </TabPanel>
        <TabPanel>
          <Box paddingBlock="space.200">
            <CampaignsTab source={shown} />
          </Box>
        </TabPanel>
      </Tabs>
    </Stack>
  );
}

ForgeReconciler.render(
  <React.StrictMode>
    <Dashboard />
  </React.StrictMode>,
);
