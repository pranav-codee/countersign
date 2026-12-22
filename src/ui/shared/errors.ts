// The message a page shows for a thrown error. No Forge imports: @forge/bridge can't load in Node.
export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : 'Something went wrong. Check forge logs.';
}
