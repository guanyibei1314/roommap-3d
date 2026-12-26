import React, { useEffect, useState, useRef } from 'react';
import { Check, LoaderCircle, Moon, Sun, CircleAlert, Zap, Layers3, Info, PanelsTopLeft } from 'lucide-react';
import { skin, mirror, writePref, readPref, quiet, type Dialog, type Flash } from '../experience';
export function Emblem() {
  return (
    <svg className="emblem" viewBox="0 0 38 38" fill="none" aria-hidden="true">
      <path d="M19 1.8 35 11 19 20.2 3 11Z" fill="currentColor" />
      <path d="m3 14.4 6.7 3.85v7.7l6.7 3.85v7.3L3 29.35Z" fill="currentColor" />
      <path d="m35 14.4-15.4 8.9v13.8L35 28.3v-7.1l-8.9 5.1v-1.9l8.9-5.1Z" fill="currentColor" />
    </svg>
  );
}
export function ThemeButton() {
  const [color, setColor] = useState(skin);
  useEffect(() => {
    const sync = () => setColor(skin());
    window.addEventListener('roommap-skin', sync);
    return () => window.removeEventListener('roommap-skin', sync);
  }, []);
  const text = color === 'ink' ? '切换浅色主题' : '切换深色主题';
  return (
    <button type="button" className="icon-btn theme-button" title={text} aria-label={text} onClick={mirror}>
      {color === 'ink' ? <Sun size={18} /> : <Moon size={18} />}
    </button>
  );
}
export function Appearance() {
  const [on, setOn] = useState(() => readPref('motion') !== 'off');
  const [welcome, setWelcome] = useState(() => readPref('entry') !== 'workspace');
  return (
    <div className="pref-section">
      <div>
        <Layers3 size={17} />
        <span>界面主题</span>
        <ThemeButton />
      </div>
      <div>
        <Zap size={17} />
        <span>
          界面动效<small>跟随系统的减少动态效果设置</small>
        </span>
        <button
          className="ui-switch"
          role="switch"
          aria-label="界面动效"
          aria-checked={on}
          onClick={() => {
            document.documentElement.dataset.motion = on ? 'off' : 'on';
            writePref('motion', on ? 'off' : 'on');
            setOn(!on);
          }}
        />
      </div>
      <div>
        <PanelsTopLeft size={17} />
        <span>
          启动时显示欢迎页<small>点击工作台左上角图标也可返回</small>
        </span>
        <button
          className="ui-switch"
          role="switch"
          aria-label="启动时显示欢迎页"
          aria-checked={welcome}
          onClick={() => {
            writePref('entry', welcome ? 'workspace' : 'welcome');
            setWelcome(!welcome);
          }}
        />
      </div>
    </div>
  );
}
// Button effects never attach to the tracking canvas or change its pointer coordinates.
export function FeedbackLayer() {
  const [signal, setSignal] = useState<(Flash & { key: number }) | null>(null);
  const [visible, setVisible] = useState(false);
  const [prompt, setPrompt] = useState<Dialog | null>(null);
  const pop = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    let timer = 0,
      hide = 0,
      key = 0;
    const tell = (e: Event) => {
      clearTimeout(timer);
      clearTimeout(hide);
      setVisible(true);
      const data = (e as CustomEvent<Flash>).detail;
      setSignal({ ...data, key: ++key });
      timer = window.setTimeout(
        () => {
          setVisible(false);
          hide = window.setTimeout(() => setSignal(null), quiet() ? 0 : 260);
        },
        data.mode === 'wait' ? 30000 : data.mode === 'error' ? 4400 : 2100,
      );
    };
    const open = (e: Event) => setPrompt((e as CustomEvent<Dialog>).detail);
    const click = (e: MouseEvent) => {
      const b = (e.target as HTMLElement)?.closest('button');
      if (
        !b ||
        b.disabled ||
        quiet() ||
        !b.animate ||
        b.closest('.live-overlay-layer,.cad-stage,.layout-switcher,.panel-tabs,.ui-switch')
      )
        return;
      b.animate([{ scale: '0.955' }, { scale: '1.027', offset: 0.53 }, { scale: '1' }], {
        duration: 270,
        easing: 'cubic-bezier(.16,.7,.2,1)',
      });
    };
    window.addEventListener('roommap-feedback', tell);
    window.addEventListener('roommap-question', open);
    document.addEventListener('click', click, true);
    return () => {
      window.removeEventListener('roommap-feedback', tell);
      window.removeEventListener('roommap-question', open);
      document.removeEventListener('click', click, true);
      clearTimeout(timer);
      clearTimeout(hide);
    };
  }, []);
  useEffect(() => {
    if (prompt) {
      pop.current?.showModal();
      input.current?.select();
    }
  }, [prompt]);
  function respond(value: string | null) {
    pop.current?.close();
    prompt?.resolve(value);
    setPrompt(null);
  }
  return (
    <>
      <div className="status-lane" aria-live="polite" aria-atomic="true">
        <div className={'status-island ' + (visible ? signal?.mode : 'rest')}>
          {signal && (
            <div key={signal.key}>
              {signal.mode === 'wait' ? (
                <LoaderCircle className="spin" size={17} />
              ) : signal.mode === 'done' ? (
                <Check size={17} />
              ) : (
                <CircleAlert size={17} />
              )}
              <span>{signal.text}</span>
              {signal.mode === 'done' && !quiet() && (
                <span className="sparkle" aria-hidden="true">
                  {Array.from({ length: 12 }, (_, i) => (
                    <i
                      key={i}
                      style={
                        {
                          '--dx': Math.cos(i * 2.4) * (26 + i * 2) + 'px',
                          '--dy': Math.sin(i * 2.4) * (24 + i * 2) + 'px',
                        } as React.CSSProperties
                      }
                    />
                  ))}
                </span>
              )}
            </div>
          )}
        </div>
      </div>
      {prompt && (
        <dialog
          ref={pop}
          className="confirm-glass"
          onCancel={(e) => {
            e.preventDefault();
            respond(null);
          }}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              respond(input.current?.value ?? 'ok');
            }}
          >
            <Info size={22} />
            <h2>{prompt.title}</h2>
            {prompt.note && <p>{prompt.note}</p>}
            {prompt.initial !== undefined && (
              <input
                ref={input}
                aria-label={prompt.title}
                defaultValue={prompt.initial}
                required
                maxLength={48}
              />
            )}
            <footer>
              <button type="button" onClick={() => respond(null)}>
                取消
              </button>
              <button type="submit" className={prompt.danger ? 'danger' : 'ok'}>
                {prompt.action}
              </button>
            </footer>
          </form>
        </dialog>
      )}
    </>
  );
}
