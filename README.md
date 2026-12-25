# RoomMap 3D

<p align="center">
  <strong>手机单目实时 3D 房间扫描与语义建图工具 · 无需激光雷达（LiDAR）</strong><br/>
  <strong>Real-time Monocular 3D Room Scanning, Voxel RGB Point Cloud Fusion &amp; Architectural White-Model Reconstruction — Phone Only, No LiDAR Required</strong>
</p>

<p align="center">
  <a href="#中文说明">中文说明</a> ·
  <a href="#english">English</a> ·
  <a href="https://roommap-3d.wuzelong938.workers.dev">Live Demo</a>
</p>

---

<p align="center">
  <img src="./docs/preview-dual.png" alt="RoomMap 3D Dual Viewport" width="92%" />
</p>

<p align="center">
  <img src="./docs/preview-live-scan.png" alt="Real-Time Mapping Result" width="66%" />
  <img src="./docs/preview-mobile-live.png" alt="Mobile Live Scanning" width="24%" />
</p>

---

## 中文说明

### 项目简介

**RoomMap 3D** 是一款面向普通手机浏览器（如荣耀 200 Pro 等无 LiDAR 的 Android / iOS 手机）的**免安装 Web 端实时 3D 房间建图应用**。灵感来自单目视觉 + 云端 VLM + DfM（Depth from Motion）的室内语义重建方案，实现了边移动手机边生成**真实色彩 3D 体素点云**与**建筑级参数化白模**的双视图对照体验。

### 核心特性（v2.1 全面升级）

- **极速加载与全球边缘模型加速**：
  - 全量代码压缩与内容哈希分包（首屏核心包仅 ~36 KB gzipped），弹窗、实时建图工作台与 GLTF 导出器按需懒加载，`index.html` 预置深色瞬时启动屏与模块预加载。
  - Cloudflare Workers 内置 **`/api/hf/*` 边缘缓存代理**（自动回退 `hf-mirror.com`、免 CORS、7 天边缘强缓存）+ 静态资源 1 年 `immutable` 缓存；端侧自动优先启用 **WebGPU (fp16)**，平滑回退至 WASM `q8`。
- **高帧率实时建图与 AR 3D 追踪（Live Mapping）**：
  - 实时调用手机后置摄像头与陀螺仪/加速度计，结合运动模糊检测门控、角度门控 AI 深度推理与预分配零 GC 点云缓冲，边扫边看真彩点云与 3D 房间同步生长。
  - 摄像头画面叠加**连续 3D→2D 投影追踪框**（实时显示物体名称、距离与确认状态）；无摄像头设备可一键切换内置 **3D 虚拟卧室模拟流**。
- **高准确度云端 + 端侧混合语义识别**：
  - 后端内置 **Cloudflare Workers AI**（`@cf/google/gemma-4-26b-a4b-it`，自动回退 `@cf/mistralai/mistral-small-3.1-24b-instruct`），支持 24 类常见室内物品精准分类、紧贴轮廓 `bbox` 定位、真实主色 HEX 采样与截断 JSON 抢救解析。
  - 多帧观测一致性校验有效抑制误判与幽灵物体；若云端免费每日额度耗尽或离线，自动零报错降级至端侧 **`Xenova/yolos-tiny`** 本地检测引擎。
- **真实色彩 + 扫描微体素 + 24 类建筑级 3D 建模**：
  - 支持 **实景材质 / 虚实融合 / 建筑白模** 三种渲染模式一键切换：不仅内置 24 类高细节室内模型（双人床、床头柜、电脑桌、显示器、笔记本、人体工学椅、衣柜、矮柜、书架、沙发、空调、冰箱、洗衣机、绿植、行李箱、垃圾桶、落地风扇、窗户、房门等），还会从扫描深度与 RGB 像素中**提取物体真实配色与局部 3D 微体素轮廓**融合建模。
  - 真实还原**墙面采光窗（含地面日光光影）**、**壁挂空调**、**房门（含 90° 地面开门弧线，随前墙剖切同步隐藏门体）**；烘焙橡木地板/墙面环境光遮蔽（AO）、落地接触阴影、左视图语义 3D 线框，以及 **透视 / 俯视 / 内景 / 漫游** 四视角平滑过渡。
- **多模式输入与多格式导出**：除实时建图外，支持视频上传抽帧、引导拍照与多图批处理重建；本地 IndexedDB 持久化存储，支持语义搜索、选中物体卡片检视与重命名、空间两点测距，以及导出 **`.GLB` / `.PLY` / `.JSON`**。

### 技术架构

| 模块 | 实现说明 |
| --- | --- |
| **前端界面与 3D 渲染** | React 19 + TypeScript + Vite 7（代码压缩 + 懒加载）+ Three.js 0.180（双同步 WebGL 视口、零 GC 动态点云缓冲、GPU 切墙着色器、实景/虚实融合/白模三模式、24 类参数化 + 微体素建模） |
| **端侧视觉与深度** | `@huggingface/transformers`（Depth Anything V2 Small WebGPU/q8 + YOLOS-Tiny 自动降级）+ 平面光流 DfM + 拉普拉斯清晰度门控 + 飞点边缘掩码 + 地平面逆深度标定 |
| **空间重建与布局拟合** | `VoxelPointCloud`（4.5cm 3D 体素融合）+ 物体前景深度聚类与 RGB 主色/微体素采样 + 墙面峰值拟合 + 门窗空调嵌墙对齐 / 家具防穿模 / 桌面吸附 |
| **云端边缘后端** | Cloudflare Workers（Static Assets 强缓存 + `/api/hf/*` 模型边缘代理 + Workers AI 空间 VLM + 配额无感降级）及本地 Express 5 服务（`server.js`） |

### 目录结构

```text
.
├── index.html                        # 应用入口、ESM Import Map 与瞬时暗色启动屏
├── vite.config.ts                    # 全量压缩与哈希分包构建配置
├── wrangler.jsonc                    # Cloudflare Workers + AI + Assets 部署配置
├── worker/index.js                   # Cloudflare Worker（Workers AI 24类空间 VLM + /api/hf 边缘代理 + 静态资源缓存）
├── server.js                         # 本地开发 / Node.js Express 服务端（含 /api/hf 代理）
├── scripts/blind-test.mjs            # Playwright 桌面 + 移动端多场景盲测脚本
└── src/
    ├── App.tsx                       # 主工作台（三渲染模式、懒加载工作流、回放、测距、导出、本地记录）
    ├── types.ts                      # 24 类室内物体、实景配色、微体素与实时建图类型定义
    ├── components/
    │   ├── DualViewport3D.tsx        # 双同步 3D 视口（语义线框切墙点云 + 实景/融合/白模 + 四视角平滑切换）
    │   ├── furnitureModels.ts        # 24 类高细节家具/门窗/空调建模、扫描微体素融合、烘焙 AO 与接触阴影
    │   ├── LiveScanView.tsx          # 全屏实时建图工作台（相机 + AR 3D 追踪框 + 实时 3D 双视图）
    │   ├── simRoomRenderer.ts        # 真实 3D 渲染卧室模拟摄像头（无摄像头演示/盲测用）
    │   ├── ScanModal.tsx             # 视频上传 / 拍照引导 / 多图批处理重建弹窗
    │   └── VlmSettingsModal.tsx      # 内置免配置 VLM 与高级自定义接口设置
    └── engine/
        ├── liveMapper.ts             # LiveRoomMapper 实时增量建图、AR 追踪、云端/端侧混合识别引擎
        ├── visionAI.ts               # Depth Anything V2 (WebGPU/q8)、YOLOS-Tiny、光流 DfM 与清晰度检测
        ├── voxelCloud.ts             # 3D 空间哈希体素点云融合与离群点过滤
        ├── roomFitter.ts             # 前景 RGB-D 采样、24 类墙面/门窗/桌面拟合、观测加权合并与碰撞分离
        ├── videoExtractor.ts         # 视频清晰帧抽帧与照片预处理
        ├── demoRoom.ts               # 示例卧室数据（含采光窗、壁挂空调、房门与实景配色）
        ├── exporters.ts              # 按需懒加载 GLB / PLY / JSON 导出
        └── storage.ts                # IndexedDB 本地存储
```

### 快速开始

#### 1. 本地运行

```bash
# 安装依赖（支持 bun 或 npm）
bun install
# 或 npm install

# 开发模式（前端 Vite）
bun run dev

# 类型检查与生产构建
bun run typecheck
bun run build

# 启动本地 Node 服务（默认 http://localhost:8080）
bun run start
```

> 本地 Node 服务可通过环境变量 `GEMINI_API_KEY` 或 `OPENAI_API_KEY`（或在页面「设置 → 自定义接口」中填写）启用云端 VLM；部署到 Cloudflare Workers 后则自动使用内置 Workers AI，无需任何密钥。

#### 2. 部署到 Cloudflare Workers

项目已提供 [wrangler.jsonc](./wrangler.jsonc)，内置 `ASSETS` 与 `AI` 绑定：

```bash
bun run build
npx wrangler deploy
```

> 提示：在手机浏览器中调用摄像头与陀螺仪需要 **HTTPS** 环境。若在特定网络下 `*.workers.dev` 访问受限，可在 Cloudflare 控制台为 Worker 绑定自定义域名。

---

## English

### Overview

**RoomMap 3D** is an install-free mobile web application for **real-time monocular 3D room scanning, realistic semantic modeling, and spatial object search** on standard smartphones without LiDAR (e.g., Honor 200 Pro and other Android/iOS phones). Combining on-device monocular depth (Depth Anything V2 / DfM), 3D voxel fusion, and zero-config Cloudflare Workers AI vision models, it reconstructs a synced dual 3D view—a **semantic RGB voxel point cloud** alongside a **realistic/hybrid/clay architectural 3D room**—live as you move your phone.

### Key Features (v2.1 Upgrade)

- **Fast Loading & Global Edge Model Acceleration**:
  - Minified content-hashed Vite bundles (~36 KB gzipped initial paint), `React.lazy` code-splitting for modals/live workspace, dynamic `GLTFExporter` import, and an instant dark boot splash screen.
  - Built-in Cloudflare Workers **`/api/hf/*` edge-cached model proxy** (CORS-free, 7-day edge cache, automatic `hf-mirror.com` fallback) plus 1-year `immutable` static asset caching. Automatically prefers **WebGPU (`fp16`)** with smooth fallback to WASM `q8`.
- **Smooth Real-Time Live Mapping & AR 3D Tracking**:
  - Captures rear camera + `DeviceOrientation` / `DeviceMotion` sensors with Laplacian sharpness blur gating, yaw-gated AI depth inference, and pre-allocated zero-GC GPU point buffers.
  - Projects confirmed 3D objects continuously onto the live camera feed as smooth **AR tracking boxes** with real-time distance readouts. Includes a built-in **3D virtual bedroom stream** for desktop or camera-less demos.
- **High-Accuracy Cloud + On-Device Hybrid Recognition**:
  - Zero-config **Cloudflare Workers AI** (`@cf/google/gemma-4-26b-a4b-it`, fallback `@cf/mistralai/mistral-small-3.1-24b-instruct`) with 24 indoor categories, tight `[x1,y1,x2,y2]` bounding boxes, real hex color extraction, and truncated-JSON salvage parsing.
  - Multi-frame observation verification filters single-frame hallucinations. If daily free Workers AI quota is reached or the device is offline, it degrades seamlessly with zero errors to on-device **`Xenova/yolos-tiny`**.
- **True-Color + Micro-Voxel + 24-Category Architectural 3D Reconstruction**:
  - One-tap **Realistic / Hybrid / Clay** rendering modes: 24 detailed indoor models (bed, nightstand, desk, monitor, laptop, chair, wardrobe, cabinet, shelf, sofa, AC, fridge, washer, plant, luggage, trash bin, fan, window, door, etc.) harmonized with real scanned foreground RGB colors and `InstancedMesh` scanned 3D micro-voxel hulls.
  - Real architectural **windows (with sunlit floor beams)**, **wall-mounted ACs**, and **doors (with 90° floor swing arcs that stay visible while the door panel hides cleanly on cut-away front walls)**, plus baked oak/clay AO textures, subtle semantic wireframes in the point cloud, and smooth **Iso / Top / Interior / Walkthrough** camera presets.
- **Flexible Capture & Export**: Also supports scanning from room videos, guided photo capture, and multi-photo batch reconstruction. Persists scans in IndexedDB with semantic search, object inspector & renaming, 3D point-to-point distance measurement, and **`.GLB` / `.PLY` / `.JSON`** export.

### Architecture

| Layer | Implementation |
| --- | --- |
| **Frontend & 3D Rendering** | React 19 + TypeScript + Vite 7 (minified & lazy-split) + Three.js 0.180 (synced dual WebGL viewports, zero-GC GPU point buffers, cutaway shader, Realistic/Hybrid/Clay modes, 24-category + micro-voxel models) |
| **On-Device Depth & Vision** | `@huggingface/transformers` (Depth Anything V2 Small WebGPU/q8 + YOLOS-Tiny auto-fallback) + planar optical-flow DfM + blur gate + depth edge mask + floor-plane metric calibration |
| **3D Fusion & Layout Fitting** | `VoxelPointCloud` (4.5 cm 3D voxel fusion) + foreground RGB-D color/micro-voxel sampling + wall peak-histogram fitting + wall openings / furniture snapping / collision separation |
| **Cloud Edge Backend** | Cloudflare Workers (immutable Static Assets + `/api/hf/*` edge proxy + Workers AI 24-category VLM + graceful quota fallback) and local Express 5 server (`server.js`) |

### Getting Started

#### 1. Local Development

```bash
# Install dependencies (bun or npm)
bun install
# or npm install

# Start Vite dev server
bun run dev

# Type-check and build for production
bun run typecheck
bun run build

# Run local Express server (http://localhost:8080)
bun run start
```

> For local Node usage, set `GEMINI_API_KEY` or `OPENAI_API_KEY` (or configure a custom provider in the Settings modal). When deployed on Cloudflare Workers, the built-in Workers AI binding works automatically with zero configuration.

#### 2. Deploy to Cloudflare Workers

A ready-to-use [wrangler.jsonc](./wrangler.jsonc) with both `ASSETS` and `AI` bindings is included:

```bash
bun run build
npx wrangler deploy
```

> Note: Mobile browsers require **HTTPS** for rear camera (`getUserMedia`) and gyroscope access. Bind a custom domain in Cloudflare if `*.workers.dev` is restricted on your network.

### License

MIT
