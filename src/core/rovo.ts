// The Countersign Rovo agent as the panel opens it (PHASE3-PLAN 4.1). The key and name must match
// manifest.yml's rovo:agent entry; tests/forge/manifest.test.ts checks that they do.
export const AGENT_KEY = 'countersign-agent';
export const AGENT_NAME = 'Countersign';

/** The first question the "Ask Countersign" button puts to the agent. */
export function askPrompt(issueKey: string): string {
  return `What does ${issueKey} need before it can be resolved?`;
}
