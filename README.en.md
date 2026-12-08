# Wangchao (dsh-wangchao)

[简体中文](README.md) | English

Wangchao is a cross-session control plugin for DeepSeek Harness (DSH). It provides the “Imperial Study” workspace: one place for authorized sessions, project research, ideas, memory, memorials, and governance state, with traceable sources. This document covers version `0.5.1`.

## What it is for

When work is spread across many conversations, the hard part is not model capability but knowing where context lives, where a conclusion came from, and what the current permission boundary is. Wangchao:

- reads only explicitly authorized sessions and exposes status, detail, summaries, and references;
- keeps conclusions, facts, hypotheses, and model suggestions separate;
- separates “adopt a plan” from “execute a task”; execution is off by default;
- marks uncertain outcomes as unknown instead of retrying or backfilling silently.

## The workspace

- **Chief**: a read-only adviser. It can read authorized summaries, project facts, and citations, and propose plans. It cannot modify files or dispatch execution directly.
- **Plans and tasks**: you can adopt, reject, or copy them. Execution requires separate authorization and per-task confirmation. This version accepts dispatch only in explicitly configured, isolated fake-model tests. Real execution remains frozen.
- **Projects and research**: stages, lifecycle events, idea inbox, fact claims, disputes, and recovery packs.
- **Memory**: layered memory, search, context compilation, review queue, and manual review entry points.
- **Terms, inbox, and charter**: chief terms and handover, a read-only memorial inbox, and the rule text with its version.
- **Treasury and Censorate**: local budget observation, anomalies, and “unverified” states. When something cannot be checked, the UI says so rather than showing a false pass.
- **Desktop workspace**: light/dark themes, report bar, evidence drawer, and a standalone window.

## Permissions and defaults

- **Read-only by default**: sessions outside the configured allowlist are not collected; revoked access does not keep serving old content.
- **Execution is off by default**: enabling it requires a separate configuration step and still passes the root guard, execution policy, budget gate, and task lifecycle checks.
- **Adoption is not execution**: adoption is a local archive only; execution needs a separate confirmation.
- **Unknown stays blocked**: unknown results, unknown cost, or unconfirmed stops remain blocking. They are not retried automatically or treated as zero cost.
- **Local budget is not a provider bill ceiling**: it is a local estimate and circuit breaker; actual charges follow the provider bill.

## Install

Download `dsh-wangchao-0.5.1.tgz` from the [v0.5.1 release page](https://github.com/MacilyDots/dsh-wangchao/releases/tag/v0.5.1) and verify it against the SHA-256 listed there. This example uses the CLI-managed `web` profile.

```powershell
$archive = (Resolve-Path './dsh-wangchao-0.5.1.tgz').Path
dsh plugin --profile web add $archive
```

Desktop users manage installation through the Desktop plugin interface. To configure observation mode explicitly, add the following to a profile with Wangchao installed.

```yaml
- insert:
    - id: dsh-wangchao
      name: dsh-wangchao
      config:
        observeOnly: true
```

`observeOnly: true` enables read-only observation only. Enable other capabilities one by one for your own profile; do not copy another machine's production configuration.

### Upgrade

1. Stop DSH and back up the target profile's `package.json`, `cordis.patch.yml`, and Wangchao state directory.
2. Install the 0.5.1 package as shown above and retain the existing profile configuration.
3. After start-up, verify the package version is `0.5.1` and that the existing configuration, task ledger, authorization scope, and shutdown records were not rewritten.
4. In the workspace, check session status, task list, and Censorate notices. Unknown cost or unconfirmed stops must remain as they are.

## Fixes in 0.5.1

- **Pre-start failure cleanup**: a failure before the execution unit is called is recorded as `failed / not-started`, the child registration for that attempt is removed, and the failure is not misreported as unknown cost. If start-up was attempted or evidence is incomplete, the result remains `unknown`.
- **Truncated output cleanup**: an execution that stops at `max-tokens` is recorded as failed. The child registration is cleared after identity, tool audit, and disposal are confirmed. If a summary stops at the limit without usable text, the run records `output-truncated-before-text` and possible charges without saving a summary.

## Verification status

- The 0.5.1 package version, release manifest, and packaged files have been checked for consistency.
- Targeted regressions cover the pre-start failure and truncated-output paths. Real model calls, real executor round-trips, and desktop visual acceptance require separate authorization and verification in the target profile.
- Install the `.tgz` with the profile plugin command shown above.

## License and security

MIT. See [SECURITY-ADVISORY.md](SECURITY-ADVISORY.md) for security boundaries and upgrade notes.

[![](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)
