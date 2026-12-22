// Canonical JSON for the ledger hash (D16): sorted keys, no whitespace, integers only, strings
// as JSON.stringify writes them. Its own module, with no Node imports, so the dashboard can build
// export files in the browser (D74); scripts/verify-ledger.mjs repeats it for anyone to check.

export type JsonValue = string | number | boolean | null | JsonValue[] | { [k: string]: JsonValue };
export type JsonObject = { [k: string]: JsonValue };

/** JSON with sorted keys and no whitespace. Rejects undefined, NaN, Infinity and non-integers. */
export function canonicalJson(value: unknown): string {
  if (value === null) return 'null';
  switch (typeof value) {
    case 'string':
      return JSON.stringify(value);
    case 'boolean':
      return value ? 'true' : 'false';
    case 'number':
      if (!Number.isFinite(value)) throw new Error('canonicalJson: non-finite number');
      if (!Number.isInteger(value)) throw new Error('canonicalJson: non-integer number');
      return String(value);
    case 'object': {
      if (Array.isArray(value)) {
        return `[${value.map((v) => canonicalJson(v)).join(',')}]`;
      }
      const record = value as Record<string, unknown>;
      const keys = Object.keys(record).sort();
      const parts = keys.map((k) => {
        if (record[k] === undefined) throw new Error(`canonicalJson: undefined at "${k}"`);
        return `${JSON.stringify(k)}:${canonicalJson(record[k])}`;
      });
      return `{${parts.join(',')}}`;
    }
    default:
      throw new Error(`canonicalJson: unsupported type ${typeof value}`);
  }
}
