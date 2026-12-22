// The ledger export page's browser parts (D77): Download and Copy. UI Kit could do neither on the
// site (D74 amended); a Custom UI frame has the allow-downloads sandbox attribute and the
// clipboard-write feature policy. Both need the user's click, so each runs from its onClick with
// no await before the browser call. The browser is passed in, so tests can fake it.
import type { ExportFile } from '../../../src/core/ledgerExport';

export const COPY_SHOWN_MS = 5000;
export const COPY_FAILED = 'Copy failed: use Download.';
/** The only log line: never the text, nor the error, whose message could quote it. */
export const COPY_FAILED_LOG = 'Export copy failed';
/** Long enough for the browser to start reading the file before its address is released. */
export const REVOKE_AFTER_MS = 60_000;

/** The file as the browser saves it: exactly file.text, typed by its format. */
export function exportBlob(file: ExportFile): Blob {
  return new Blob([file.text], { type: file.mimeType });
}

export interface DownloadAnchor {
  href: string;
  download: string;
  rel: string;
  click(): void;
  remove(): void;
}

export interface DownloadEnv {
  createObjectURL(blob: Blob): string;
  revokeObjectURL(url: string): void;
  /** A hidden link already in the document. */
  addAnchor(): DownloadAnchor;
  later(run: () => void, ms: number): void;
}

/** Saves the file through an <a download> click. Call it straight from the click handler. */
export function startDownload(file: ExportFile, env: DownloadEnv): void {
  const href = env.createObjectURL(exportBlob(file));
  const anchor = env.addAnchor();
  anchor.href = href;
  anchor.download = file.fileName;
  anchor.rel = 'noopener';
  anchor.click();
  anchor.remove();
  env.later(() => env.revokeObjectURL(href), REVOKE_AFTER_MS);
}

export function browserDownloadEnv(): DownloadEnv {
  return {
    createObjectURL: (blob) => URL.createObjectURL(blob),
    revokeObjectURL: (url) => URL.revokeObjectURL(url),
    addAnchor: () => {
      const anchor = document.createElement('a');
      anchor.hidden = true;
      document.body.append(anchor);
      return anchor;
    },
    later: (run, ms) => {
      window.setTimeout(run, ms);
    },
  };
}

/** What Copy needs of navigator.clipboard. */
export interface TextClipboard {
  writeText(text: string): Promise<void>;
}

export type CopyOutcome = { ok: boolean; message: string };

/** The page's clipboard, or undefined where the API is missing. */
export function pageClipboard(
  nav: { clipboard?: Partial<TextClipboard> } | undefined = (
    globalThis as { navigator?: { clipboard?: Partial<TextClipboard> } }
  ).navigator,
): TextClipboard | undefined {
  const clipboard = nav?.clipboard;
  return typeof clipboard?.writeText === 'function' ? (clipboard as TextClipboard) : undefined;
}

/** Copies the export's text. writeText is called before any await, inside the click. */
export async function copyText(
  text: string,
  fileName: string,
  clipboard: TextClipboard | undefined,
  log: (line: string) => void,
): Promise<CopyOutcome> {
  if (clipboard) {
    try {
      await clipboard.writeText(text);
      return { ok: true, message: `Copied. Paste it into a file named ${fileName}.` };
    } catch {
      // Reported below, without the error.
    }
  }
  log(COPY_FAILED_LOG);
  return { ok: false, message: COPY_FAILED };
}
