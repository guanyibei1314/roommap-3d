// Small, local UI preferences. The OS motion setting always wins.
export type Skin = 'ink' | 'frost';
export const readPref = (name: string, fallback = '') => {
  try {
    return localStorage.getItem('roommap.ui.' + name) ?? fallback;
  } catch {
    return fallback;
  }
};
export function writePref(name: string, value: string) {
  try {
    localStorage.setItem('roommap.ui.' + name, value);
  } catch {
    /* Private browsing still gets the in-memory state. */
  }
}
export function quiet() {
  return (
    typeof window === 'undefined' ||
    document.documentElement.dataset.motion === 'off' ||
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}
export function skin() {
  return document.documentElement.dataset.skin === 'frost' ? 'frost' : 'ink';
}
export function applySkin(next: Skin) {
  document.documentElement.dataset.skin = next;
  document
    .querySelector('meta[name=theme-color]')
    ?.setAttribute('content', next === 'ink' ? '#0b1221' : '#eef3fa');
  window.dispatchEvent(new Event('roommap-skin'));
}
let swapping = false;
export function mirror() {
  if (swapping) return;
  const next = skin() === 'ink' ? 'frost' : 'ink';
  const change = () => {
    applySkin(next);
    writePref('skin', next);
  };
  if (quiet() || !document.startViewTransition || document.visibilityState !== 'visible') {
    change();
    return;
  }
  swapping = true;
  document.documentElement.dataset.mirror = next;
  const transition = document.startViewTransition(change);
  transition.ready.catch(() => {});
  transition.finished.finally(() => {
    swapping = false;
    delete document.documentElement.dataset.mirror;
  });
}
export type Flash = { text: string; mode: 'done' | 'wait' | 'error' };
export function feedback(text: string, mode: Flash['mode'] = 'done') {
  window.dispatchEvent(new CustomEvent('roommap-feedback', { detail: { text, mode } }));
}
export async function runExport(format: string, job: () => unknown) {
  feedback('正在生成 ' + format, 'wait');
  try {
    await job();
    feedback(format + ' 已生成');
  } catch {
    feedback(format + ' 导出失败，请重试', 'error');
  }
}
type Question = { title: string; note?: string; initial?: string; action: string; danger?: boolean };
export function ask(options: Question) {
  return new Promise<string | null>((resolve) => {
    window.dispatchEvent(new CustomEvent('roommap-question', { detail: { ...options, resolve } }));
  });
}
export type Dialog = Question & { resolve: (value: string | null) => void };
