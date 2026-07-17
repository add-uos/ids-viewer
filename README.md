# IDS Viewer

硬件 ID 全方位筛查工具 —— 基于 PCI / USB `.ids` 文件的浏览器端硬件信息查询器。
支持按 ID / 名称搜索、树形筛选、子系统详情、本地上传合并、导出与批量复制。

> Zero-dependency：服务端仅使用 Node 内置 `http` 模块，前端为原生 HTML/Tailwind(CDN)/Web Worker。

---

## 特性

- **双数据源**：PCI（`pci-ids.ucw.cz`）与 USB（`linux-usb.org`），优先抓取网络最新版。
- **自动兜底**：网络不可用时自动回退到本地 `ids/pci.ids` / `ids/usb.ids`，仍可正常使用。
- **高性能解析**：`.ids` 文件在 Web Worker 中解析（68K+ 行），主线程不卡顿；列表采用滚动增量渲染（虚拟分页）。
- **智能搜索**（防抖 120ms）
  - 纯十六进制输入（如 `8086`）：按 ID 前缀匹配 vendor / device / subsystem。
  - 1–2 字符仅匹配 vendor；≥3 字符下钻到 device。
  - **复合 ID 精确定位**：输入 `025e:8008`、`025e 8008`、`025e-8008` 等两段十六进制，精确匹配 `VID:PID`、PCI 子系统 `subvendor:subdevice` 或 USB `VID:接口ID`。
  - 混合输入（如 `Ethernet`）：按名称模糊匹配，命中段高亮。
- **详情面板**：展开 PCI 子系统（`subvendor:subdevice`）或 USB 接口，支持局部二次搜索。
- **本地上传合并**：拖拽 / 选择 `.ids` 文件，自动识别格式（PCI/USB）并与当前数据合并，带来源徽章（`net` / `local`，Lucide 图标）。刷新不影响已上传的本地数据。
- **导出与复制**
  - 单条复制 `VID:PID`。
  - 导出筛选结果为 CSV / JSON。
  - 勾选多条设备，批量复制换行分隔的 `VID:PID` 列表。
- **亮 / 暗主题切换**：头部一键切换，记忆选择（`localStorage`），首次访问跟随系统 `prefers-color-scheme`，首帧前应用无闪烁。Fira Code 等宽字体显示 ID，Lucide SVG 图标（无 emoji）。

---

## 快速开始

### 环境要求

- Node.js ≥ 18（使用内置全局 `fetch` 与 ES Modules）

### 安装与运行

```bash
git clone <repo-url>
cd ids-viwer
npm start
```

浏览器打开 [http://localhost:3000](http://localhost:3000)。

> 无需 `npm install` —— 项目没有任何运行时依赖。

### 自定义端口

```bash
PORT=8080 npm start
```

### 服务管理脚本（推荐）

仓库自带 `ids-viewer.sh`，支持后台启动 / 停止 / 重启 / 状态 / 日志：

```bash
./ids-viewer.sh start     # 后台启动（等待端口就绪）
./ids-viewer.sh stop      # 停止（优雅退出，必要时 SIGKILL 兜底）
./ids-viewer.sh restart   # 重启
./ids-viewer.sh status    # 查看运行状态（未运行时退出码 3）
./ids-viewer.sh logs      # 跟踪日志（Ctrl+C 退出）
./ids-viewer.sh fg        # 前台运行（Ctrl+C 停止）
./ids-viewer.sh help      # 帮助
```

- PID 记录在 `.ids-viewer.pid`，日志写入 `.ids-viewer.log`（已加入 `.gitignore`）。
- 端口 / node 路径可用环境变量覆盖：`PORT=8080 NODE=/usr/bin/node ./ids-viewer.sh start`。

### 停止服务

- 用脚本：`./ids-viewer.sh stop`
- 前台运行时：在终端按 **`Ctrl + C`**。
- 后台 / 终端已关闭时，按端口杀进程：

```bash
lsof -ti:3000 | xargs kill
# 或
fuser -k 3000/tcp
```

---

## 部署到 Vercel

项目已支持 Vercel 部署：动态接口拆分为 `api/` 下的 Serverless Functions，静态文件在 `public/`，`vercel.json` 负责路由与函数配置。

### 方式 A：Git 仓库连接（推荐）

1. 把仓库推送到 GitHub/GitLab/Bitbucket。
2. 在 Vercel 控制台 **Add New → Project**，导入该仓库。
3. 框架预设选 **Other**，其余保持默认（无需 Build Command、无需 Output Directory）。
4. 点击 **Deploy**。部署完成后访问 Vercel 分配的域名即可。

### 方式 B：Vercel CLI

```bash
npm i -g vercel
cd ids-viwer
vercel          # 首次部署（预览）
vercel --prod   # 部署到生产
```

### 关键配置说明（`vercel.json`）

| 配置 | 作用 |
|------|------|
| `api/*.js` → Serverless Function | `/api/pci`、`/api/usb`、`/api/refresh`、`/api/status` |
| `includeFiles: ids/**` | 把本地兜底 `.ids` 打包进函数运行时（函数默认不包含项目全部文件系统） |
| `rewrites` | 把 `/`、`/app.js`、`/styles.css`、`/worker.js` 映射到 `public/` 下的实际文件 |
| `maxDuration: 10` | 函数最大执行时长（Hobby 计划上限 10s；Pro 可调高） |

> **关于缓存**：Serverless 函数无持久内存，但同一「温实例」会保留模块级缓存（`lib/sources.js` 中的 `cache`），所以高频访问时仍能命中缓存、减少对上游的请求。冷启动时会重新抓取（失败则回退 `ids/` 兜底）。
>
> **网络**：Vercel 函数可正常访问公网，因此上游 `pci-ids.ucw.cz` / `linux-usb.org` 通常直连成功，本地兜底仅作保险。
>
> **本地开发仍用 `node server.js`**：`server.js` 与 `api/*.js` 共享 `lib/sources.js`，两者行为一致。

---

## 项目结构

```
ids-viwer/
  ids/                 # 本地兜底数据
    pci.ids            # PCI ID 数据库（兜底）
    usb.ids            # USB ID 数据库（兜底）
  public/
    index.html         # 单页 UI（Tailwind CDN + Lucide + Google Fonts）
    app.js             # 主逻辑：搜索 / 树 / 导出 / 上传 / 状态 / 主题
    worker.js          # Web Worker：.ids 解析 + 多源合并
    styles.css         # 亮暗主题（CSS 变量）、徽章、高亮、骨架屏
  api/                 # Vercel Serverless Functions（与 server.js 行为一致）
    pci.js  usb.js  refresh.js  status.js
  lib/                 # 服务端共享逻辑（被 server.js 与 api/* 复用）
    sources.js         # 数据源抓取 / 缓存 / 本地兜底
    respond.js         # Vercel 函数响应工具
  server.js            # 本地 Node 服务：静态托管 + /api 抓取 + 内存缓存 + 本地兜底
  ids-viewer.sh        # 服务管理脚本（start/stop/restart/status/logs/fg）
  vercel.json          # Vercel 部署配置（函数、rewrites、includeFiles）
  package.json         # 仅声明 type:module 与启动脚本，无运行时依赖
  LICENSE              # MIT
  README.md
```

---

## HTTP API

所有 `/api/*` 响应均带 `Access-Control-Allow-Origin: *`，便于未来扩展为独立后端。

| 方法 | 路径 | 说明 |
|------|------|------|
| `GET` | `/api/pci` | 抓取最新 PCI `.ids`（失败回退本地）；返回纯文本 |
| `GET` | `/api/usb` | 抓取最新 USB `.ids`（失败回退本地）；返回纯文本 |
| `GET` | `/api/refresh?force=1` | 强制重新抓取（清缓存）；可选 `target=pci\|usb` |
| `GET` | `/api/status` | 返回各数据源缓存状态 |
| `GET` | `/ids/<file>` | 直接访问本地兜底文件 |

### 响应头（`/api/pci`、`/api/usb`）

| Header | 含义 |
|--------|------|
| `X-Ids-Source` | `network` 或 `local`（兜底） |
| `X-Ids-Version` | 从 `.ids` 头部解析的版本号 |
| `X-Ids-Date` | 从 `.ids` 头部解析的日期 |
| `X-Ids-Warning` | 非空表示使用了兜底 / 有告警 |

---

## `.ids` 文件格式

解析按缩进层级进行：

```
<4hex>  <vendor_name>            # 顶格：vendor
\t<4hex>  <device_name>          # 1 tab：device
\t\t<4hex> <4hex>  <name>        # 2 tabs：PCI subsystem（subvendor subdevice）
\t\t<2hex>  <name>               # 2 tabs：USB interface（单 2 位 hex ID）
```

- `#` 开头的行为注释，跳过。
- 版本 / 日期元数据从头部 `# Version:` / `# Date:` 提取。

### 多源合并规则

网络数据与本地上传数据合并时：

1. 相同 vendor id → 合并其 device 数组。
2. 相同 device id → 合并其 subsystem / interface 数组。
3. `source` 取并集，用于显示来源徽章。

---

## 使用示例

| 操作 | 效果 |
|------|------|
| 搜索 `8086` | 命中 Intel vendor 及其全部 device |
| 搜索 `025e:8008` 或 `025e 8008` | 精确定位 PCI 子系统 `025e:8008` 所在的 vendor/device |
| 搜索 `7a0` | 命中 Loongson 系列设备（前缀匹配） |
| 搜索 `Ethernet` | 名称模糊命中，高亮显示 |
| 点 vendor → 点 device | 展开子系统 / 接口详情 |
| 头部点 ☀ / ☾ 图标 | 切换亮 / 暗主题，记忆选择 |
| 拖入 `.ids` 文件 | 合并显示，出现 `local` 徽章，刷新不丢失 |
| 勾选多个 device → 导出 | CSV / JSON，或批量复制 `VID:PID` |

---

## 数据来源与版权

- PCI IDs：[https://pci-ids.ucw.cz/](https://pci-ids.ucw.cz/) —— 维护者 Albert Pool、Martin Mares 等，遵循 GPL v2+ 或 3-clause BSD。
- USB IDs：[https://linux-usb.org/usb.ids](https://linux-usb.org/usb.ids) —— 维护者 Stephen J. Gowdy。
- 仓库内 `ids/*.ids` 为上述项目的副本，仅作离线兜底，版权归各自维护者。

本工具（`server.js`、`public/*` 源码）基于 **MIT** 协议（见 [LICENSE](./LICENSE)）。

---

## License

[MIT](./LICENSE)
