import { describe, expect, it } from 'vitest';
import { adfToText } from '../../src/core/adf';

const doc = (...content: unknown[]) => ({ type: 'doc', version: 1, content });
const p = (...texts: string[]) => ({
  type: 'paragraph',
  content: texts.map((text) => ({ type: 'text', text })),
});

describe('adfToText', () => {
  it('joins text nodes and separates paragraphs', () => {
    expect(adfToText(doc(p('Hello ', 'there.'), p('Second line.')))).toBe(
      'Hello there.\nSecond line.',
    );
  });

  it('keeps separate paragraphs from joining into one phrase', () => {
    expect(adfToText(doc(p("don't"), p('tell my manager')))).toBe("don't\ntell my manager");
  });

  it('reads lists, marks and hard breaks', () => {
    const list = {
      type: 'bulletList',
      content: [
        { type: 'listItem', content: [p('one')] },
        { type: 'listItem', content: [p('two')] },
      ],
    };
    const marked = {
      type: 'paragraph',
      content: [
        { type: 'text', text: 'bold', marks: [{ type: 'strong' }] },
        { type: 'hardBreak' },
        { type: 'text', text: 'next' },
      ],
    };
    expect(adfToText(doc(list, marked))).toBe('one\ntwo\nbold\nnext');
  });

  it('returns a plain string as it is, and nothing for anything else', () => {
    expect(adfToText('plain description')).toBe('plain description');
    expect(adfToText(null)).toBe('');
    expect(adfToText(42)).toBe('');
    expect(adfToText({ type: 'doc' })).toBe('');
  });

  it('stops at the length limit and at a hostile depth', () => {
    expect(adfToText(doc(p('x'.repeat(50))), 10)).toHaveLength(10);
    let deep: unknown = p('too deep');
    for (let i = 0; i < 100; i += 1) deep = { type: 'blockquote', content: [deep] };
    expect(adfToText(doc(deep))).toBe('');
  });
});
