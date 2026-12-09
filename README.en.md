# dsh-wangchao (Wangchao · YuShuFang)

`dsh-wangchao` is a community-maintained cross-session observation plugin and standalone desktop preview for DeepSeek Harness (DSH). It is not an official DeepSeek plugin.

Starting with `0.5.2`, distribution is split into two clearly separated artifacts:

1. **DSH Plugin (npm)**: Remains the in-host DeepSeek Harness observation plugin, keeping its existing sidebar panel entry.
2. **Windows Standalone Desktop Preview (`YuShuFang.exe`)**: Downloaded separately as a native Windows WPF **portable archive (not an MSI installer)**. It does not use a browser shell, does not embed DSH, and closing the window does not stop the DSH host.

> **Important Scope & Safety Notice**
> - **No live DSH channel yet**: The `0.5.2` Windows desktop shell does **not** connect to a live DSH channel and always displays `实时 DSH：未接通` (Live DSH: Disconnected).
> - **Snapshots are not live**: Even when an authorized read-only static snapshot is placed locally, it is strictly read-only, **never represents a live/synced connection**, and write actions (`Confirm` / `Return` / dispatch) remain **permanently disabled** in all snapshot and offline modes.
> - **Host sidebar entry unchanged**: DeepSeek Harness currently exposes **no official slot beside the account row** (`sidebar.footer.action` renders above Settings). Without patching the host or injecting DOM/CSS, the plugin keeps its existing `sidebar.panellist` entry.

---

## Real App Previews (Windows Portable Build · Fixture Data Only)

Both screenshots below were captured directly from the `0.5.2` Windows portable build (`YuShuFang.exe` + `YuShuFang.dll`) running solely with local mock fixtures (`data\fixture-samples.json`) — no real snapshots or production data:

### Day Theme (1280×800)
![YuShuFang Day Theme Real Capture](demo-home-day-1280x800.png)

### Night Theme (1280×800)
![YuShuFang Night Theme Real Capture](demo-home-night-1280x800.png)

---

## Release Matrix

| Item | Details |
|---|---|
| Candidate Version | `0.5.2` |
| npm Package | `dsh-wangchao` (DSH plugin only) |
| Windows Desktop Artifact | `YuShuFang` native WPF portable bundle (separate download, **not MSI**) |
| Live DSH Connection | **Not connected** (mock fixtures + optional read-only static snapshot only) |
| Desktop Write / Dispatch | **Always disabled** in offline & static-snapshot modes |
| License | MIT |

---

## 1. Windows Standalone Portable Preview (Separate Download)

### 1.1 Requirements

- OS: Windows 10 / 11 (64-bit)
- Runtime: Framework-dependent build requiring **.NET Core 3.1 Desktop Runtime (`Microsoft.WindowsDesktop.App 3.1.0`)** on the target machine. No self-contained binary or MSI installer is shipped in `0.5.2`.
- Support status: `.NET Core 3.1` is **end-of-life (EOL)**. This preview is only recommended for environments that **already have this runtime installed**; do not ask new users to install an EOL runtime. For new environments, evaluate a migration to a supported modern .NET/WPF release later (without changing the tested `0.5.2` artifacts).
- Privileges: **No administrator rights required**; writes no registry keys and installs no Windows services.

### 1.2 Public Portable Files

Extract the portable archive into any user-writable directory (e.g., `local-install-0.5.2\`):

```text
local-install-0.5.2/
├── YuShuFang.exe
├── YuShuFang.dll
├── YuShuFang.deps.json
├── YuShuFang.runtimeconfig.json
└── data/
    └── fixture-samples.json
```

> The public portable bundle **excludes** any real snapshots (`authorized-readonly-snapshot.json`), persisted UI state (`ui-state.json`), or logs.

### 1.3 Launch, Close, and Removal

- **Launch**: Run `YuShuFang.exe` directly. Closing the window terminates only the desktop process and leaves any running DSH host untouched.
- **CLI Flags**:
  - `--offline`: Forces offline mode before ViewModel initialization (static snapshots do not participate in online state; write actions remain disabled).
  - `--nav home|inbox|projects|records`: Opens directly on the specified view.
- **Uninstall / Rollback**: Close `YuShuFang.exe` and **delete the extracted folder**. No uninstaller is needed.

### 1.4 Three-State Data Separation

| State | Source | UI Indicator | Write Actions |
|---|---|---|---|
| **Mock Fixtures** | `data\fixture-samples.json` | Prominent "模拟" (Mock) seal banner on Home; red fixture notice in Inbox | Disabled |
| **Authorized Read-Only Snapshot** | Optional `data\authorized-readonly-snapshot.json` | Labeled static read-only snapshot (non-live); flagged expired after 24h | Disabled |
| **Live DSH Channel** | Not yet wired in `0.5.2` | Always shows `实时 DSH：未接通` (Live DSH: Disconnected) | Disabled |

### 1.5 Implemented Desktop Capabilities

- Native Windows WPF `WinExe` (no Edge/Chrome `--app`, no WebView2, no embedded DSH host).
- Supports `1280×800` and `960×640` layouts with Day/Night theme switching that preserves active view, dossier selection, expanded evidence state, and scroll reading position.
- Dossier-first Home layout (14% nav / 20% hand dossiers / 66% main dossier) with fixed bottom review actions (disabled until live channel exists) that automatically hide on non-Home pages.
- Inbox click-to-locate with scroll-into-view, golden pulse highlight, and cross-page alert jump from Home; read state is strictly `已阅 / 未阅` (Read / Unread) and never conflated with "Fixed".
- Bottom "Ask Chief" button opens a local placeholder popup without connecting to DSH or launching a second agent host.

---

## 2. DSH Plugin (npm)

> Full plugin features, configuration, and the previous documentation are preserved in [README.plugin.en.md](README.plugin.en.md) (feature docs from 0.5.1; installation steps below take precedence).

The `npm` package remains the DSH in-host plugin (it does not bundle the Windows `.exe`). Install into a test profile:

```powershell
dsh plugin --profile <profile> add dsh-wangchao
```

Restart DSH and open **御书房** from the sidebar.

### Why the Host Entry Has Not Moved

- Inspecting DSH's sidebar extension contract confirms there is **no official slot beside the account row** (`sidebar.footer.action` stacks above Settings).
- Because this project does not patch the DSH host or inject DOM/CSS, the plugin retains its original `sidebar.panellist` entry.

### Default Plugin Guardrails

- Deny-by-default collection (`allowSessions: []`, `allowCwds: []`; exclude rules take precedence).
- `observeOnly: true` and `allowManualSummary: false` by default (`dryRun` preview only, no background model calls).
- Removal: `dsh plugin --profile <profile> remove dsh-wangchao` (state directory is preserved until manually removed).

---

## 3. Known Limitations (0.5.2)

1. **No live DSH channel**: Real-time IPC/API to DSH is not implemented; all write/dispatch actions remain disabled and static snapshots never masquerade as live connections.
2. **Runtime dependency**: Requires `.NET Core 3.1 Desktop Runtime` on the machine (framework-dependent portable build).
3. **Unverified environments**: 125%/150% DPI scaling, multi-monitor dragging, and clean machines without .NET Core 3.1 Desktop Runtime have not been separately verified.
4. **Placeholder assistant**: "Ask Chief" is a local UI placeholder only.
5. **Host slot availability**: Original sidebar entry remains until the host provides an official account-adjacent slot.

---

## License

MIT
