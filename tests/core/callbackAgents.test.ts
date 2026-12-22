// Audit finding 12: D34's callback rule reads one helper. A literal empty list at a call site
// would silently keep the rule off after step 5 builds callbacks.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = join(__dirname, '..', '..', 'src');

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : [path];
  });
}

describe('callback agents come from one place (audit finding 12)', () => {
  it('no call site passes a literal empty list', () => {
    const hits = files(SRC).filter((path) =>
      /callbackAgentIds:\s*\[\s*\]/.test(readFileSync(path, 'utf8')),
    );
    expect(hits).toEqual([]);
  });

  it('every call site reads the helper', () => {
    const uses = files(SRC)
      .map((path) => readFileSync(path, 'utf8'))
      .join('\n')
      .match(/callbackAgentIds: await callbackAgentIds\(/g);
    // Manager send, manager answer, the panel (step 4); the vouch's shortlist and send (D60).
    expect(uses?.length).toBe(5);
  });
});
