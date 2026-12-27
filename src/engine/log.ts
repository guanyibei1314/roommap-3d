/**
 * A short diary of what the app did, kept in this browser only. Nothing is ever sent anywhere;
 * the user can export it from the settings. It never contains pictures, API keys or addresses
 * with parameters.
 */
export type LogLevel = 'info' | 'warn' | 'error';
export type LogData = Record<string, string | number | boolean | null | undefined>;
export interface LogEntry {
  at: number;
  level: LogLevel;
  event: string;
  data?: LogData;
  /** How often the very same thing happened in a row, if more than once. */
  times?: number;
}

const STORAGE_KEY = 'roommap.log.v1';
export const MAX_LOG_ENTRIES = 300;
const MAX_TEXT = 240;
const SAVE_DELAY_MS = 1000;

let entries: LogEntry[] | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;

/** Error texts come from browsers and services, so they may quote a picture or a key. */
export function cleanLogText(text: string): string {
  return text
    .replace(/(?:data|blob):[^\s"')]+/gi, '[data]')
    .replace(/(https?:\/\/[^\s"'?#]+)[?#][^\s"')]*/gi, '$1')
    .replace(/https?:\/\/[^\s/@]+@/gi, 'https://')
    .replace(/\bBearer\s+\S+/gi, 'Bearer [key]')
    .replace(/\b(?:sk|pk|key)-[\w*-]{6,}|\bAIza[\w-]{10,}/g, '[key]')
    .replace(/[A-Za-z0-9+/=_-]{60,}/g, '[data]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_TEXT);
}

export function errorText(err: unknown): string {
  return cleanLogText(err instanceof Error ? `${err.name}: ${err.message}` : String(err));
}

function isEntry(v: any): v is LogEntry {
  return Boolean(v) && Number.isFinite(v.at) && typeof v.event === 'string' && typeof v.level === 'string';
}

function load(): LogEntry[] {
  if (entries) return entries;
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]');
    entries = Array.isArray(saved) ? saved.filter(isEntry).slice(-MAX_LOG_ENTRIES) : [];
  } catch {
    entries = [];
  }
  return entries;
}

export function saveLogNow(): void {
  if (timer !== null) clearTimeout(timer);
  timer = null;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(load()));
  } catch {
    // Private mode or full storage: the log then lasts as long as the page
  }
}

export function logEvent(level: LogLevel, event: string, data?: LogData): void {
  const list = load();
  const clean = data && Object.fromEntries(
    Object.entries(data)
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => [k, typeof v === 'string' ? cleanLogText(v) : v])
  );
  const last = list[list.length - 1];
  // A failure on every camera frame would otherwise push everything else out
  if (last && last.level === level && last.event === event && JSON.stringify(last.data) === JSON.stringify(clean)) {
    last.times = (last.times ?? 1) + 1;
    last.at = Date.now();
  } else {
    list.push({ at: Date.now(), level, event, ...(clean && { data: clean }) });
    if (list.length > MAX_LOG_ENTRIES) list.splice(0, list.length - MAX_LOG_ENTRIES);
    if (level !== 'info') console[level](`[roommap] ${event}`, clean ?? '');
  }
  timer ??= setTimeout(saveLogNow, SAVE_DELAY_MS);
}

export function readLog(): readonly LogEntry[] {
  return load();
}

export function clearLog(): void {
  entries = [];
  saveLogNow();
}

/** The log as plain text, one line per event, with what is needed to tell devices apart. */
export function formatLog(): string {
  const lines = load().map(({ at, level, event, data, times }) => {
    const details = Object.entries(data ?? {}).map(([k, v]) => `${k}=${typeof v === 'string' ? JSON.stringify(v) : v}`);
    return [new Date(at).toISOString(), level.toUpperCase().padEnd(5), event, ...details, times ? `(x${times})` : '']
      .filter(Boolean)
      .join(' ');
  });
  const device = typeof navigator === 'undefined' ? '' : navigator.userAgent;
  return [`RoomMap 3D log, exported ${new Date().toISOString()}`, device, '', ...lines, ''].join('\n');
}

let listening = false;
/** Records what nothing else caught, and keeps the last lines when the phone puts the page away. */
export function startLog(): void {
  if (listening) return;
  listening = true;
  window.addEventListener('error', (e) => {
    // Files that failed to load arrive here too, without a message
    if (e.message) logEvent('error', 'uncaught_error', { message: e.message, line: e.lineno });
  });
  window.addEventListener('unhandledrejection', (e) =>
    logEvent('error', 'unhandled_rejection', { message: errorText(e.reason) })
  );
  window.addEventListener('pagehide', saveLogNow);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') saveLogNow();
  });
  logEvent('info', 'app_start', { online: navigator.onLine, width: innerWidth, height: innerHeight });
}
