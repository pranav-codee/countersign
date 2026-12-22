import { invoke } from '@forge/bridge';

type InvokePayload = NonNullable<Parameters<typeof invoke>[1]>;

/** Typed wrapper around invoke. The response shapes live in src/forge/contracts.ts. */
export async function call<T>(functionKey: string, payload: object = {}): Promise<T> {
  return (await invoke<T>(functionKey, { ...payload } as InvokePayload)) as T;
}

// errorText lives in errors.ts so code without the bridge (the export page's tests) can use it.
export { errorText } from './errors';

export type Loadable<T> =
  { state: 'loading' } | { state: 'error'; message: string } | { state: 'ready'; value: T };

export function formatTime(ms: number): string {
  return new Date(ms).toLocaleString(undefined, {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function formatClock(ms: number): string {
  return new Date(ms).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}
