import { describe, expect, it } from 'vitest';
import { chooseCloseTransition, type TransitionOption } from '../../src/core/transitions';

const resolution = {
  key: 'resolution',
  allowedValues: [
    { id: '10000', name: 'Done' },
    { id: '10001', name: "Won't Do" },
    { id: '10002', name: 'Declined' },
  ],
};
const options: TransitionOption[] = [
  { id: '11', name: 'Start work', toCategory: 'indeterminate', requiredFields: [] },
  { id: '761', name: 'Resolve', toCategory: 'done', requiredFields: [resolution] },
  { id: '901', name: 'Cancel request', toCategory: 'done', requiredFields: [] },
];

describe('chooseCloseTransition', () => {
  it('resolves a passed confirmation, filling the resolution', () => {
    expect(chooseCloseTransition(options, 'passed')).toEqual({
      id: '761',
      fields: { resolution: { id: '10000' } },
    });
  });

  it('cancels any other outcome', () => {
    expect(chooseCloseTransition(options, 'other')).toEqual({ id: '901' });
  });

  it('falls back to any transition to done, and skips ones with fields it cannot fill', () => {
    const odd: TransitionOption[] = [
      {
        id: '1',
        name: 'Close',
        toCategory: 'done',
        requiredFields: [{ key: 'customfield_1', allowedValues: [] }],
      },
      { id: '2', name: 'Finish', toCategory: 'done', requiredFields: [] },
    ];
    expect(chooseCloseTransition(odd, 'passed')).toEqual({ id: '2' });
  });

  it('returns null when nothing reaches a done status', () => {
    expect(chooseCloseTransition([options[0] as TransitionOption], 'other')).toBeNull();
  });
});
