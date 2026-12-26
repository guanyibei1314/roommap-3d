#!/usr/bin/env node
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

const ROOT = process.cwd();
const DIST_DIR = path.join(ROOT, 'dist');
const UPSTREAM_ORIGIN = 'https://roommap-3d.wuzelong938.workers.dev';

const roundArg = process.argv.find((a) => a.startsWith('--round='));
const onlyArg = process.argv.find((a) => a.startsWith('--only='));
const ROUND = roundArg ? Number(roundArg.split('=')[1]) : 1;
const ONLY = onlyArg ? onlyArg.split('=')[1] : 'all';
const OUT_DIR = `/tmp/blind-test-round-${ROUND}`;
fs.mkdirSync(path.join(OUT_DIR, 'batch-frames'), { recursive: true });

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
};

const vlmProxyLogs = [];

function startStaticAndProxyServer() {
  return new Promise((resolve, reject) => {
    const server = http.createServer(async (req, res) => {
      try {
        const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
        const pathname = reqUrl.pathname;

        if (pathname.startsWith('/api/')) {
          const chunks = [];
          for await (const chunk of req) chunks.push(chunk);
          const bodyBuf = Buffer.concat(chunks);
          const t0 = Date.now();
          let mode = 'unknown';
          try {
            const parsed = JSON.parse(bodyBuf.toString('utf8'));
            mode = parsed.mode || 'batch';
          } catch {
            // ignore
          }
          try {
            const upstreamRes = await fetch(`${UPSTREAM_ORIGIN}${pathname}${reqUrl.search}`, {
              method: req.method,
              headers: {
                'content-type': req.headers['content-type'] || 'application/json',
              },
              body: req.method === 'GET' || req.method === 'HEAD' ? undefined : bodyBuf,
              signal: AbortSignal.timeout(45000),
            });
            const text = await upstreamRes.text();
            const ms = Date.now() - t0;
            let summary = {};
            try {
              const j = JSON.parse(text);
              summary = {
                provider: j.provider,
                model: j.model,
                roomType: j.roomType,
                objectsCount: Array.isArray(j.objects) ? j.objects.length : undefined,
                refinedCount: Array.isArray(j.refinedObjects) ? j.refinedObjects.length : undefined,
                extraCount: Array.isArray(j.extraItems) ? j.extraItems.length : undefined,
                error: j.error,
              };
            } catch {
              summary = { rawLen: text.length };
            }
            vlmProxyLogs.push({ pathname, mode, status: upstreamRes.status, ms, summary });
            console.log(
              `[PROXY] ${req.method} ${pathname} (${mode}) -> ${upstreamRes.status} in ${ms}ms`,
              JSON.stringify(summary)
            );
            res.writeHead(upstreamRes.status, {
              'Content-Type': upstreamRes.headers.get('content-type') || 'application/json; charset=utf-8',
              'Access-Control-Allow-Origin': '*',
            });
            res.end(text);
          } catch (err) {
            const ms = Date.now() - t0;
            const msg = err instanceof Error ? err.message : String(err);
            vlmProxyLogs.push({ pathname, mode, status: 502, ms, error: msg });
            console.log(`[PROXY-ERR] ${pathname} (${mode}) failed in ${ms}ms: ${msg}`);
            res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ error: `Proxy error: ${msg}` }));
          }
          return;
        }

        let relPath = pathname === '/' ? '/index.html' : pathname;
        let filePath = path.join(DIST_DIR, relPath);
        if (!filePath.startsWith(DIST_DIR) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
          filePath = path.join(DIST_DIR, 'index.html');
        }
        const ext = path.extname(filePath).toLowerCase();
        res.writeHead(200, {
          'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
          'Cache-Control': 'no-cache',
        });
        fs.createReadStream(filePath).pipe(res);
      } catch (e) {
        res.writeHead(500, { 'Content-Type': 'text/plain' });
        res.end(String(e));
      }
    });

    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, port: addr.port });
    });
  });
}

const PY_RUNNER = `
import base64, glob, json, os, sys, time
from playwright.sync_api import sync_playwright

BASE_URL = sys.argv[1]
OUT_DIR = sys.argv[2]
ONLY = sys.argv[3]
FRAMES_DIR = os.path.join(OUT_DIR, "batch-frames")

run_parts = set(["demo", "live", "batch", "mobile"]) if ONLY == "all" else set(ONLY.split(","))

LAUNCH_ARGS = [
    "--use-gl=angle",
    "--use-angle=swiftshader",
    "--enable-webgl",
    "--ignore-gpu-blocklist",
    "--no-sandbox",
]

report_path = os.path.join(OUT_DIR, "report.json")
if os.path.exists(report_path) and ONLY != "all":
    with open(report_path, "r", encoding="utf-8") as f:
        report = json.load(f)
else:
    report = {
        "round": int(os.environ.get("ROUND", "1")),
        "tests": {},
        "console_errors": [],
        "page_errors": [],
    }

def attach_listeners(page, tag):
    def on_console(msg):
        if msg.type == "error":
            entry = {"tag": tag, "text": msg.text}
            report["console_errors"].append(entry)
            print(f"[CONSOLE ERROR][{tag}] {msg.text}", flush=True)
    def on_pageerror(err):
        entry = {"tag": tag, "text": str(err)}
        report["page_errors"].append(entry)
        print(f"[PAGE ERROR][{tag}] {err}", flush=True)
    page.on("console", on_console)
    page.on("pageerror", on_pageerror)

def wait_render(page, ms=1000):
    page.wait_for_timeout(ms)
    page.evaluate("() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))")

def extract_main_metrics(page):
    page.locator(".panel-tabs button",has_text="参数").click()
    meta = page.locator(".summary-card").evaluate_all("""cards=>({
        dims: Array.from(cards[0]?.querySelectorAll('.meta-line span')||[],s=>s.textContent.trim()),
        summary: cards[0]?.querySelector('.summary-text')?.textContent.trim(),
        pipeline: cards[0]?.querySelector('.pipeline-tag')?.textContent.trim()
    })""")
    page.locator(".panel-tabs button",has_text="模型").click()
    report = page.evaluate("""() => {
        const pcBadge = document.querySelector('.pane-badge.dark')?.textContent?.trim() || '';
        const wmBadge = document.querySelector('.pane-badge.light')?.textContent?.trim() || '';
        const metaSpans = Array.from(document.querySelectorAll('.summary-card .meta-line span')).map(s => s.textContent?.trim());
        const summary = document.querySelector('.summary-card .summary-text')?.textContent?.trim() || '';
        const pipelineTag = document.querySelector('.summary-card .pipeline-tag')?.textContent?.trim() || '';
        const roomTypeBadge = document.querySelector('.brand-title .pill-badge')?.textContent?.trim() || '';
        const brandSub = document.querySelector('.brand-sub')?.textContent?.trim() || '';
        const objs = Array.from(document.querySelectorAll('.object-list .obj-item')).map(el => ({
            name: el.querySelector('strong')?.textContent?.trim() || '',
            meta: Array.from(el.querySelectorAll('.obj-meta span')).map(s => s.textContent?.trim()),
            note: el.querySelector('.obj-note')?.textContent?.trim() || '',
        }));
        const overflowX = document.documentElement.scrollWidth - window.innerWidth;
        const canvases = Array.from(document.querySelectorAll('canvas')).map(c => {
            const r = c.getBoundingClientRect();
            return { w: Math.round(r.width), h: Math.round(r.height) };
        });
        return {
            pcBadge, wmBadge,
            roomDims: metaSpans[0] || '',
            roomArea: metaSpans[1] || '',
            roomTypeBadge, brandSub, summary, pipelineTag,
            objectCount: objs.length,
            objects: objs,
            overflowX,
            viewport: { w: window.innerWidth, h: window.innerHeight },
            canvases,
        };
    }""")

    page.locator(".panel-tabs button",has_text="参数").click()
    dims = meta["dims"] + ["", ""]
    report.update(roomDims=dims[0],roomArea=dims[1],summary=meta.get("summary",""),pipelineTag=meta.get("pipeline",""))
    return report

def check_mobile_layout(page):
    return page.evaluate("""() => {
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const overflowX = document.documentElement.scrollWidth - vw;
        const issues = [];
        const checkSelectors = ['.top-bar', '.bottom-dock', '.panel-tabs', '.layout-switcher', '.cam-preset-bar', '.live-hud-bar', '.live-action-bar', '.live-camera-pane', '.live-3d-pane'];
        for (const sel of checkSelectors) {
            const el = document.querySelector(sel);
            if (!el) continue;
            const r = el.getBoundingClientRect();
            if (r.width === 0 && r.height === 0) continue;
            if (r.right > vw + 2) issues.push(sel + ' clips right (' + Math.round(r.right) + ' > ' + vw + ')');
            if (r.left < -2) issues.push(sel + ' clips left (' + Math.round(r.left) + ')');
            if (r.bottom > vh + 4 && !sel.includes('pane')) issues.push(sel + ' clips bottom (' + Math.round(r.bottom) + ' > ' + vh + ')');
        }
        return { vw, vh, overflowX, issues };
    }""")

def save_shot(page, filename):
    p = os.path.join(OUT_DIR, filename)
    page.screenshot(path=p, full_page=False)
    print(f"[SHOT] {p}", flush=True)
    return p

with sync_playwright() as p:
    browser = p.chromium.launch(headless=True, executable_path=os.getenv('CHROMIUM_BIN'), args=LAUNCH_ARGS)

    if any(k in run_parts for k in ("demo", "live", "batch")):
        ctx_desk = browser.new_context(viewport={"width": 1440, "height": 900}, device_scale_factor=1)
        page = ctx_desk.new_page()
        attach_listeners(page, "desktop")
        page.goto(BASE_URL, wait_until="networkidle")
        page.locator(".open-studio").click()
        page.locator(".cad-webgl").wait_for()
        page.locator(".layout-switcher button", has_text="对照").click()
        wait_render(page, 1600)

        if "demo" in run_parts:
            print("\\n=== TEST 1A: Demo Room (Desktop 1440x900) ===", flush=True)
            m_demo = extract_main_metrics(page)
            report["tests"]["test1_demo_desktop"] = m_demo
            print("[METRICS demo-desktop]", json.dumps(m_demo, ensure_ascii=False), flush=True)
            save_shot(page, "01-demo-desktop-dual.png")

            page.locator(".layout-switcher button", has_text="点云").click()
            wait_render(page, 800)
            save_shot(page, "02-demo-desktop-pointcloud.png")

            page.locator(".layout-switcher button:nth-child(2)").click()
            wait_render(page, 800)
            save_shot(page, "03-demo-desktop-whitemodel-iso.png")

            page.locator('[data-camera-preset="top"]').click()
            wait_render(page, 800)
            save_shot(page, "04-demo-desktop-whitemodel-top.png")

            page.locator('[data-camera-preset="interior"]').click()
            wait_render(page, 800)
            save_shot(page, "05-demo-desktop-whitemodel-interior.png")

            page.locator('[data-camera-preset="iso"]').click()
            page.locator(".layout-switcher button", has_text="对照").click()
            wait_render(page, 600)
            page.locator(".panel-tabs button",has_text="模型").click()
            first_obj = page.locator(".object-list .obj-item").first
            if first_obj.count() > 0:
                first_obj.click()
                wait_render(page, 600)
                save_shot(page, "06-demo-desktop-selected.png")

        captured_batch_files = sorted(glob.glob(os.path.join(FRAMES_DIR, "frame-*.jpg")))

        if "live" in run_parts:
            print("\\n=== TEST 2A: Live Mapping (Desktop 1440x900) ===", flush=True)
            captured_batch_files = []
            page.locator("button.scan-cta", has_text="实时建图").click()
            wait_render(page, 900)

            sim_btn = page.locator("button", has_text="模拟演示流")
            if sim_btn.count() == 0:
                sim_btn = page.locator("button", has_text="模拟演示")
            sim_btn.first.click()
            print("[LIVE] Started 3D virtual room simulation stream", flush=True)

            t_start = time.time()
            shot_mid_done = False
            last_captured_sector = -1
            while time.time() - t_start < 24.0:
                elapsed = time.time() - t_start
                hud = page.evaluate("""() => {
                    const compass = document.querySelector('.live-compass-badge')?.textContent || '';
                    const pills = Array.from(document.querySelectorAll('.live-stats-strip span')).map(s => s.textContent?.trim());
                    const vlmText = document.querySelector('.vlm-pill')?.textContent?.trim() || '';
                    const mYaw = compass.match(/朝向\\s*(-?\\d+)°/);
                    const yawDeg = mYaw ? ((parseInt(mYaw[1], 10) % 360) + 360) % 360 : -1;
                    const covPill = pills.find(p => p.includes('覆盖')) || '';
                    const mCov = covPill.match(/(\\d+)%/);
                    const cov = mCov ? parseInt(mCov[1], 10) : 0;
                    const isAi = pills.some(p => p.includes('AI深度'));
                    return { yawDeg, cov, vlmText, isAi, pills };
                }""")
                yaw_deg = hud["yawDeg"]
                if yaw_deg >= 0 and len(captured_batch_files) < 9:
                    sector = int(yaw_deg // 40)
                    if sector != last_captured_sector and len(captured_batch_files) == sector:
                        data_url = page.evaluate("""() => {
                            const c = document.querySelector('canvas.live-video-el');
                            if (!c || c.width === 0) return null;
                            try { return c.toDataURL('image/jpeg', 0.90); } catch { return null; }
                        }""")
                        if data_url and data_url.startswith("data:image/jpeg;base64,"):
                            idx = len(captured_batch_files) + 1
                            fpath = os.path.join(FRAMES_DIR, f"frame-{idx:02d}.jpg")
                            with open(fpath, "wb") as fh:
                                fh.write(base64.b64decode(data_url.split(",", 1)[1]))
                            captured_batch_files.append(fpath)
                            last_captured_sector = sector
                            print(f"[CAPTURE] Saved batch frame {idx}/9 at yaw={yaw_deg}° ({os.path.getsize(fpath)} bytes)", flush=True)

                if not shot_mid_done and elapsed >= 10.0:
                    save_shot(page, "10-live-desktop-midscan.png")
                    shot_mid_done = True

                if elapsed >= 16.0 and hud["cov"] >= 85 and "已识别" in hud["vlmText"]:
                    break

                page.wait_for_timeout(250)

            for _ in range(16):
                live_stats = page.evaluate("""() => {
                    const pills = Array.from(document.querySelectorAll('.live-stats-strip span')).map(s => s.textContent?.trim());
                    const vlmText = document.querySelector('.vlm-pill')?.textContent?.trim() || '';
                    const overlays = Array.from(document.querySelectorAll('.live-det-label')).map(s => s.textContent?.trim());
                    return { pills, vlmText, overlays };
                }""")
                if "已识别" in live_stats["vlmText"]:
                    break
                page.wait_for_timeout(500)

            live_stats = page.evaluate("""() => {
                const pills = Array.from(document.querySelectorAll('.live-stats-strip span')).map(s => s.textContent?.trim());
                const vlmText = document.querySelector('.vlm-pill')?.textContent?.trim() || '';
                const overlays = Array.from(document.querySelectorAll('.live-det-label')).map(s => s.textContent?.trim());
                return { pills, vlmText, overlays };
            }""")
            print("[LIVE PRE-SAVE STATS]", json.dumps(live_stats, ensure_ascii=False), flush=True)
            save_shot(page, "11-live-desktop-presave.png")

            page.locator("button.live-finish-btn").click()
            wait_render(page, 1600)

            page.locator('.layout-switcher button', has_text='对照').click()
            m_live_final = extract_main_metrics(page)
            report["tests"]["test2_live_desktop"] = {
                "pre_save_stats": live_stats,
                "final_metrics": m_live_final,
                "captured_batch_frames": len(captured_batch_files),
            }
            print("[METRICS live-desktop-final]", json.dumps(m_live_final, ensure_ascii=False), flush=True)

            page.locator(".layout-switcher button", has_text="对照").click()
            page.locator('[data-camera-preset="iso"]').click()
            wait_render(page, 800)
            save_shot(page, "12-live-desktop-final-dual.png")

            page.locator(".layout-switcher button", has_text="点云").click()
            wait_render(page, 800)
            save_shot(page, "13-live-desktop-final-pointcloud.png")

            page.locator(".layout-switcher button:nth-child(2)").click()
            page.locator('[data-camera-preset="iso"]').click()
            wait_render(page, 800)
            save_shot(page, "14-live-desktop-final-whitemodel-iso.png")

            page.locator('[data-camera-preset="top"]').click()
            wait_render(page, 800)
            save_shot(page, "15-live-desktop-final-whitemodel-top.png")

        if "batch" in run_parts:
            print("\\n=== TEST 3: Batch Photo Reconstruction (Desktop 1440x900) ===", flush=True)
            # If we don't have >= 8 frames yet, quickly grab 8 frames in dfm_fast mode via sim room
            if len(captured_batch_files) < 8:
                print(f"[BATCH] Currently have {len(captured_batch_files)} frames; capturing 9 clean 360° frames from sim room...", flush=True)
                page.evaluate("() => { const raw = localStorage.getItem('roommap3d_settings_v2'); const s = raw ? JSON.parse(raw) : {}; s.mode = 'dfm_fast'; localStorage.setItem('roommap3d_settings_v2', JSON.stringify(s)); }")
                page.reload(wait_until="networkidle")
                wait_render(page, 1000)
                page.locator("button.scan-cta", has_text="实时建图").click()
                wait_render(page, 800)
                sim_btn = page.locator("button", has_text="模拟演示流")
                if sim_btn.count() == 0:
                    sim_btn = page.locator("button", has_text="模拟演示")
                sim_btn.first.click()
                captured_batch_files = []
                for idx in range(1, 10):
                    page.wait_for_timeout(1300)
                    data_url = page.evaluate("""() => {
                        const c = document.querySelector('canvas.live-video-el');
                        if (!c || c.width === 0) return null;
                        try { return c.toDataURL('image/jpeg', 0.90); } catch { return null; }
                    }""")
                    if data_url and data_url.startswith("data:image/jpeg;base64,"):
                        fpath = os.path.join(FRAMES_DIR, f"frame-{idx:02d}.jpg")
                        with open(fpath, "wb") as fh:
                            fh.write(base64.b64decode(data_url.split(",", 1)[1]))
                        captured_batch_files.append(fpath)
                page.locator(".live-hud-left button[aria-label='返回']").click()
                page.locator(".confirm-glass button.danger").click()
                wait_render(page, 600)
                print(f"[BATCH] Captured {len(captured_batch_files)} crisp 360° frames.", flush=True)

            page.locator("button.upload-cta").click()
            wait_render(page, 600)
            # Use 极速轻量 for fast reliable batch test (and log whether AI batch was skipped/tested)
            fast_btn = page.locator(".seg-control button", has_text="极速轻量")
            if fast_btn.count() > 0:
                fast_btn.click()
                wait_render(page, 300)
            page.locator(".tab-bar button", has_text="多张照片").click()
            wait_render(page, 400)

            file_input = page.locator('.upload-panel input[type="file"][multiple]')
            file_input.set_input_files(captured_batch_files)
            print(f"[BATCH] Uploaded {len(captured_batch_files)} multi-angle JPEGs; waiting for pipeline...", flush=True)

            batch_t0 = time.time()
            last_msg = ""
            batch_error = None
            while time.time() - batch_t0 < 60:
                if page.locator(".scan-modal").count() == 0:
                    print(f"[BATCH] Completed in {time.time() - batch_t0:.1f}s!", flush=True)
                    break
                err_el = page.locator(".scan-modal .error-alert")
                if err_el.count() > 0:
                    batch_error = err_el.text_content()
                    print(f"[BATCH ERROR] {batch_error}", flush=True)
                    break
                msg_el = page.locator(".scan-modal .hud-msg")
                if msg_el.count() > 0:
                    m = (msg_el.text_content() or "").strip()
                    pct = (page.locator(".scan-modal .hud-pct").text_content() or "").strip() if page.locator(".scan-modal .hud-pct").count() > 0 else ""
                    if m != last_msg:
                        print(f"[BATCH PROGRESS] {pct} {m}", flush=True)
                        last_msg = m
                page.wait_for_timeout(500)

            wait_render(page, 1400)
            m_batch = extract_main_metrics(page)
            report["tests"]["test3_batch_desktop"] = {
                "frames_uploaded": len(captured_batch_files),
                "elapsed_sec": round(time.time() - batch_t0, 2),
                "error": batch_error,
                "final_metrics": m_batch,
            }
            print("[METRICS batch-desktop-final]", json.dumps(m_batch, ensure_ascii=False), flush=True)

            if page.locator(".scan-modal").count() == 0:
                page.locator(".layout-switcher button", has_text="对照").click()
                page.locator('[data-camera-preset="iso"]').click()
                wait_render(page, 800)
                save_shot(page, "18-batch-desktop-dual.png")

                page.locator(".layout-switcher button", has_text="点云").click()
                wait_render(page, 800)
                save_shot(page, "19-batch-desktop-pointcloud.png")

                page.locator(".layout-switcher button:nth-child(2)").click()
                page.locator('[data-camera-preset="iso"]').click()
                wait_render(page, 800)
                save_shot(page, "20-batch-desktop-whitemodel-iso.png")

                page.locator('[data-camera-preset="top"]').click()
                wait_render(page, 800)
                save_shot(page, "21-batch-desktop-whitemodel-top.png")

        ctx_desk.close()

    if "mobile" in run_parts:
        print("\\n=== TEST 1B & 2B: Mobile Honor 200 Pro (390x844) ===", flush=True)
        ctx_mob = browser.new_context(
            viewport={"width": 390, "height": 844},
            device_scale_factor=2,
            is_mobile=True,
            has_touch=True,
        )
        mpage = ctx_mob.new_page()
        attach_listeners(mpage, "mobile-390x844")
        mpage.goto(BASE_URL, wait_until="networkidle")
        mpage.locator(".open-studio").click()
        mpage.locator(".cad-webgl").wait_for()
        mpage.locator(".layout-switcher button", has_text="对照").click()
        wait_render(mpage, 1600)

        mob_demo_layout = check_mobile_layout(mpage)
        report["tests"]["test1_demo_mobile"] = mob_demo_layout
        print("[MOBILE DEMO LAYOUT]", json.dumps(mob_demo_layout, ensure_ascii=False), flush=True)
        save_shot(mpage, "07-demo-mobile-dual.png")

        mpage.locator(".layout-switcher button", has_text="点云").click()
        wait_render(mpage, 800)
        save_shot(mpage, "08-demo-mobile-pointcloud.png")

        mpage.locator(".layout-switcher button:nth-child(2)").click()
        mpage.locator('[data-camera-preset="top"]').click()
        wait_render(mpage, 800)
        save_shot(mpage, "09-demo-mobile-whitemodel-top.png")

        # Mobile Live Scan
        mpage.locator("button.scan-cta", has_text="实时建图").click()
        wait_render(mpage, 900)
        msim_btn = mpage.locator("button", has_text="模拟演示流")
        if msim_btn.count() == 0:
            msim_btn = mpage.locator("button", has_text="模拟演示")
        msim_btn.first.click()
        mpage.wait_for_timeout(12000)

        mob_live_layout = check_mobile_layout(mpage)
        mob_live_stats = mpage.evaluate("""() => {
            const pills = Array.from(document.querySelectorAll('.live-stats-strip span')).map(s => s.textContent?.trim());
            const camRect = document.querySelector('.live-camera-pane')?.getBoundingClientRect();
            const pane3dRect = document.querySelector('.live-3d-pane')?.getBoundingClientRect();
            return {
                pills,
                camH: camRect ? Math.round(camRect.height) : 0,
                pane3dH: pane3dRect ? Math.round(pane3dRect.height) : 0,
            };
        }""")
        save_shot(mpage, "16-live-mobile-midscan.png")

        mpage.locator("button.live-finish-btn").click()
        wait_render(mpage, 1500)
        mpage.locator(".layout-switcher button", has_text="对照").click()
        mpage.locator('[data-camera-preset="iso"]').click()
        wait_render(mpage, 800)
        save_shot(mpage, "17-live-mobile-final-dual.png")

        report["tests"]["test2_live_mobile"] = {
            "layout": mob_live_layout,
            "live_stats": mob_live_stats,
            "final_metrics": extract_main_metrics(mpage),
        }
        print("[MOBILE LIVE]", json.dumps(report["tests"]["test2_live_mobile"], ensure_ascii=False), flush=True)
        ctx_mob.close()

    browser.close()

with open(report_path, "w", encoding="utf-8") as f:
    json.dump(report, f, ensure_ascii=False, indent=2)
print(f"\\n[DONE] Report written to {report_path}", flush=True)
print(f"[ERRORS] console_errors={len(report['console_errors'])}, page_errors={len(report['page_errors'])}", flush=True)
`;

async function main() {
  if (!fs.existsSync(path.join(DIST_DIR, 'index.html'))) {
    console.error('dist/index.html missing! Run `bun run build` first.');
    process.exit(1);
  }

  const { server, port } = await startStaticAndProxyServer();
  const baseUrl = `http://127.0.0.1:${port}`;
  console.log(`[BLIND-TEST Round ${ROUND} (${ONLY})] Local server at ${baseUrl} (proxying /api/* -> ${UPSTREAM_ORIGIN})`);

  const child = spawn('python3', ['-c', PY_RUNNER, baseUrl, OUT_DIR, ONLY], {
    stdio: 'inherit',
    env: { ...process.env, ROUND: String(ROUND) },
  });

  const exitCode = await new Promise((resolve) => {
    child.on('close', (code) => resolve(code ?? 1));
  });

  server.close();

  const reportPath = path.join(OUT_DIR, 'report.json');
  if (fs.existsSync(reportPath)) {
    const rep = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
    rep.vlm_proxy_logs = [...(rep.vlm_proxy_logs || []), ...vlmProxyLogs];
    fs.writeFileSync(reportPath, JSON.stringify(rep, null, 2));
  }

  process.exit(exitCode);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
