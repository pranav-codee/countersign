// A UI Kit resource is bundled for the browser: it can't resolve Node built-ins such as crypto,
// nor the server-only Forge packages. forge deploy failed on 13 Dec because the agent panel
// reached crypto through core/callback.ts. This follows every value import (type-only imports
// are erased) from each resource in manifest.yml and lists anything a browser bundle can't load.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { builtinModules } from 'node:module';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..', '..');
const NODE_BUILTINS = new Set(builtinModules);
const SERVER_ONLY = ['@forge/api', '@forge/events', '@forge/kvs', '@forge/resolver', '@forge/sql'];

const IMPORT =
  /^\s*(?:import|export)(?!\s+type\b)[^'";]*?\bfrom\s+['"]([^'"]+)['"]|^\s*import\s+['"]([^'"]+)['"]/gm;

function resources(): string[] {
  const manifest = readFileSync(join(ROOT, 'manifest.yml'), 'utf8');
  return [...manifest.matchAll(/^\s+path:\s*(src\/ui\/\S+\.tsx?)\s*$/gm)].map((m) => m[1] ?? '');
}

function resolveLocal(from: string, spec: string): string | null {
  const base = resolve(dirname(from), spec);
  for (const candidate of [`${base}.ts`, `${base}.tsx`, join(base, 'index.ts')]) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function forbidden(spec: string): boolean {
  if (spec.startsWith('node:') || NODE_BUILTINS.has(spec.split('/')[0] ?? spec)) return true;
  return SERVER_ONLY.some((p) => spec === p || spec.startsWith(`${p}/`));
}

/** "module via a > b > c" for every forbidden import reachable from the entry. */
function unbundleable(entry: string): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  const stack: { file: string; path: string[] }[] = [{ file: join(ROOT, entry), path: [entry] }];
  while (stack.length > 0) {
    const { file, path } = stack.pop() as { file: string; path: string[] };
    if (seen.has(file)) continue;
    seen.add(file);
    for (const m of readFileSync(file, 'utf8').matchAll(IMPORT)) {
      const spec = m[1] ?? m[2] ?? '';
      if (spec.startsWith('.')) {
        const next = resolveLocal(file, spec);
        if (next) stack.push({ file: next, path: [...path, relative(ROOT, next)] });
      } else if (forbidden(spec)) {
        found.push(`${spec} via ${path.join(' > ')}`);
      }
    }
  }
  return found;
}

describe('UI Kit resources bundle for the browser', () => {
  it('finds the four resources in the manifest', () => {
    expect(resources()).toEqual([
      'src/ui/agent-panel.tsx',
      'src/ui/portal-panel.tsx',
      'src/ui/admin-page.tsx',
      'src/ui/dashboard.tsx',
    ]);
  });

  it.each(resources())('%s reaches no Node built-in and no server-only Forge package', (entry) => {
    expect(unbundleable(entry)).toEqual([]);
  });

  it('the Custom UI ledger export page (D77) reaches neither', () => {
    expect(unbundleable('static/ledger-export/src/main.tsx')).toEqual([]);
  });

  it('the scan sees through to Node crypto (it would have caught the 13 Dec failure)', () => {
    // core/callbackTag.ts is server only and uses crypto; the scan must report it.
    expect(unbundleable('src/core/callbackTag.ts')).toEqual(['crypto via src/core/callbackTag.ts']);
  });
});
