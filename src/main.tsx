import React, { lazy, Suspense, useEffect, useState, useTransition } from 'react';
import ReactDOM from 'react-dom/client';
import { Welcome, type Intent } from './components/Welcome';
import { FeedbackLayer } from './components/Experience';
import { startLog } from './engine/log';
import { listSavedScans, type Project } from './engine/storage';
import { feedback, readPref } from './experience';
import './index.css';
import './studio.css';
import './lobby.css';
import './flow.css';
import './motion.css';
import './capture.css';

// Paint the launcher before downloading the CAD engine. Warming its module doesn't mount a canvas.
const loadWorkspace = () => import('./App');
const Workspace = lazy(loadWorkspace);

function Studio() {
  const [savedScans, setSavedScans] = useState<Project[]>([]);
  const [lobby, setLobby] = useState(() => readPref('entry') !== 'workspace');
  const [command, launch] = useState<{ to: Intent; id?: string } | null>(() =>
    lobby ? null : { to: 'enter' },
  );
  const [busy, transition] = useTransition();
  useEffect(() => {
    let active = true;
    listSavedScans()
      .then((list) => {
        if (active) setSavedScans(list);
      })
      .catch(() => {
        if (active) feedback('本机项目读取失败，请检查浏览器存储权限', 'error');
      });
    const timer = window.setTimeout(() => {
      void loadWorkspace().catch(() => {});
    }, 600);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, []);
  return (
    <div className="app-shell studio">
      <FeedbackLayer />
      {lobby && (
        <Welcome
          back={!!command}
          recent={savedScans[0]}
          enter={(to) => {
            if (!busy)
              transition(() => {
                launch({ to, id: savedScans[0]?.id });
                setLobby(false);
              });
          }}
        />
      )}
      <Suspense
        fallback={
          <div role="status" className="mini-loader">
            正在打开工作台…
          </div>
        }
      >
        {command && (
          <Workspace {...{ lobby, command, savedScans, setSavedScans }} onHome={() => setLobby(true)} />
        )}
      </Suspense>
      {busy && (
        <div role="status" className="mini-loader">
          正在打开工作台…
        </div>
      )}
    </div>
  );
}
startLog();
ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <Studio />
  </React.StrictMode>,
);
