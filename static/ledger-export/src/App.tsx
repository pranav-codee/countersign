// The Countersign ledger export page (D77; Custom UI, Jira admins only). The same controls the
// dashboard's UI Kit card had, plus a real Download and Copy. Styling comes only from styles.css
// (Atlassian design tokens), never from style attributes, so Forge's default CSP is enough.
import React, { useEffect, useState } from 'react';
import type { ExportFormat, ExportKind } from '../../../src/core/ledgerExport';
import { router, view } from '@forge/bridge';
import { SETUP_LINK_TEXT } from '../../../src/core/adminPages';
import { call } from '../../../src/ui/shared/call';
import {
  browserDownloadEnv,
  copyText,
  COPY_SHOWN_MS,
  pageClipboard,
  startDownload,
  type CopyOutcome,
} from './browser';
import { setupPath } from './settings';
import {
  CAPPED_NOTE,
  FORMAT_LABELS,
  KIND_LABELS,
  fileHint,
  runExport,
  summaryLine,
  type ExportReady,
  type ExportState,
} from './run';

function Choice<T extends string>({
  name,
  value,
  checked,
  label,
  disabled,
  onPick,
}: {
  name: string;
  value: T;
  checked: boolean;
  label: string;
  disabled: boolean;
  onPick: (value: T) => void;
}) {
  return (
    <label className="choice">
      <input
        type="radio"
        name={name}
        value={value}
        checked={checked}
        disabled={disabled}
        onChange={() => onPick(value)}
      />
      <span>{label}</span>
    </label>
  );
}

function Result({ ready }: { ready: ExportReady }) {
  const [note, setNote] = useState<CopyOutcome | null>(null);
  useEffect(() => {
    if (!note?.ok) return undefined;
    const timer = window.setTimeout(() => setNote(null), COPY_SHOWN_MS);
    return () => window.clearTimeout(timer);
  }, [note]);

  const { file } = ready;
  // Both run inside the click: the browser call comes before any await.
  const download = () => startDownload(file, browserDownloadEnv());
  const copy = async () =>
    setNote(
      await copyText(file.text, file.fileName, pageClipboard(), (line) => console.warn(line)),
    );

  return (
    <section className="result" aria-labelledby="result-title">
      <h2 id="result-title" className="visually-hidden">
        Export ready
      </h2>
      <p className="summary">{summaryLine(ready)}</p>
      <p className="file-name">
        <code>{file.fileName}</code>
      </p>
      {ready.capped ? <p>{CAPPED_NOTE}</p> : null}
      <div className="actions">
        <button type="button" className="button primary" onClick={download}>
          Download
        </button>
        <button type="button" className="button" onClick={() => void copy()}>
          Copy
        </button>
      </div>
      <div aria-live="polite">
        {note ? (
          <p className={note.ok ? 'message success' : 'message warning'}>{note.message}</p>
        ) : null}
      </div>
      <p className="hint">{fileHint(file)}</p>
    </section>
  );
}

function Status({ run }: { run: ExportState }) {
  switch (run.state) {
    case 'idle':
      return <p className="hint">Choose what to export, then select Prepare export.</p>;
    case 'running':
      return (
        <div className="progress">
          <label htmlFor="export-progress">
            {run.total > 0 ? `Reading ${run.done} of ${run.total} entries` : 'Starting the export'}
          </label>
          {run.total > 0 ? (
            <progress id="export-progress" max={run.total} value={Math.min(run.done, run.total)} />
          ) : (
            <progress id="export-progress" />
          )}
        </div>
      );
    case 'empty':
      return <p className="message information">{run.message}</p>;
    case 'error':
      return (
        <p className="message error" role="alert">
          {run.message}
        </p>
      );
    case 'ready':
      return <Result key={run.seal.hash} ready={run} />;
  }
}

/**
 * "Settings: open Countersign's Configure page." The page runs in its own frame, so the link asks
 * Jira to navigate (bridge router, which doesn't prompt for an address on this site). Plain text
 * until the address is known, or if it can't be worked out.
 */
function SettingsPointer() {
  const [path, setPath] = useState<string | null>(null);
  useEffect(() => {
    let shown = true;
    void setupPath(() => view.getContext()).then((p) => {
      if (shown) setPath(p);
    });
    return () => {
      shown = false;
    };
  }, []);
  const open = () => {
    if (path) router.navigate(path).catch(() => console.warn('Ledger export: link not opened'));
  };
  return (
    <p className="hint">
      {'Settings: open '}
      {path ? (
        <button type="button" className="link" onClick={open}>
          {SETUP_LINK_TEXT}
        </button>
      ) : (
        SETUP_LINK_TEXT
      )}
      {'.'}
    </p>
  );
}

export function App() {
  const [kind, setKind] = useState<ExportKind>('request');
  const [format, setFormat] = useState<ExportFormat>('json');
  const [issueKey, setIssueKey] = useState('');
  const [fromSeq, setFromSeq] = useState('');
  const [toSeq, setToSeq] = useState('');
  const [run, setRun] = useState<ExportState>({ state: 'idle' });

  const running = run.state === 'running';
  const canPrepare = !running && (kind === 'range' || issueKey.trim() !== '');

  const prepare = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!canPrepare) return;
    setRun(await runExport({ kind, format, issueKey, fromSeq, toSeq }, call, setRun));
  };

  return (
    <main className="page">
      <SettingsPointer />
      <p className="lede">
        Export one request&apos;s entries or a range of the chain. Each export is sealed with its
        own ledger entry. People appear as opaque references, never names; a reason typed before
        version 4.9 appears as it was written.
      </p>
      <p className="hint">
        The verifier script shows that a JSON export is consistent, not that it is genuine: anyone
        can rebuild a consistent file. To prove one, look up its seal on the Countersign dashboard,
        Ledger tab, Check a seal.
      </p>
      <form className="card" onSubmit={(e) => void prepare(e)}>
        <fieldset>
          <legend>What to export</legend>
          {(['request', 'range'] as const).map((k) => (
            <Choice
              key={k}
              name="export-kind"
              value={k}
              checked={kind === k}
              label={KIND_LABELS[k]}
              disabled={running}
              onPick={setKind}
            />
          ))}
        </fieldset>
        {kind === 'request' ? (
          <div className="field">
            <label htmlFor="export-key">Request key</label>
            <input
              id="export-key"
              type="text"
              placeholder="ITH-42"
              maxLength={64}
              autoComplete="off"
              value={issueKey}
              disabled={running}
              onChange={(e) => setIssueKey(e.target.value)}
            />
          </div>
        ) : (
          <div className="row">
            <div className="field">
              <label htmlFor="export-from">From entry</label>
              <input
                id="export-from"
                type="number"
                min={1}
                placeholder="Oldest of the last 5,000"
                value={fromSeq}
                disabled={running}
                onChange={(e) => setFromSeq(e.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="export-to">To entry</label>
              <input
                id="export-to"
                type="number"
                min={1}
                placeholder="Newest"
                value={toSeq}
                disabled={running}
                onChange={(e) => setToSeq(e.target.value)}
              />
            </div>
          </div>
        )}
        <fieldset>
          <legend>Format</legend>
          {(['json', 'csv'] as const).map((f) => (
            <Choice
              key={f}
              name="export-format"
              value={f}
              checked={format === f}
              label={FORMAT_LABELS[f]}
              disabled={running}
              onPick={setFormat}
            />
          ))}
        </fieldset>
        <div className="actions">
          <button type="submit" className="button primary" disabled={!canPrepare}>
            {running ? 'Preparing…' : 'Prepare export'}
          </button>
        </div>
      </form>
      <div aria-live="polite">
        <Status run={run} />
      </div>
    </main>
  );
}
