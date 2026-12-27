import { beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { cleanLogText, clearLog, errorText, formatLog, logEvent, MAX_LOG_ENTRIES, readLog } from '../src/engine/log';

describe('diagnostic log', () => {
  beforeEach(clearLog);

  test('pictures, keys and address parameters never reach the log', () => {
    const secret = 'Incorrect key sk-proj-abc123DEF456 for https://user:pw@api.example.com/v1?key=AIzaSyA1234567890 Bearer abc.def';
    logEvent('info', 'recognition_failed', { message: `${secret} data:image/jpeg;base64,/9j/4AAQSkZJRg==` });
    const text = formatLog();
    for (const part of ['sk-proj', 'abc123', 'AIza', 'user:pw', 'abc.def', '/9j/']) expect(text).not.toContain(part);
    expect(text).toContain('https://api.example.com/v1');
    expect(cleanLogText('x '.repeat(1000)).length).toBeLessThanOrEqual(240);
    expect(cleanLogText('A'.repeat(500))).toBe('[data]');
  });

  test('the same failure on every frame takes one line, and old lines make room for new ones', () => {
    const quiet = spyOn(console, 'warn').mockImplementation(() => {});
    for (let i = 0; i < 50; i++) logEvent('warn', 'frame_failed', { message: errorText(new TypeError('no picture')) });
    expect(readLog()).toHaveLength(1);
    expect(formatLog()).toContain('message="TypeError: no picture" (x50)');
    expect(quiet).toHaveBeenCalledTimes(1);
    quiet.mockRestore();
    for (let i = 0; i < MAX_LOG_ENTRIES + 20; i++) logEvent('info', 'recognized', { frame: i });
    expect(readLog()).toHaveLength(MAX_LOG_ENTRIES);
    expect(readLog().at(-1)!.data).toEqual({ frame: MAX_LOG_ENTRIES + 19 });
  });
});
