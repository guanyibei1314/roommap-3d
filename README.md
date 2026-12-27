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

**RoomMap 3D** 在手机浏览器中进行单目建图。进入工作台后默认显示正交的 CAD 实体视图，可以旋转、缩放、切换俯视、正视和右视。选择实体后可单独查看、编辑毫米尺寸或导出模型。点云和透视保留在视图切换栏。

### 从欢迎页开始

- 无需账号。直接选「实时建图」「物体建模」「导入素材」，或点击「进入工作台」查看示例。首页的客厅是扫描动效示意。返回首页不会清空正在编辑的模型。
- 最近保存的项目可直接继续。历史记录在「项目」中，保存在当前设备和浏览器的 IndexedDB。清理网站数据前请导出重要模型。
- 轻触模型查看「参数」，在「模型」中查找物体，通过「导出」选择文件格式。手机竖屏时点按或上下拖动面板顶端的短横线，调整工作区大小。
- 点击太阳或月亮切换主题。在「界面与扫描设置」中可以关闭动效或启动欢迎页。系统设置为减少动态效果时，界面省略扫描粒子、镜面切换和视角过渡，保留实时建图和手动旋转。
- 扫描过程中切换模式、重置或退出前会先确认未保存的画面。取消后恢复原有采集状态。关闭云端识别时，画面在本机处理。

### 实时扫描与局部结果

- 原地环拍时，识别框根据取景时刻的朝向和俯仰角更新。转出视野时隐藏，点框可选中实体。保持手机原地慢转，移动拍摄请切换「移动跟踪」。没有姿态传感器时会使用画面移动估算，快速运动、遮挡和物体自身移动仍可能造成偏差。
- 圆环表示镜头扫过的方向，不能用来判断几何精度。平面点云依靠平面假设，深度估算来自单目模型。进入「对照」并拖动中间的圆形手柄，在同一视角下查看点云和拟合实体。可分别放大取景或三维视图，放大期间仍会采集。
- 房间边界尚未确定时，保留局部物体，不在 CAD、模型或 GLB 中补默认墙体和地面。可用已知物体尺寸做比例标定，或在「参数」中填写实测房间尺寸。比例标定不会自动确定墙的位置。

### 落地方体的双面测量

1. **设镜头高**。在「界面与扫描设置」输入地面到后置镜头中心的垂直高度（400–2200 mm）。留空按 1350 mm 估计。实时环拍和导入环拍共用这个设置，换高度要重新量。在实时画面顶部修改镜头高度会重启扫描，先保存已有结果。局部深度仅在多行、多列地面采样相互支持时修正比例，未测到的墙不会截短 AI 深度。
2. **拍到两面**。进入「实时建图 → 原地环拍」，用主摄 1×，让直角柜、箱子或电器的两面同时可见。物体应落在与拍摄者相同的水平地面上，外框三条竖边完整可见。要替换已有实体，先点它的识别框，再点「量方体」冻结画面。也可直接新增方体。
3. **标六角**。按左下、近下、右下、左上、近上、右上的顺序点选。按住看放大镜，可拖动或逐像素微调。「贴边」在本机沿七条边寻找连续的亮度变化，核对边线是否落在外框上。吸到门缝、把手或阴影时点「还原」。遮挡、曲面、圆角和超广角会引入系统误差。
4. **标定与复核**。选择正面（决定宽度）和测量对象。软件从六个角点拟合焦距、俯仰、横滚、相对位置和长宽高，用镜头离地高或一条实测边确定比例。建议再输入另一条实测边独立复核，偏差绝对值超过 5% 会禁止写入。复核只检查这条边，点选敏感度只反映角点扰动。单次测量只更新当前实体，房间比例和其他物体需分别校准。
5. **保存与导出**。后续识别会保留已测尺寸。JSON 和实体 GLB 携带基准、复核和拟合记录，坐标与几何以米为单位。手动改尺寸或改变全局比例后清除失效的复核信息。普通识别仍依赖单目估算和物体类别，房间定位也受手机姿态影响。

#### 可复现的合成测试

运行 `bun scripts/box-benchmark.ts`。固定随机种子，250 组针孔投影中有 246 组完整入画，分辨率 1080 × 1440。镜头高度准确，两个面为均匀色块，角点横纵坐标分别叠加均匀噪声。比较两种方法均通过几何检查的同一批样本，统计宽、高、深三项绝对相对误差的第 95 百分位。

| 坐标扰动 | 手动通过 | 贴边通过 | 两者均通过 | 手动 P95 | 贴边 P95 |
| --- | ---: | ---: | ---: | ---: | ---: |
| ±2 px | 241 | 241 | 241 | 4.34% | 0.69% |
| ±4 px | 239 | 241 | 238 | 8.40% | 0.80% |
| ±8 px | 201 | 241 | 200 | 15.00% | 0.62% |

各行进入统计的样本略有不同。测试仅覆盖理想图像中的点选误差，未模拟真实镜头畸变、反光、遮挡、姿态漂移和卷尺读数误差。实际尺寸用于下料或安装前请用实物复测。

### 纸面标定与参数零件

1. **测薄板或垫圈**。从「物体建模 → 纸面标定」拍照或选图。在深色桌面上平铺白纸，单件深色薄板居中，四周至少留出 5% 的空白。尽量从正上方拍摄，避免阴影、反光和超广角。也可用「倾斜示例」检查流程。
2. **核对比例**。默认参考纸为 A4，短边 210 mm、长边 297 mm。检查 1→2 的纸宽，必要时互换横竖，或填入实际纸幅。四个角按顺时针对齐，可逐像素微调。绿色框指示拟合外形，绿色点是候选孔心。软件利用纸边交点求平面单应性，再在校正平面中拟合外框与孔阵列。
3. **独立复核**。点选另一段有实测值的线段两端，再输入长度。靠近孔心时自动吸附。差值超过 5% 会阻止带该复核结果进入建模。纸张不是深度传感器，只能校正同一平面。材料厚度、镜头畸变、离面高度和阈值都会产生误差。界面的毫米/像素是采样间距。请用卡尺复核加工尺寸。
4. **检查特征**。输入实测厚度。矩形板可编辑外框、拉伸、圆角、通孔直径、孔距、偏移与行列数。圆片或垫圈按轴套建模。手动轴类模型可设置总长、外径、轴向通孔和端部台阶。统一用毫米，设计坐标 Z 向上。未建模的非圆孔、任意形状缺口和隐藏结构需要在下游 CAD 检查。扫描结果中的「转参数零件」仅用外框初始化一份新的规则零件。
5. **保存与导出**。保存新副本到当前浏览器，在「项目」中选择副本并点「编辑特征」。STEP 使用 AP214 的解析平面和圆柱面，适合实体交换，不带原生特征历史。SCAD 可编辑参数源码。将本应用生成的 .FCMacro 在 FreeCAD 中打开并运行，可生成带布尔特征和表达式的文档。选择 Parameters 调节长度或孔距并重新计算，保存为 .FCStd。孔数和启用的特征由导出时的选择决定，结构改变后重新导出。STEP、SCAD 和宏用于上述规则零件，其他扫描网格仍可用 STL 或 GLB。

### 房间比例与误差

在 CAD 实体下打开「比例标定」，选择真实存在且与画面对应的参考边，输入毫米数。原始扫描范围未必等于墙间距。建议选择一段较长的实测边，再添加另一方向的尺寸作为独立复核。复核值不参与拟合。可切换多条边参与最小二乘拟合，任意边相对差超过 5% 时阻止应用。检查阈值只用于发现冲突。等比标定会按同一系数缩放空间原点、墙、物体、相机位置、表面与点云，保留原始记录。它无法修正局部形变或错误的类别模板。仅需要调整单件时使用「改尺寸」。移动跟踪结果还保留实拍表面的两点标定。

### 实时建模

- **房间**。点击实时建图，选原地环拍或移动跟踪。点相机识别框、物体列表或模型即可定位，使用全景查看物体在房间中的位置。识别分反映检测与多视角支持程度，不能用于判断测量误差。未标定的尺寸与位置仅作示意。XYZ 为底面中心，Y 轴向上。
- **单件**。点击物体建模，再选实时取形。把物品立在对比清晰的纯色背景前，镜头正对中部，四周留白。输入实测高度，瓶罐选旋转体，等厚零件选拉伸体并输入厚度。冻结后检查轮廓，可再修改尺寸。轮廓在本机提取，不需要云端分类。单面模型假设截面为圆或沿厚度方向不变，无法恢复孔洞、内部空腔及遮挡细节。
- **数据**。有语义识别结果时使用类别模板。轻量与识别模型加载失败时可用几何推测或轮廓拟合，界面单独标记。封闭网格显示外形体积，瓶罐的容量还取决于壁厚。历史结果保存在当前浏览器。
- **导出**。实体 GLB 保留空间位置和颜色。选中单个物体可导出二进制 STL，局部原点在底部，Z 轴向上，按毫米导入。家具模板各部件保留独立壳体，未做布尔合并。STL 是三角网格，不能保留 CAD 特征树。

### SpatialLab 合并版

| 目标 | 入口与拍摄方式 | 结果与边界 |
| --- | --- | --- |
| 房间布局 | 实时建图或视频导入，选原地环拍。在原地慢转一整圈。 | 保留原有房间求解和家具清单。导入环拍会按整圈分配角度，短视频请用移动跟踪。 |
| 局部环境表面 | 选移动跟踪。对准有纹理的静物先慢慢横移，再平稳走动。优先使用 5 至 30 秒连续视频。 | 匹配特征、三角测量、PnP 求相机位姿。没有可靠视差时暂停写入。仅显示有观测支持的区域，可能有孔洞和漂移。 |
| 模型漏检 | 在实拍表面选点选定位，轻触物体底部中心并命名。 | 手动标记记录 XYZ，支持搜索和后续精修。轻量移动模式的几何估计需要自行核对。 |
| 单独建模 | 物体建模中添加正面、右侧，推荐补四个斜角。纯色背景，镜头平视，画面边缘留白。点缩略图检查亮区。 | 按输入高度推算宽、深。轮廓交集能恢复外形，无法可靠恢复内腔、隐蔽凹面和被遮挡部分。 |
| 替换外形 | 物体清单选中目标，点用照片重建外形。 | 另存精修副本。已有模型保留位置、朝向和尺寸，手动标记按输入高度生成模型。实拍表面和原始点云保留原观测。 |

移动跟踪首次按需加载同源 OpenCV.js，约 11 MB。单目尺度以初始中位深度 2 米为假设，界面显示的是扫描范围。用两点标定在可见表面点选已知间距的两个端点，再输入实测米数。标定会同比例缩放轨迹、点云、表面和物体，并另存副本。无法消除跟踪漂移或局部形变。

云端识别默认开启，扫描房间和导入素材时会把选定画面发往识别服务。不想上传画面，拍摄前可在设置中关闭，之后只用本机识别，能认出的家具较少。已保存过设置的浏览器沿用原来的开关。自定义密钥只在当前页面使用，旧设置中的密钥会从本地存储移除。历史扫描使用本机 IndexedDB。

- GLB 跟随当前表面或家具视图。带贴图 GLB 可能包含整张拍摄画面，分享前请确认隐私。
- PLY 保留彩色点云。普通 JSON 去掉照片，完整 JSON 保留关键帧和贴图。两者都包含空间数据与物品名称。
- 「界面与扫描设置」底部有诊断日志，记录扫描、识别耗时、测出的尺寸和出错原因，最多 300 条，只存在当前浏览器，不含画面和密钥，可导出、复制或清空。服务端在 Cloudflare Workers 日志里记录每次识别的模型、耗时和物体数。
- 改动后运行 `bun run typecheck && bun run test && bun run build`。几何与导出回归用例位于 `test/spatial.test.ts`。

### 核心特性

- **实时边走边建图（Live Mapping）**：直接调用手机后置摄像头与方向传感器（没有陀螺仪时改用画面位移推算朝向），深度推理在后台线程进行，移动镜头即可实时看到真彩点云、拟合墙体与识别出的家具白模同步生长；无摄像头设备也可一键切换内置 **3D 虚拟卧室模拟流** 体验完整链路。
- **内置免配置云端视觉大模型**：后端基于 **Cloudflare Workers AI**（默认 `@cf/google/gemma-4-26b-a4b-it`，自动回退 `@cf/mistralai/mistral-small-3.1-24b-instruct`），默认开启，无需填写 API Key；同时保留可选的自定义 Gemini / OpenAI 兼容接口配置。
- **清晰的 3D 体素融合点云**：
  - 端侧后台自动加载 **Depth Anything V2 Small Metric Indoor (q8)** 估计深度。离线/弱网环境回退至平面几何光流 DfM，此模式只能把画面贴到默认尺寸的房间上，**不能测量尺寸**。
  - 深度梯度边缘掩码自动过滤前景与背景间的飞点拉丝。
  - 3 cm 空间哈希体素网格（`VoxelPointCloud`）实时去重均值融合，并剔除孤立悬浮噪点。
  - GPU 着色器支持**随视角动态切开前墙**，旋转任意角度都不会遮挡室内视野。
- **建筑级参数化白模与空间距离感**：
  - 转满一圈后即开始用全部深度帧联合求解房间长宽高（深度网络直接输出米数，再结合实测镜头离地高度定尺度，未填写时按 1.35 m 估算），并标注误差范围；测不准或无法测量时会明确提示，可随时输入实际尺寸校准。竖屏、原地转满一圈效果最好。
  - 每个方向自动挑最清晰的一张送云端识别；同一件家具在多张画面里的结果按方位合并、投票命名，只出现一次且被其他画面否定的误报会被剔除。识别出的家具还用来区分柜子和墙面，提高尺寸测量的稳定性。
  - 自动屏蔽窗帘/挂画/地毯等非家具误建；家具按真实尺寸贴墙对齐，每件都放到离实测位置最近的空位上，不会互相穿插（椅子可以伸到桌下）。
  - 三点建筑泥塑布光、墙厚与踢脚线、柔和落地接触阴影、随视角动态切墙、外圈 **宽 / 深 / 高** 3D 尺规、地面虚线距离尺，以及 **透视 / 俯视 / 内景 / 漫游** 一键视角切换。
- **真实色彩与三种显示风格**：
  - **实景材质 / 虚实融合 / 建筑白模** 一键切换。家具、家电按类别建模（床头柜、矮柜、空调、冰箱、洗衣机、行李箱、垃圾桶、风扇等），颜色直接从照片里该物体的像素取样。
  - **门和窗**也会识别并嵌进墙里：位置和宽高由拍摄方向与墙面的交点算出，不受玻璃后面景物的深度影响；随前墙剖切一起隐藏。
- **加载与额度**：弹窗、实时建图和导出器按需加载，带内容哈希的文件长期缓存。云端免费识别额度当天用完时，室内实时扫描自动改用手机本机识别并给出提示（准确度较低）。
- **多模式输入与多格式导出**：除实时建图外，还支持上传扫房视频、现场引导拍照与多图拼建；扫描结果本地持久化存储在 IndexedDB，支持搜索定位、重命名、空间两点测距，以及导出 **`.GLB` / `.PLY` / `.JSON`**。

- **室外物体 / 建筑模式**：在实时建图界面顶部切换。对准一辆车、一个棚子或一栋房子绕着走，云端视觉模型框出目标，再由地面接触线、拍摄角度和深度联合求出宽 × 深 × 高。电动车这类镂空的目标会按地面和深度把背景抠掉；云端没认出时先按画面中央的物体建模。只拍到一面时深度是猜的，目标越远越高误差越大，界面会标注误差范围并可手动校准。

### 技术架构

| 模块 | 实现说明 |
| --- | --- |
| **前端界面与 3D 渲染** | React 19 + TypeScript + Vite 7 + Three.js 0.180（双同步 WebGL 视口、GPU 点云切墙着色器、参数化家具建模） |
| **端侧视觉与深度** | `@huggingface/transformers`（Depth Anything V2 Small Metric Indoor q8）+ 平面光流 DfM + 深度边缘掩码 |
| **空间重建与布局拟合** | `VoxelPointCloud`（3 cm 3D 体素融合）+ 多帧视差联合房间求解 + 家具贴墙对齐 / 碰撞分离 / 桌面吸附 |
| **云端空间 VLM 后端** | Cloudflare Workers（Static Assets + Workers AI 绑定）及本地 Express 5 服务（`server.js`） |

### 目录结构

```text
.
├── index.html                        # 应用入口与 ESM Import Map
├── vite.config.ts                    # 分包构建配置
├── wrangler.jsonc                    # Cloudflare Workers + AI + Assets 部署配置
├── worker/index.js                   # Cloudflare Worker（Workers AI 空间 VLM + 静态资源服务）
├── server.js                         # 本地开发 / Node.js Express 服务端
├── shared/                           # Worker 与 Node 服务共用：识别提示词与结果解析、访问保护、模型文件代理
├── scripts/blind-test.mjs            # Playwright 桌面 + 移动端多场景盲测脚本
└── src/
    ├── App.tsx                       # 主工作台（双视图、回放、测距、导出、本地记录）
    ├── types.ts                      # 3D 扫描与实时建图类型定义
    ├── components/
    │   ├── DualViewport3D.tsx        # 双同步 3D 视口（切墙点云 + 建筑白模 + 视角预设）
    │   ├── furnitureModels.ts        # 参数化建筑白模家具、接触阴影、尺规与细针标签
    │   ├── LiveScanView.tsx          # 全屏实时建图工作台（相机 + 2D 框 + 实时 3D）
    │   ├── simRoomRenderer.ts        # 真实 3D 渲染卧室模拟摄像头（无摄像头演示/测试用）
    │   ├── ScanModal.tsx             # 视频上传 / 拍照引导 / 多图拼建弹窗
    │   ├── HullModal.tsx             # 多角度照片和轮廓编辑
    │   └── VlmSettingsModal.tsx      # 内置免配置 VLM 与高级自定义接口设置
    ├── spatial/                      # 视觉跟踪、轮廓重建、标定和表面几何
    └── engine/
        ├── liveMapper.ts             # LiveRoomMapper 实时增量建图引擎
        ├── recognition.ts            # 单张画面的云端家具识别
        ├── objectFusion.ts           # 多张画面的识别结果合并、投票与误报剔除
        ├── inference.ts              # 后台推理线程的调用端（inferenceWorker.ts 为线程本体）
        ├── deviceOrientation.ts      # 方向传感器换算与按拍摄时刻对齐
        ├── reconstruct.ts            # 视频 / 照片上传的整体重建流程
        ├── visionAI.ts               # 逐帧深度与光流处理、平面光流 DfM 与飞点掩码
        ├── voxelCloud.ts             # 3D 空间哈希体素点云融合与离群点过滤
        ├── roomFitter.ts             # 点云融合、尺寸校准、靠墙对齐、去重与碰撞分离
        ├── roomSolver.ts             # 多帧视差联合求解房间长宽高
        ├── videoExtractor.ts         # 视频清晰帧抽帧与照片预处理
        ├── demoRoom.ts               # 示例卧室数据
        ├── exporters.ts              # GLB / PLY / JSON 导出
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
bun run test
bun run build

# 启动本地 Node 服务（默认 http://localhost:8080）
bun run start
```

> 本地 Node 服务可通过环境变量 `GEMINI_API_KEY` 或 `OPENAI_API_KEY`（或在页面「设置 → 自定义接口」中填写）启用云端 VLM；部署到 Cloudflare Workers 后默认使用内置 Workers AI，无需任何密钥。
>
> 端侧模型文件经本站 `/hf/` 路径从 Hugging Face 转发（仅限应用用到的文件），手机无法直连 Hugging Face 时也能加载。
>
> `/api` 接口只接受本站页面的浏览器请求；如需从其他域名的页面调用，用环境变量 `ALLOWED_ORIGINS`（逗号分隔）放行。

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

**RoomMap 3D** is an install-free mobile web application for **real-time monocular 3D room scanning and semantic mapping** on standard smartphones without LiDAR (e.g., Honor 200 Pro and other Android/iOS phones). Inspired by monocular Depth-from-Motion (DfM) + cloud VLM room reconstruction pipelines, it streams a live dual 3D view—a **true-color voxel-fused RGB point cloud** alongside a **clean architectural white-model room**—directly as you move your phone.

### Key Features

- **Real-Time Live Mapping**: Captures rear camera frames together with the orientation sensor (or the image motion on phones without a gyroscope) and runs depth estimation in a background thread, so you watch the colored point cloud, fitted walls, and recognized furniture grow live while panning or walking. Includes a built-in **3D-rendered virtual bedroom simulator** for desktop or camera-less testing.
- **Zero-Config Built-in Cloud VLM**: Off by default for new installations. Once enabled in Settings, powered by **Cloudflare Workers AI** (`@cf/google/gemma-4-26b-a4b-it` with automatic fallback to `@cf/mistralai/mistral-small-3.1-24b-instruct`)—no API keys required. Optional custom Gemini and OpenAI-compatible endpoints remain available under Advanced Settings.
- **Clean 3D Voxel-Fused Point Cloud**:
  - Automatically loads **Depth Anything V2 Small Metric Indoor (q8)** in the background for depth. Offline or on constrained networks it falls back to planar optical-flow DfM, which only projects the images onto a default-sized room and **cannot measure its size**.
  - Relative depth-discontinuity edge masking removes flying-pixel streaks between foreground furniture and background walls.
  - 3 cm spatial hash voxel grid (`VoxelPointCloud`) averages repeated observations and prunes isolated outlier noise.
  - Custom GPU vertex shader dynamically **cuts away camera-facing front walls** so the room interior stays unobstructed from any orbit angle.
- **Architectural White Model with Spatial Depth & Scale**:
  - Once you have turned full circle, all depth frames are solved jointly for the room's width, depth and height (using the entered lens height above the floor, or an assumed 1.35 m if unset) with an error range. Unreliable or unmeasured sizes are labelled, and you can enter tape-measured values at any time. Works best in portrait orientation, turning a full circle on the spot.
  - Sends the sharpest picture of every direction for recognition, then merges the sightings of each object by bearing, votes on its name, and drops one-off reports that other pictures contradict. Recognized furniture also helps tell wardrobes from walls when measuring the room.
  - Filters out things that are not furniture (wall art, rugs, curtains), snaps wall-backed furniture flush against walls with inward orientation, and resolves floor AABB collisions.
  - 3-point clay studio lighting, wall thickness & baseboards, grounded soft contact shadows, dynamic camera-facing wall cutaway, outer **Width / Depth / Height** 3D rulers, dashed floor distance lines, and one-tap **Iso / Top-Down / Interior / Walk-Through** camera presets.
- **Real Colours and Three Looks**:
  - One tap switches between **Realistic / Hybrid / Clay**. Furniture and appliances have models of their own (nightstand, cabinet, AC, fridge, washer, luggage, trash bin, fan and more), coloured from the pixels of the object in the photo.
  - **Doors and windows** are recognised and set into the wall. Their place and size come from where the line of sight meets the wall, so the depth behind the glass does not matter. They fold away together with the wall in front.
- **Loading and Quota**: Dialogs, live view and exporter load on demand, and files named after their content are cached for good. When the free cloud allowance of the day runs out, live indoor scans switch to recognition on the phone and say so (less accurate).
- **Flexible Capture & Export**: Also supports scanning from recorded room videos, guided gyro photo capture, and multi-photo reconstruction. Persists scans locally in IndexedDB with semantic search, object renaming, 3D point-to-point distance measurement, and **`.GLB` / `.PLY` / `.JSON`** export.

- **Outdoor Object / Building Mode**: Switch at the top of the live view, then walk around one car, shed or house. The cloud vision model finds it in each picture, and its width × depth × height are solved from where it meets the ground, the viewing angles and the depth. Ground and background seen through thin targets such as scooters are removed, and if the cloud does not recognise the target, whatever stands in the middle of the picture is used. Seen from one side only, the depth is a guess, and errors grow with distance and height.

### Architecture

| Layer | Implementation |
| --- | --- |
| **Frontend & 3D Rendering** | React 19 + TypeScript + Vite 7 + Three.js 0.180 (synced dual WebGL viewports, GPU point-cloud cutaway shader, parametric furniture models) |
| **On-Device Depth & Vision** | `@huggingface/transformers` (Depth Anything V2 Small Metric Indoor q8) + planar optical-flow DfM + depth edge mask |
| **3D Fusion & Layout Fitting** | `VoxelPointCloud` (3 cm 3D voxel fusion) + joint multi-frame room solver + wall snapping, collision separation & tabletop snapping |
| **Cloud Spatial VLM Backend** | Cloudflare Workers (Static Assets + Workers AI binding) and local Express 5 server (`server.js`) |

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
bun run test
bun run build

# Run local Express server (http://localhost:8080)
bun run start
```

> For local Node usage, set `GEMINI_API_KEY` or `OPENAI_API_KEY` (or configure a custom provider in the Settings modal). When deployed on Cloudflare Workers, enable the built-in Workers AI provider in Settings.
>
> Model files are relayed from Hugging Face through the app's own `/hf/` path (only the files the app uses), so phones that cannot reach Hugging Face can still load them.
>
> The `/api` endpoints only accept browser requests from the app's own pages. Set `ALLOWED_ORIGINS` (comma-separated) to allow other sites.

#### 2. Deploy to Cloudflare Workers

A ready-to-use [wrangler.jsonc](./wrangler.jsonc) with both `ASSETS` and `AI` bindings is included:

```bash
bun run build
npx wrangler deploy
```

> Note: Mobile browsers require **HTTPS** for rear camera (`getUserMedia`) and gyroscope access. Bind a custom domain in Cloudflare if `*.workers.dev` is restricted on your network.

### License

MIT
