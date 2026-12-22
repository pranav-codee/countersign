// Phase 3: the manifest's Rovo wiring. Mutation-checked: an MCP tool or skill dependency beyond
// the four, a tool whose key or name says it approves, verifies, enters a code, withdraws or
// overrides, or a fifth action (the P9 diagnostics one was deleted, audit C section 12), fails here.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { AGENT_KEY, AGENT_NAME } from '../../src/core/rovo';

const ROOT = join(__dirname, '..', '..');
const RAW = readFileSync(join(ROOT, 'manifest.yml'), 'utf8');

interface Action {
  key: string;
  name: string;
  function: string;
  actionVerb: string;
  description: string;
  inputs?: Record<string, { type: string; required: boolean }>;
}
interface Manifest {
  app: { rovo?: { tag: string; description: string; keywords: string[] } };
  permissions: { scopes: string[]; external?: unknown };
  resources: { key: string; path: string }[];
  modules: {
    'rovo:agent': {
      key: string;
      name: string;
      prompt: string;
      actions: string[];
      skills: string[];
    }[];
    action: Action[];
    'rovo:skill': { key: string; source: { dir: string }; dependencies: { tools: string[] } }[];
    'rovo:mcp': { key: string; name: string; tools: string[] }[];
    function: { key: string; handler: string }[];
  };
}

const manifest = parse(RAW) as Manifest;
const TOOLS = ['get-status', 'explain-risk', 'start-check', 'report-impersonation'];
const FORBIDDEN = /approve|verify|code|withdraw|override|waive|bypass/i;

function only<T>(list: readonly T[] | undefined, what: string): T {
  const first = list?.[0];
  if (first === undefined) throw new Error(`manifest.yml has no ${what}`);
  return first;
}

const agent = only(manifest.modules['rovo:agent'], 'rovo:agent');
const skill = only(manifest.modules['rovo:skill'], 'rovo:skill');
const mcp = only(manifest.modules['rovo:mcp'], 'rovo:mcp');
const actions = manifest.modules.action;

function frontmatter(path: string): Record<string, string> {
  const text = readFileSync(path, 'utf8');
  const block = /^---\n([\s\S]*?)\n---/.exec(text.replace(/\r\n/g, '\n'))?.[1] ?? '';
  return parse(block) as Record<string, string>;
}

describe('the Countersign agent', () => {
  it('matches the key and name the panel opens', () => {
    expect(manifest.modules['rovo:agent']).toHaveLength(1);
    expect(agent.key).toBe(AGENT_KEY);
    expect(agent.name).toBe(AGENT_NAME);
    expect(agent.name.length).toBeLessThanOrEqual(30);
  });

  it('reads its prompt from the resource file', () => {
    const m = /^resource:([^;]+);(.+)$/.exec(agent.prompt ?? '');
    const resource = manifest.resources.find((r) => r.key === m?.[1]);
    expect(resource).toBeDefined();
    expect(existsSync(join(ROOT, resource?.path ?? '', m?.[2] ?? ''))).toBe(true);
  });

  it('lists exactly the four tools, and nothing of the diagnostics action is left', () => {
    expect(agent.actions).toEqual(TOOLS);
    expect(actions.map((a) => a.key)).toEqual(TOOLS);
    expect(RAW).not.toMatch(/diagnostics/i);
    expect(agent.skills).toEqual([skill?.key]);
  });
});

describe('actions', () => {
  it('no tool approves, verifies, enters a code, withdraws or overrides (M)', () => {
    for (const a of actions) {
      expect(a.key).not.toMatch(FORBIDDEN);
      expect(a.name).not.toMatch(FORBIDDEN);
    }
    for (const t of [...mcp.tools, ...skill.dependencies.tools]) expect(t).not.toMatch(FORBIDDEN);
  });

  it('no action, skill or MCP entry offers an override: only the panel can ask (D87, M)', () => {
    const functions = actions.map((a) => a.function);
    expect(new Set(functions).size).toBe(functions.length);
    expect(JSON.stringify([actions, mcp, skill])).not.toMatch(/overrid/i);
  });

  it('read tools are GET and write tools CREATE', () => {
    const verb = Object.fromEntries(actions.map((a) => [a.key, a.actionVerb]));
    expect(verb).toEqual({
      'get-status': 'GET',
      'explain-risk': 'GET',
      'start-check': 'CREATE',
      'report-impersonation': 'CREATE',
    });
  });

  it('no input names a person: identity comes only from context (M)', () => {
    for (const a of actions) {
      for (const name of Object.keys(a.inputs ?? {})) {
        expect(['issueKey', 'factor', 'reason']).toContain(name);
      }
    }
  });

  it('every action runs a function the app exports', () => {
    const index = readFileSync(join(ROOT, 'src', 'index.ts'), 'utf8');
    const fns = new Map(manifest.modules.function.map((f) => [f.key, f.handler]));
    for (const a of actions) {
      const handler = fns.get(a.function);
      expect(handler).toMatch(/^index\./);
      expect(index).toMatch(new RegExp(`\\b${handler?.slice('index.'.length)}\\b`));
    }
  });

  it('descriptions state the protocol (F9)', () => {
    const byKey = Object.fromEntries(actions.map((a) => [a.key, a.description]));
    expect(byKey['get-status']).toMatch(/^Call first/);
    expect(byKey['start-check']).toMatch(/Call get-status first/);
    expect(byKey['start-check']).toMatch(/never verifies anyone/);
    expect(byKey['start-check']).toMatch(/goes to the account owner's help center/);
    expect(byKey['start-check']).toMatch(/a person types it into the Countersign panel/);
    expect(byKey['start-check']).not.toMatch(/ask the caller to open/i);
  });
});

describe('skill and MCP', () => {
  it('both expose exactly the four tools (M)', () => {
    expect([...mcp.tools].sort()).toEqual([...TOOLS].sort());
    expect([...skill.dependencies.tools].sort()).toEqual([...TOOLS].sort());
    expect(manifest.modules['rovo:mcp']).toHaveLength(1);
    expect(mcp.name.length).toBeLessThanOrEqual(30);
    for (const t of mcp.tools) expect(t.length).toBeLessThan(64);
  });

  it("SKILL.md's frontmatter matches the platform's rules", () => {
    const dir = join(ROOT, skill.source.dir);
    const fm = frontmatter(join(dir, 'SKILL.md'));
    const name = String(fm.name);
    const description = String(fm.description);
    expect(name).toBe(skill.source.dir.split('/').pop());
    expect(name.length).toBeLessThanOrEqual(55);
    expect(description.length).toBeGreaterThanOrEqual(50);
    expect(description.length).toBeLessThanOrEqual(1024);
    const allowed = String(fm['allowed-tools']).split(/\s+/);
    for (const t of skill.dependencies.tools) expect(allowed).toContain(t);
    const lines = readFileSync(join(dir, 'SKILL.md'), 'utf8').split(/\r?\n/).length;
    expect(lines).toBeLessThanOrEqual(500);
  });

  it('app.rovo is within its limits', () => {
    const rovo = manifest.app.rovo;
    if (!rovo) throw new Error('manifest.yml has no app.rovo');
    expect(rovo.tag.length).toBeLessThanOrEqual(8);
    expect(rovo.description.length).toBeLessThanOrEqual(100);
    expect(rovo.keywords.join('').length).toBeLessThanOrEqual(50);
  });
});

describe('permissions', () => {
  it('adds the two graph scopes and no egress', () => {
    expect(manifest.permissions.scopes).toEqual(
      expect.arrayContaining(['read:graph:user:atlassian', 'read:graph:team:atlassian']),
    );
    expect(manifest.permissions.external).toBeUndefined();
    expect(RAW).not.toMatch(/^\s*llm:/m);
  });
});

describe('forge lint limits', () => {
  it('every string value in manifest.yml is at most 255 characters', () => {
    const tooLong: string[] = [];
    const walk = (value: unknown, path: string): void => {
      if (typeof value === 'string') {
        if (value.length > 255) tooLong.push(`${path} (${value.length})`);
      } else if (Array.isArray(value)) {
        value.forEach((v, i) => walk(v, `${path}[${i}]`));
      } else if (value && typeof value === 'object') {
        for (const [k, v] of Object.entries(value)) walk(v, path ? `${path}.${k}` : k);
      }
    };
    walk(parse(RAW), '');
    expect(tooLong).toEqual([]);
  });
});

describe('the owner check is answered by the account owner (item 2)', () => {
  it('the prompt and the skill send it to the owner, never to the caller', () => {
    for (const file of [
      join(ROOT, 'resource', 'agent', 'prompt.txt'),
      join(ROOT, 'skills', 'verification-protocol', 'SKILL.md'),
    ]) {
      const text = readFileSync(file, 'utf8');
      expect(text).toContain("the account owner's help center, never to the caller");
      expect(text).not.toMatch(
        /ask the caller to open|the requester answers in their help center/i,
      );
    }
  });
});
