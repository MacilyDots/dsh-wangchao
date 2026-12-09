# YuShuFang Desktop Shell（0.5.2 预览版源码）

这是 Windows 独立桌面预览版（御书房案台）的源码与构建说明。它是**独立制品**，不进入 npm 插件包，也不包含任何桌面二进制。

## 运行时说明

- 目标：Windows 10 / 11（64 位）。
- 当前为 **framework-dependent** 构建，需要本机已安装 `.NET Core 3.1 Desktop Runtime`（`Microsoft.WindowsDesktop.App 3.1.0`）。
- `.NET Core 3.1` 已停止支持（EOL），本预览版仅建议在**现有已装该运行时**的环境试用；不建议新用户为此安装已停更的运行时。后续如需面向新环境，优先评估迁移到受支持的现代 .NET / WPF 版本。
- 便携、无 MSI、无需管理员权限、不写注册表；关闭窗口不影响 DSH 宿主。

## 构建

```powershell
.\build.cmd            # dotnet build -c Release
.\publish.cmd          # 发布到 dist\ 并复制 data\fixture-samples.json
```

产物：`dist\YuShuFang.exe`（连同 `YuShuFang.dll`、`YuShuFang.deps.json`、`YuShuFang.runtimeconfig.json`、`data\fixture-samples.json`）。

## 测试

```powershell
.\test.cmd             # 逻辑测试，写入 evidence\R1\test-results.json（如目录存在）
```

> 本目录只带最小合成夹具；测试脚本输出的 evidence 目录不随仓库提交。

## 运行与停止

```powershell
.\start.cmd            # 启动 dist\YuShuFang.exe
.\stop.cmd             # 只结束与本目录 dist 路径一致的实例，不影响其他同名进程
```

## 数据边界

- `data\fixture-samples.json`：最小合成夹具（模拟样例），界面会醒目显示「模拟」。
- 本源码目录**不包含**：真实快照（`authorized-readonly-snapshot.json`）、`ui-state.json`、运行日志、调试符号（pdb）、发布缓存。
- 实时 DSH 通道本版未接通；静态快照与离线状态均不开放确认/退回/派发。

## 目录

| 路径 | 说明 |
|---|---|
| `src\YuShuFang` | WPF 应用源码（App、MainWindow、ViewModel、Services、Themes） |
| `tests\LogicTests` | 三态/离线/收件箱/持久化逻辑测试 |
| `build.cmd` / `publish.cmd` | 构建与发布 |
| `start.cmd` / `stop.cmd` | 启动与精确停止 |
| `test.cmd` | 回归测试 |
| `tools\stop-isolated.ps1` | 按可执行路径精确停止隔离实例 |
| `data\fixture-samples.json` | 最小合成夹具 |
