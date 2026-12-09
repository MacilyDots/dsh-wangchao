# dsh-wangchao（王朝 · 御书房）

`dsh-wangchao` 是面向 DeepSeek Harness（DSH）的跨会话观察与御书房案台项目（社区维护，非 DeepSeek 官方插件）。

从 `0.5.2` 起，项目同时提供两部分制品，分发渠道与职责明确分离：

1. **DSH 插件包（npm）**：仍是运行在 DSH 内的跨会话观察插件，保留原有侧栏「御书房」面板入口。
2. **Windows 独立桌面预览版（御书房案台 `YuShuFang.exe`）**：独立下载的原生 Windows WPF 便携版（**非 MSI 安装包**），不依赖浏览器壳、不嵌入 DSH、关闭窗口不影响 DSH 宿主进程。

> **重要边界声明（请务必阅读）**
> - **真实通道尚未接通**：`0.5.2` 的 Windows 独立桌面壳**未接入实时 DSH 通道**，界面恒显示「实时 DSH：未接通」。
> - **快照不是实时**：即使本地放入受授权导出的静态只读快照，也仅供只读展示，**不代表实时连接或已同步**，且在所有离线/快照状态下**永不开放确认、退回或派发等写操作**。
> - **宿主入口未迁移**：当前 DeepSeek Harness 宿主侧栏底部**没有**「账户行右侧」正式扩展插槽（既有 `sidebar.footer.action` 渲染在设置行上方）。在不修改宿主、不注入 DOM/CSS 的前提下，插件仍保留原有 `sidebar.panellist` 的「御书房」入口。

---

## 实机界面预览（Windows 独立桌面便携版 · 模拟样例数据）

以下两张截图由 `0.5.2` Windows 便携版同一制品（`YuShuFang.exe` + `YuShuFang.dll`）仅加载本地模拟样例（`data\fixture-samples.json`）实机运行拍摄，不含任何真实快照或生产数据：

### 昼间主题（1280×800）
![御书房案台昼间主题实机截图](demo-home-day-1280x800.png)

### 夜间主题（1280×800）
![御书房案台夜间主题实机截图](demo-home-night-1280x800.png)

---

## 当前状态

| 项目 | 说明 |
|---|---|
| 候选版本 | `0.5.2` |
| npm 制品 | `dsh-wangchao`（仍是 DSH 插件本体） |
| Windows 桌面制品 | `YuShuFang` 原生 WPF 便携包（单独下载，**非 MSI**） |
| 实时 DSH 接通 | **未接通**（仅展示模拟样例与可选静态只读快照） |
| 桌面写操作 / 派发 | **全部禁用**（静态快照与离线状态均不可写、不派发） |
| 许可 | MIT |

---

## 一、Windows 独立桌面便携版（单独下载）

### 1.1 系统与运行时要求

- 操作系统：Windows 10 / 11（64 位）
- 运行时：当前为 framework-dependent 便携构建，需本机已安装 **.NET Core 3.1 Desktop Runtime（`Microsoft.WindowsDesktop.App 3.1.0`）**；暂未提供 self-contained 单文件或 MSI 安装包。
- 支持状态：`.NET Core 3.1` 已停止支持（EOL）。本预览版仅建议在**现有已装该运行时**的环境试用；不引导新用户为此安装已停更的运行时。后续如需面向新环境，优先评估迁移到受支持的现代 .NET / WPF 版本（不改变 0.5.2 已测产物）。
- 权限要求：**无需管理员权限**，不写注册表，不注册系统服务。

### 1.2 便携版包含的公开文件

将独立下载的便携包解压到任意用户目录（例如 `local-install-0.5.2\`），包含以下 5 个公开安全制品：

```text
local-install-0.5.2/
├── YuShuFang.exe
├── YuShuFang.dll
├── YuShuFang.deps.json
├── YuShuFang.runtimeconfig.json
└── data/
    └── fixture-samples.json
```

> 公开便携包**不包含**真实快照（`authorized-readonly-snapshot.json`）、本地状态缓存（`ui-state.json`）或运行日志。

### 1.3 启动、关闭与彻底移除

- **启动**：直接双击或在终端运行 `YuShuFang.exe`。窗口关闭仅结束该独立进程，不影响运行中的 DSH 宿主与端口。
- **可选命令行参数**：
  - `--offline`：强制离线启动（在初始化前生效，忽略静态快照在线状态，写操作禁用）。
  - `--nav home|inbox|projects|records`：指定启动页。
- **回退 / 卸载**：关闭 `YuShuFang.exe` 后，**直接删除解压目录即可彻底移除**（无安装程序、无系统残留）。

### 1.4 三态数据边界

桌面壳严格区分三种数据来源，绝不混用：

| 数据形态 | 来源 | 界面标识 | 写操作 |
|---|---|---|---|
| **模拟样例（夹具）** | `data\fixture-samples.json` | 首页顶部「模拟」朱印横幅；收件箱正文红字标示 | 禁用 |
| **静态授权只读快照** | 可选放入 `data\authorized-readonly-snapshot.json` | 「静态只读快照 · 仅供只读展示（非实时）」；超 24 小时标已过期 | 禁用 |
| **实时 DSH 通道** | 尚未接通（本版无实时接口） | 左下角恒显示「实时 DSH：未接通」 | 禁用 |

### 1.5 本版已具备的桌面能力

- 原生 Windows WPF 窗口，非 Edge/Chrome 浏览器壳，独立启停、关窗不关 DSH。
- 适配 `1280×800` 与 `960×640` 窗口尺寸，昼（宣纸墨绿）/ 夜（深墨暖白）双主题切换保留当前状态与主卷宗阅读滚动位置。
- 首页「手边奏折」+ 66% 主卷宗布局，批阅按钮固定于首页底栏且在未接通实时 DSH 时保持禁用；切换至非首页自动隐藏批阅按钮。
- 奏折收件箱支持点击定位原文、滚动入视野与金色高亮脉冲；首页点击「都察院告警」可直达对应告警项；状态严格标注「已阅 / 未阅」，**已阅不等于已修复**。
- 底部「问首辅」为本地占位浮层，不连接 DSH，不启动第二 Agent 宿主。

---

## 二、DSH 插件（npm）安装与说明

> 完整插件功能、配置项与旧版说明保留在 [README.plugin.md](README.plugin.md)（随 0.5.1 发布的功能文档，安装方式以本文为准）。

`npm` 发布的仍是 DSH 插件本体（不含 Windows 独立可执行程序）。如需在 DeepSeek Harness 中启用插件面板：

```powershell
# 请将 <profile> 替换为目标测试 profile
dsh plugin --profile <profile> add dsh-wangchao
```

或从本地 tarball 安装后重启 DSH，在左侧侧栏原 `sidebar.panellist` 入口打开「御书房」。

### 为什么 DSH 宿主入口仍在原位

- 经只读核对 DSH 侧栏扩展点契约，宿主仅提供 `sidebar.panellist`、`sidebar.settings` 与 `sidebar.footer.action`（渲染在设置行上方），**没有**「账户行右侧」的正式插槽。
- 本项目坚持不修改宿主程序、不做 DOM/CSS 注入，因此保留原 `sidebar.panellist` 入口，待后续宿主开放正式插槽后再行迁移。

### 插件默认安全策略

- 默认拒绝采集任何会话（`allowSessions: []`、`allowCwds: []`），排除规则优先。
- `observeOnly` 默认 `true`，`allowManualSummary` 默认 `false`（仅允许 `dryRun` 预览，不在后台调用模型）。
- 卸载：`dsh plugin --profile <profile> remove dsh-wangchao`（状态目录需按需手动保留或清理）。

---

## 三、已知限制（0.5.2）

1. **实时 DSH 通道未接通**：桌面壳目前无法实时读写 DSH，所有确认/退回/派发操作均已禁用；静态快照不是实时连接。
2. **运行时前置依赖**：Windows 便携版为 framework-dependent 构建，需要目标机已安装 `.NET Core 3.1 Desktop Runtime`。
3. **未验证场景**：125%/150% 高 DPI 缩放、多屏跨屏拖拽及全新无运行时环境尚未单独验收。
4. **「问首辅」仅为占位**：不发起模型调用，不连接 DSH 会话。
5. **宿主侧栏入口**：因宿主无账户旁正式插槽，原插件入口保持不变。

---

## 许可

MIT
