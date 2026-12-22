// The ledger table and the lockdown banner, shared by the agent panel and the dashboard.
import React from 'react';
import { DynamicTable, SectionMessage, Text, User } from '@forge/react';
import { formatTime } from './call';
import { LOCKDOWN_TEXT } from '../../core/radar';
import type { LedgerView, LockdownView } from '../../forge/contracts';

export function LedgerTable({
  rows,
  emptyText = 'No ledger entries for this request yet.',
}: {
  rows: LedgerView[];
  emptyText?: string;
}) {
  return (
    <DynamicTable
      head={{
        cells: [
          { key: 'time', content: 'Time' },
          { key: 'event', content: 'Event' },
          { key: 'by', content: 'By' },
          { key: 'hash', content: 'Hash' },
        ],
      }}
      rows={rows.map((r) => ({
        key: String(r.seq),
        cells: [
          { key: 'time', content: <Text>{formatTime(r.createdAtMs)}</Text> },
          { key: 'event', content: <Text>{r.summary}</Text> },
          {
            key: 'by',
            content: r.actorAccountId ? (
              <User accountId={r.actorAccountId} />
            ) : (
              <Text>{r.actorErased ? 'Erased person' : 'Countersign'}</Text>
            ),
          },
          { key: 'hash', content: <Text>{`#${r.seq} ${r.hashShort}`}</Text> },
        ],
      }))}
      emptyView={<Text>{emptyText}</Text>}
    />
  );
}

/** D64: shown while a campaign lockdown runs. Times are in the viewer's own zone. */
export function LockdownBanner({ lockdown }: { lockdown: LockdownView | null | undefined }) {
  if (!lockdown) return null;
  return (
    <SectionMessage appearance="error" title={LOCKDOWN_TEXT.title}>
      <Text>{LOCKDOWN_TEXT.body(formatTime(lockdown.untilMs), lockdown.rule)}</Text>
    </SectionMessage>
  );
}
