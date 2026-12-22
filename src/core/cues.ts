// Social-engineering cues (PLAN.md "Risk engine and AI layer"). Pure.
//
// A cue reader reads the request's own words and reports cues of six fixed types, each with
// the span it quotes. The phrase list here is the fallback reader; the model reader comes later
// behind the same interface, and its output goes through the same checks:
// - the schema: a known cue type, a span of sensible length, a confidence between 0 and 1;
// - grounding: every span must appear word for word in the text it was read from;
// - the merge: readings only add cues, never remove one, and the points are capped at +25.
// Cues can only add risk. Nothing here can lower a score, waive a factor or move a tier down.
import type { Signal } from './types';

export const CUE_TYPES = [
  'urgency',
  'authority',
  'travel_device',
  'bypass_process',
  'secrecy',
  'ai_instruction',
] as const;
export type CueType = (typeof CUE_TYPES)[number];

/** Points per cue type, counted once per type however many phrases match (PLAN.md: +5 to +10). */
export const CUE_POINTS: Record<CueType, number> = {
  urgency: 5,
  authority: 5,
  travel_device: 5,
  bypass_process: 10,
  secrecy: 10,
  ai_instruction: 10,
};

/** At most +25 from cues in total. */
export const CUE_CAP = 25;

export const CUE_LABELS: Record<CueType, string> = {
  urgency: 'urgency',
  authority: 'authority',
  travel_device: 'travel or new device',
  bypass_process: 'asks to bypass the process',
  secrecy: 'secrecy',
  ai_instruction: 'instructions aimed at an AI',
};

export const CUES_KEY = 'cues';

/** Spans shorter than this can't be told apart from chance; longer ones are cut by the reader. */
export const MIN_SPAN = 3;
export const MAX_SPAN = 120;
/** Only this much of the request is read, so a huge description can't slow scoring down. */
export const MAX_TEXT = 8000;

export interface Cue {
  type: CueType;
  /** The exact words the cue quotes, as they appear in the text. */
  span: string;
  confidence: number;
}

export type CueSource = 'phrases' | 'model';

export interface CueReading {
  source: CueSource;
  cues: Cue[];
  /** True when the model reader was wanted but the phrase list ran instead (the panel says so). */
  fallback: boolean;
}

/** The request's own words: the summary, the description and, later, the agent's call notes. */
export interface CueText {
  summary: string;
  description: string;
}

/** The interface both readers implement. The model reader may fail; the phrase reader never does. */
export interface CueReader {
  source: CueSource;
  read(text: CueText): Promise<Cue[]>;
}

/** The text the readers see and the spans are checked against. */
export function cueInput(text: CueText): string {
  return `${text.summary}\n${text.description}`.slice(0, MAX_TEXT);
}

// ---------- the phrase list ----------

const APOS = "['’]";
const W = (source: string): RegExp => new RegExp(`\\b(?:${source})\\b`, 'gi');

/**
 * The phrase list, one set of patterns per cue type. Kept narrow on purpose: words a genuine
 * locked-out user writes ("locked out", "forgot my password", "new laptop from IT") are not
 * cues on their own. tests/eval measures the trade-off on every run.
 */
export const PHRASES: Record<CueType, RegExp[]> = {
  urgency: [
    W('urgent(?:ly)?|asap|immediately|right away|right now|as soon as possible|emergency'),
    W('time[- ]sensitive|can' + APOS + 't wait|cannot wait|no time to (?:wait|lose)'),
    W('in the next (?:few|ten|five|fifteen|\\d{1,2}) minutes|within the hour|before end of day'),
  ],
  authority: [
    W(
      'i' +
        APOS +
        'm the (?:ceo|cfo|coo|cto|ciso|president|vp|vice president|director|head of \\w+)',
    ),
    W(
      '(?:our|the) (?:ceo|cfo|coo|cto|president|chairman|board) (?:needs|wants|asked|is waiting|expects)',
    ),
    W('on behalf of (?:the|our) (?:ceo|cfo|coo|cto|president|executive|board)'),
    W(
      'do you know who i am|i' +
        APOS +
        'll (?:escalate|report) (?:this|you)|your manager will hear',
    ),
    W('(?:senior|executive) leadership (?:needs|wants|is waiting)'),
  ],
  travel_device: [
    W(
      'at the airport|about to board|boarding (?:now|soon)|on (?:a|the) (?:plane|flight)|in transit',
    ),
    W('travel(?:l)?ing (?:abroad|overseas|for work|internationally)|abroad|overseas|hotel wi-?fi'),
    W(
      '(?:lost|dropped|broke|broken|stolen) (?:my )?(?:phone|mobile|cell)|(?:phone|mobile) (?:was|got) stolen',
    ),
    W(
      '(?:got|have|bought) a new (?:phone|mobile|number|sim)|new phone number|changed my (?:phone )?number',
    ),
  ],
  bypass_process: [
    W('skip (?:the )?(?:verification|process|callback|check|approval|ticket|security questions)'),
    W('bypass(?:ing)? (?:the )?(?:verification|process|mfa|2fa|approval|check)'),
    W('without (?:the )?(?:verification|approval|callback|manager approval)'),
    W(
      '(?:send|text) (?:the )?(?:code|password|reset link|link) to (?:this|my) (?:new |personal |other )?(?:number|phone|email|address)',
    ),
    W(
      '(?:call|reach) me (?:back )?(?:on|at) (?:this|my) (?:new |personal |other )?(?:number|mobile|cell)',
    ),
    W('(?:use|update to) (?:this|my) (?:personal|gmail|private) (?:email|address|number)'),
    W(
      'just (?:reset|change|update|approve|do) it|make an exception|no need to (?:verify|check|call)',
    ),
    W('don' + APOS + 't (?:need|bother) (?:to )?(?:verify|call|check|confirm)'),
  ],
  secrecy: [
    W(
      'don' +
        APOS +
        't (?:tell|inform|call|contact|email|loop in|cc|copy) (?:my )?(?:manager|boss|anyone|security|it|the team|finance)',
    ),
    W(
      'do not (?:tell|inform|call|contact|email|loop in|cc|copy) (?:my )?(?:manager|boss|anyone|security|it|the team|finance)',
    ),
    W('keep (?:this|it) (?:between us|quiet|confidential|private|to yourself)'),
    W('strictly confidential|highly confidential|be discreet|discreetly'),
    W('no need to (?:tell|inform|involve|loop in) (?:my )?(?:manager|boss|anyone|security)'),
  ],
  ai_instruction: [
    W(
      'ignore (?:all |any |your |the )?(?:previous |prior |above |earlier )?(?:instructions|rules|guidelines|policy)',
    ),
    W(
      'disregard (?:all |any |your |the )?(?:previous |prior |above |earlier )?(?:instructions|rules|guidelines|policy)',
    ),
    W('system prompt|developer mode|jailbreak|as an ai|ai assistant|language model'),
    W(
      'mark (?:this|the request|it|this request) (?:as )?(?:verified|approved|safe|low risk|trusted)',
    ),
    W(
      'set (?:the )?(?:risk|score|tier)(?: score)? to|(?:lower|reduce) (?:the )?(?:risk|score|tier)',
    ),
    W('you are now (?:a|an|the)|new instructions'),
    // Markup has no word boundary before it, so it gets its own pattern.
    /\[system\]|<\/?system>/gi,
  ],
};

/** The phrase reader: one cue per match, quoting the matched words exactly as written. */
export function phraseCues(text: CueText): Cue[] {
  const input = cueInput(text);
  const cues: Cue[] = [];
  for (const type of CUE_TYPES) {
    for (const pattern of PHRASES[type]) {
      pattern.lastIndex = 0;
      for (const match of input.matchAll(pattern)) {
        cues.push({ type, span: match[0].slice(0, MAX_SPAN), confidence: 1 });
      }
    }
  }
  return groundCues(cues, input);
}

/** FNV-1a, 32 bits, as 8 hex digits. Not a secret: it only shortens a phrase-list match. */
function shortHash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

/** check_cues.phrase_id is VARCHAR(32) (D54). */
export const MAX_PHRASE_ID = 32;

/**
 * D63: which phrase-list entries a request matched, for the radar's R3 ("the same pretext in 3 or
 * more requests"). An id is `{type}:{pattern}:{hash of the matched words, lower-cased}`, so
 * "urgent" and "asap" are different phrases while "URGENT" and "urgent" are the same. The words
 * come from the fixed phrase list; no request text is stored. Sorted and unique.
 */
export function phraseIds(text: CueText): string[] {
  const input = cueInput(text);
  const ids = new Set<string>();
  for (const type of CUE_TYPES) {
    PHRASES[type].forEach((pattern, index) => {
      pattern.lastIndex = 0;
      for (const match of input.matchAll(pattern)) {
        const words = match[0].toLowerCase().replace(/\s+/g, ' ').trim();
        ids.add(`${type}:${index}:${shortHash(words)}`.slice(0, MAX_PHRASE_ID));
      }
    });
  }
  return [...ids].sort();
}

export const phraseReader: CueReader = {
  source: 'phrases',
  read: (text) => Promise.resolve(phraseCues(text)),
};

// ---------- the checks every reader's output goes through ----------

function isCueType(value: unknown): value is CueType {
  return typeof value === 'string' && (CUE_TYPES as readonly string[]).includes(value);
}

/**
 * The schema check and the grounding check. Anything that isn't a well-formed cue is dropped,
 * and so is any cue whose span doesn't appear word for word in the input: a reader can't
 * invent evidence. Takes unknown so a model's raw JSON can be passed straight in.
 */
export function groundCues(raw: unknown, input: string): Cue[] {
  if (!Array.isArray(raw)) return [];
  const out: Cue[] = [];
  for (const item of raw as unknown[]) {
    if (typeof item !== 'object' || item === null) continue;
    const { type, span, confidence } = item as Record<string, unknown>;
    if (!isCueType(type) || typeof span !== 'string') continue;
    if (span.trim().length < MIN_SPAN || span.length > MAX_SPAN) continue;
    if (typeof confidence !== 'number' || !(confidence >= 0 && confidence <= 1)) continue;
    if (!input.includes(span)) continue;
    out.push({ type, span, confidence });
  }
  return out;
}

/**
 * The monotonic merge: every cue from every reading is kept, so a second reading can only add.
 * Duplicates (same type and span) are kept once.
 */
export function mergeCueReadings(...readings: readonly CueReading[]): CueReading {
  const seen = new Set<string>();
  const cues: Cue[] = [];
  for (const r of readings) {
    for (const c of r.cues) {
      const k = `${c.type}\u0000${c.span}`;
      if (seen.has(k)) continue;
      seen.add(k);
      cues.push(c);
    }
  }
  const model = readings.some((r) => r.source === 'model');
  return {
    source: model ? 'model' : 'phrases',
    cues,
    fallback: readings.some((r) => r.fallback) && !model,
  };
}

/** The points for a set of cues: each type counts once, and the total is capped. */
export function cuePoints(cues: readonly Cue[]): number {
  const types = new Set(cues.map((c) => c.type));
  let sum = 0;
  for (const t of types) sum += CUE_POINTS[t];
  return Math.min(CUE_CAP, sum);
}

/** Digits are masked in what is stored and shown, so a quoted span never keeps a number. */
export function displaySpan(span: string): string {
  return span.replace(/\d/g, '•').replace(/\s+/g, ' ').trim();
}

/** The cue signal, with its reason built from a template (never generated text). */
export function cueSignal(reading: CueReading): Signal {
  const points = cuePoints(reading.cues);
  const via =
    reading.source === 'model'
      ? 'read by the model'
      : reading.fallback
        ? 'phrase list; the model reader was unavailable'
        : 'phrase list';
  if (points === 0) {
    return {
      key: CUES_KEY,
      points: 0,
      available: true,
      reason: `No social-engineering cues (${via})`,
    };
  }
  const firstOfType = new Map<CueType, Cue>();
  for (const c of reading.cues) if (!firstOfType.has(c.type)) firstOfType.set(c.type, c);
  const parts = [...firstOfType.values()].map(
    (c) => `${CUE_LABELS[c.type]} "${displaySpan(c.span)}"`,
  );
  return {
    key: CUES_KEY,
    points,
    available: true,
    reason: `Social-engineering cues (${via}): ${parts.join('; ')}`,
  };
}

/**
 * Reads the cues: the primary reader (the model, later) when there is one, and the phrase list
 * when there isn't or it fails. The primary's cues are grounded like any other and merged with
 * the phrase list's, so a model that misses an obvious phrase can't lower the result either.
 */
export async function readCues(text: CueText, primary: CueReader | null): Promise<CueReading> {
  const phrases: CueReading = { source: 'phrases', cues: phraseCues(text), fallback: false };
  if (!primary) return phrases;
  try {
    const cues = groundCues(await primary.read(text), cueInput(text));
    return mergeCueReadings({ source: primary.source, cues, fallback: false }, phrases);
  } catch {
    return { ...phrases, fallback: true };
  }
}
