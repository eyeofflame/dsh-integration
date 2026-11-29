# dsh-efm-integration

`dsh-efm-integration` is a DeepSeek Harness plugin bundle that strengthens coding-agent behavior for the same underlying model.

It adds nine focused layers:

- a compact, action-first coding-agent execution contract;
- enhanced Skill routing with `whenToUse` and always-load Skill bodies;
- a bundled PowerShell syntax Skill with a hard pre-tool guard;
- a verification gate that asks for tests, typechecking, linting, or a build before an edited turn ends without evidence;
- an execution budget that bounds one turn's step count and wall-clock time;
- a reasoning budget that cancels one runaway reasoning stream and omits older replayed reasoning;
- a command guard that refuses blocking sleeps and filesystem-root scans;
- a sidebar page that manages local LSP language servers;
- a sidebar maintenance page that permanently deletes archived Sessions.

It does not replace the model, fork DSH, or modify the upstream DeepSeek Harness checkout.

## Requirements

- DSH `>=0.2.3-alpha.2 <0.3.0`
- Node.js `>=22.13`

## Install

From a local checkout:

```sh
dsh plugin --profile web add /absolute/path/to/dsh-efm-integration
```

Or from GitHub after the repository is published:

```sh
dsh plugin --profile web add github:<owner>/dsh-efm-integration
```

The bundle runs `prepare` to build `lib/` when installed from a source checkout. Review the source before allowing pnpm to execute package build scripts.

Restart DSH after installation. Inspect the composed configuration with:

```sh
dsh --profile web --dump-config
```

## Skill routing

The stock DSH catalog exposes a Skill's `name` and `description`. This bundle adds a routing supplement that exposes `whenToUse`, allowing the model to select Skills whose trigger is more specific than their short description.

To keep a Skill active for the whole session, add this metadata to its `SKILL.md`:

```yaml
metadata:
  always-load: true
```

Alternatively, configure the module directly:

```yaml
- id: dsh-efm-integration-skill-router
  config:
    residentSkills:
      - engineer-style
      - project-conventions
    maxTriggerChars: 500
```

The body is injected once and refreshed only when the visible resident Skill content changes.

## Bundled PowerShell Skill

The bundle includes `powershell-usage` under `skills/powershell-usage/`, together with its syntax and edition-comparison references. This makes the Skill available even when the user directory does not contain a copy.

The bundled Skill is marked `always-load`, so its instructions enter the session before the first tool decision.

## Skill Guard

`skill-guard` enforces a hard precondition at `tools/pre-execute`. The default rule is:

```yaml
requiredSkillsByTool:
  pwsh:
    - powershell-usage
```

If a tool requires a Skill that is not loaded, the call is denied before execution. The model receives the exact Skill name and is expected to call `skill`, follow the instructions, and retry. Successful `skill` calls, explicit user Skill invocations, bundled resident Skills, and resumed-session history all satisfy the guard.

Additional rules can be configured:

```yaml
- id: dsh-efm-integration-skill-guard
  config:
    requiredSkillsByTool:
      pwsh:
        - powershell-usage
      some_other_tool:
        - required-skill-name
```

## Verification gate

The gate recognizes successful `write`, `edit`, `apply_patch`, and `str_replace_editor` calls. If the turn stops after a mutation without a recognized successful verification command, it emits one corrective steer.

Default recognized commands include npm/pnpm/yarn/bun test, typecheck, lint, or build; pytest, vitest, jest, Cargo test, Go test, .NET test, Maven test, and Gradle test.

Customize them when your project uses different commands:

```yaml
- id: dsh-efm-integration-verification
  config:
    mutationTools:
      - write
      - edit
      - apply_patch
    verificationCommandPattern: '(?:^|\\s)(?:just\\s+test|make\\s+check)\\b'
    maxRemindersPerTurn: 1
```

The reminder is advisory and limited to one continuation per turn by default.

## Execution budget

`execution-budget` bounds one turn so a self-verifying model cannot keep
exploring indefinitely. At the soft limit it adds one model-visible
convergence message; at the hard limit it refuses the next step. The budget is
checked at step boundaries, so it never interrupts a running tool.

```yaml
- id: dsh-efm-integration-execution-budget
  config:
    softStepLimit: 25
    hardStepLimit: 50
    softTurnMinutes: 10
    hardTurnMinutes: 25
```

Raise the limits for long, genuinely multi-phase work. `hardStepLimit` must be
greater than `softStepLimit`, and `hardTurnMinutes` greater than
`softTurnMinutes`.

## Reasoning budget

`reasoning-budget` watches the public assistant stream. If one model attempt
emits more than `maxStepReasoningChars` of reasoning, the turn is cancelled with
a hook reason; the next user turn starts normally.

When the accumulated reasoning history exceeds `maxSessionReasoningChars`, the
plugin records a durable message projection. With `historyReplay: omit`,
reasoning in assistant messages older than the latest `historyKeepRecent`
messages is replaced by a fixed placeholder in later model requests. The
assistant message, its block order, its tool calls, and every tool result stay
unchanged; the stale provider replay signature is removed so it cannot be sent
with text it no longer describes.

```yaml
- id: dsh-efm-integration-reasoning-budget
  config:
    maxStepReasoningChars: 32000
    maxSessionReasoningChars: 80000
    historyReplay: omit
    historyKeepRecent: 2
```

Set `maxStepReasoningChars` or `maxSessionReasoningChars` to `0` to disable that
check. Set `historyReplay: off` to keep the provider history untouched; the
plugin then adds one advisory per turn instead. The plugin never changes the
selected model or reasoning effort.

`historyReplay: omit` keeps every reasoning block structurally present, but a
provider that validates the original reasoning text or signature could reject
the request. If that happens, start a new Session with `historyReplay: off`;
messages in a Session that already recorded a projection keep that durable
decision.

The omission is a durable Session event. A Session that contains one needs this
plugin's projection to derive history; removing the plugin makes that Session
refuse further derivation until the projection is restored. `historyReplay:
off` does not undo events already recorded.

## Command guard

`command-guard` refuses a foreground shell call before execution when it waits
with `sleep`/`Start-Sleep` for at least `maxSleepSeconds`, or scans a filesystem
root. A call that sets `run_in_background: true` is allowed by default.

```yaml
- id: dsh-efm-integration-command-guard
  config:
    maxSleepSeconds: 30
    denyRootScans: true
    allowBackground: true
    extraDenyPatterns: []
```

The denial names the supported alternative: a background job with
`job_output`, an explicit `timeoutMs`, or a narrower path.

## LSP language servers

DSH ships the `dsh-lsp` capability seam, the `dsh-lsp-stdio` provider, and the
model-facing `dsh-tool-lsp` tool, but the default web bundle does not mount them.
This bundle mounts all three and adds **LSP 语言服务器** to the sidebar.

The page manages a JSON list at
`$DSH_HOME/plugins/dsh-efm-integration/lsp-servers.json`. Each entry is mounted
as one independent `dsh-lsp-stdio` child, so removing it disposes only that
provider. Entries cannot claim the same file extension.

Add a server with:

- **name** — stable slug (`^[a-z0-9][a-z0-9-]{0,63}$`);
- **command** — executable name or absolute path, launched without a shell;
- **args** — space-separated arguments;
- **extensions** — one `.ext=languageId` mapping per line.

The page shows whether each provider mounted. Language-server processes start
lazily on the first matching `lsp` query in a workspace; adding a server does
not start it.

This is code execution: the command runs with the DSH process's filesystem and
process authority. Only add trusted executables. The route requires owner
access, a same-origin request, and the explicit
`x-dsh-efm-integration-confirm: LSP_SERVER_CHANGE` header; the browser asks for
confirmation before every add or remove. The page does not accept environment
variables or secrets.

The bundle does not install language servers. When no provider claims a file
extension, the `lsp` tool reports `LSP_UNAVAILABLE`; ordinary `search` and
`read` remain available.

## Clear archived Sessions

The Web sidebar includes **清空全部存档会话**. Opening it shows the number of archived root Sessions plus all of their subagent Sessions. The destructive action requires browser confirmation and an explicit server-side confirmation header.

Deletion removes:

- JSONL Session log directories for archived roots and descendant subagent Sessions;
- the Sessions' Workspace accounting;
- their entries in the global archive set.

The operation refuses the whole batch if any target is running or has a live Agent, or if the active persistence backend does not resolve to JSONL storage.

Deletion preserves:

- workspace source files;
- content-addressed image and file attachments, which may be shared by unarchived Sessions.

After success the page reloads so the sidebar reflects the new Session catalog.

## MCP behavior

DSH supports deferred MCP tool loading through `toolLoading: on-demand`, but a generic bundle cannot safely rewrite server rows whose names, transports, and credentials it does not own.

For deferred MCP tool context behavior, enable on-demand loading on each MCP server. See [docs/mcp-on-demand.md](docs/mcp-on-demand.md).

## Development

Keep package-manager caches and test temporary files inside the repository:

```powershell
$env:PNPM_HOME = Join-Path (Get-Location) '.pnpm-home'
$env:PNPM_STORE_DIR = Join-Path (Get-Location) '.pnpm-store'
$env:PNPM_CACHE_DIR = Join-Path (Get-Location) '.pnpm-cache'
$env:npm_config_cache = Join-Path (Get-Location) '.npm-cache'
$env:TEMP = Join-Path (Get-Location) '.test-tmp'
$env:TMP = $env:TEMP

pnpm install --ignore-scripts
pnpm test
pnpm run typecheck
pnpm run build
```

## License

MIT
