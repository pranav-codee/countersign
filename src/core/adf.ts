// Plain text from Atlassian Document Format (the v3 API's rich-text description), for the cue
// reader. Only text nodes are kept; blocks are separated by a newline so words from separate
// paragraphs never join into a phrase. Anything that isn't ADF gives an empty string, and a
// string is returned as it is (the v2 API's plain description).

const BLOCKS = new Set([
  'paragraph',
  'heading',
  'blockquote',
  'listItem',
  'codeBlock',
  'panel',
  'tableCell',
  'tableHeader',
  'rule',
]);

/** Deeper nesting than this is ignored, so a hostile document can't exhaust the stack. */
const MAX_DEPTH = 40;

export function adfToText(doc: unknown, maxLength = 10_000): string {
  if (typeof doc === 'string') return doc.slice(0, maxLength);
  const parts: string[] = [];
  let length = 0;
  const walk = (node: unknown, depth: number): void => {
    if (length >= maxLength || depth > MAX_DEPTH) return;
    if (typeof node !== 'object' || node === null) return;
    const n = node as { type?: unknown; text?: unknown; content?: unknown };
    if (n.type === 'text' && typeof n.text === 'string') {
      parts.push(n.text);
      length += n.text.length;
      return;
    }
    if (n.type === 'hardBreak') parts.push('\n');
    if (Array.isArray(n.content)) for (const child of n.content) walk(child, depth + 1);
    if (typeof n.type === 'string' && BLOCKS.has(n.type)) parts.push('\n');
  };
  walk(doc, 0);
  return parts
    .join('')
    .replace(/\n{2,}/g, '\n')
    .trim()
    .slice(0, maxLength);
}

/** A minimal ADF document: one paragraph of plain text per line (the v3 API's rich text). */
export function paragraphsToAdf(lines: readonly string[]): {
  type: 'doc';
  version: 1;
  content: { type: 'paragraph'; content: { type: 'text'; text: string }[] }[];
} {
  return {
    type: 'doc',
    version: 1,
    content: lines
      .filter((l) => l.length > 0)
      .map((text) => ({ type: 'paragraph' as const, content: [{ type: 'text' as const, text }] })),
  };
}
