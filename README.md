# dsh-efm-integration

`dsh-efm-integration` is a DeepSeek Harness (DSH) plugin bundle that adds coding
discipline, skill routing, execution limits, LSP management, and archived-session
maintenance to the same underlying model. It does not replace the model, fork DSH,
or modify the upstream DeepSeek Harness checkout.

## What it adds

| Module | Behavior |
| --- | --- |
| `prompt` | Adds an action-first coding contract to the system prompt. |
| `skill-router` | Publishes `whenToUse` routing hints and injects `always-load` or resident skill bodies, deduplicating unchanged content. |
| `skill-guard` | Denies configured tools until their required skills have been loaded. |
| `verification` | Emits one corrective steer when a turn edits files without running a recognized verification command. |
| `execution-budget` | Applies soft and hard step/time limits to one agent turn. |
| `reasoning-budget` | Cancels a runaway reasoning stream and can omit older replayed reasoning. |
| `command-guard` | Refuses long foreground sleeps and filesystem-root scans before execution. |
| `lsp-servers` | Adds a sidebar page that manages local stdio LSP servers and their providers. |
| `bundled-skill` | Ships the `powershell-usage` skill and exposes it without a user-directory copy. |
| `archive-cleaner` | Adds a sidebar page that permanently deletes archived Sessions and their descendants. |

All host plugins are mounted by `cordis.patch.yml`. `client.js` provides the web
sidebar pages. The bundle's `dsh.bundle.patch` and `dsh.client` fields tell DSH how
to load both halves.

## Requirements

- DSH `>=0.2.3-alpha.2 <0.3.0`
- Node.js `>=22.13`
- pnpm `10.18.3` when building from source

## Install

From a local checkout:

```sh
dsh plugin --profile web add /absolute/path/to/dsh-efm-integration
```

From a Git repository:

```sh
dsh plugin --profile web add github:<owner>/dsh-efm-integration
```

Installing from a source checkout can run the package's `prepare` script, which
builds `lib/` with TypeScript. Review the source before allowing package build
scripts to execute.

Restart DSH, then inspect the composed profile:

```sh
dsh --profile web --dump-config
```

The profile should contain the `dsh-efm-integration-client-anchor` row and the
other `dsh-efm-integration-*` plugin rows from `cordis.patch.yml`.

## Skill routing

The stock DSH catalog exposes a skill's `name` and `description`. This bundle adds
a routing supplement containing `whenToUse`, which is often more specific than the
short description.

Keep a skill active for the whole session with frontmatter:

```yaml
metadata:
  always-load: true
```

Or configure resident skills explicitly:

```yaml
- id: dsh-efm-integration-skill-router
  config:
    residentSkills:
      - engineer-style
      - project-conventions
    maxTriggerChars: 500
```

Resident content and the routing supplement are deduplicated by digest against
visible session history, so unchanged instructions are not injected again on the
next step.

## Bundled PowerShell skill

`powershell-usage` is packaged under `skills/powershell-usage/`, including its
syntax and version-difference references. It is marked `always-load`, so its
instructions are available before the first tool decision.

## Skill guard

`skill-guard` enforces prerequisites at `tools/pre-execute`. The default bundle
rule requires `powershell-usage` before the `pwsh` tool:

```yaml
requiredSkillsByTool:
  pwsh:
    - powershell-usage
```

A denied call receives the exact skill name and must retry after loading it. A
successful `skill` call, an explicit user skill invocation, a resident skill
injection, or a matching event in resumed session history satisfies the guard.
Additional tool/skill pairs can be added under the same configuration key.

## Verification gate

The gate recognises successful `write`, `edit`, `apply_patch`, and
`str_replace_editor` calls. If a turn stops after a mutation without a recognised
successful verification command, it emits one corrective steer.

The default command pattern covers npm/pnpm/yarn/bun `test`, `typecheck`, `lint`,
and `build`, plus pytest, vitest, jest, Cargo test, Go test, .NET test, Maven test,
and Gradle test. Override it for project-specific commands:

```yaml
- id: dsh-efm-integration-verification
  config:
    mutationTools:
      - write
      - edit
      - apply_patch
    verificationCommandPattern: '(?:^|\s)(?:just\s+test|make\s+check)\b'
    maxRemindersPerTurn: 1
```

The reminder is advisory and limited to one continuation per turn by default.

## Execution budget

`execution-budget` bounds one turn at step boundaries, so it never interrupts a
running tool. The soft limit adds one convergence message; the hard limit refuses
the next step.

```yaml
- id: dsh-efm-integration-execution-budget
  config:
    softStepLimit: 25
    hardStepLimit: 50
    softTurnMinutes: 10
    hardTurnMinutes: 25
```

`hardStepLimit` must be greater than `softStepLimit`, and `hardTurnMinutes` must be
greater than `softTurnMinutes`. Invalid values fail at plugin load time.

## Reasoning budget

`reasoning-budget` watches the assistant stream. If one model attempt emits more
than `maxStepReasoningChars` of reasoning, that attempt is cancelled with a hook
reason. If accumulated reasoning history exceeds `maxSessionReasoningChars`, the
plugin either adds one advisory per turn or records a durable history projection.

```yaml
- id: dsh-efm-integration-reasoning-budget
  config:
    maxStepReasoningChars: 32000
    maxSessionReasoningChars: 80000
    historyReplay: omit
    historyKeepRecent: 2
```

With `historyReplay: omit`, reasoning in assistant messages older than the latest
`historyKeepRecent` messages is replaced by a fixed placeholder in later requests.
The assistant message, block order, tool calls, and tool results stay unchanged;
the stale provider replay signature is removed together with the text it described.

Set either character limit to `0` to disable that check. Set `historyReplay: off`
to leave provider history untouched and emit only the advisory. The plugin never
changes the selected model or reasoning effort.

`historyReplay: omit` writes a durable `dsh-efm-integration/reasoning-replay`
event. A Session containing that event needs this plugin's projection to derive
history; removing the plugin prevents further derivation until the projection is
restored. `historyReplay: off` does not undo events that were already recorded.

## Command guard

`command-guard` refuses a foreground shell call before execution when it waits with
`sleep`/`Start-Sleep` for at least `maxSleepSeconds`, or scans a filesystem root.
Calls marked `run_in_background: true` are allowed by default.

```yaml
- id: dsh-efm-integration-command-guard
  config:
    maxSleepSeconds: 30
    denyRootScans: true
    allowBackground: true
    extraDenyPatterns: []
```

The denial names a supported alternative: a background job with `job_output`, an
explicit `timeoutMs`, or a narrower path.

## LSP language servers

The bundle mounts the `dsh-lsp` capability, the `dsh-lsp-stdio` provider, the
model-facing `dsh-tool-lsp` tool, and a sidebar page named **LSP 语言服务器**.

Saved servers are stored at:

```text
$DSH_HOME/plugins/dsh-efm-integration/lsp-servers.json
```

Each entry becomes an independent `dsh-lsp-stdio` provider. Removing an entry
disposes only that provider. Two entries cannot claim the same file extension.

A server entry has:

- **name** — stable slug matching `^[a-z0-9][a-z0-9-]{0,63}$`;
- **command** — executable name or absolute path, launched without a shell;
- **args** — space-separated arguments;
- **extensions** — one `.ext=languageId` mapping per line.

The page reports whether each provider mounted. Language-server executables run
with the DSH process's filesystem and process authority, so only add trusted
programs. The route requires owner access, a same-origin request, and the
`x-dsh-efm-integration-confirm: LSP_SERVER_CHANGE` header; the browser asks for
confirmation before every add or remove. The page does not accept environment
variables or secrets, and the bundle does not install language servers.

## Clear archived Sessions

The web sidebar includes **清空全部存档会话**. It counts the archived root
Sessions and all of their descendant Sessions. Deleting them requires browser
confirmation and the server-side header
`x-dsh-efm-integration-confirm: DELETE_ALL_ARCHIVED`.

Deletion removes:

- JSONL Session log directories for archived roots and their descendants;
- the Sessions' Workspace accounting;
- their entries in the global archive set.

The operation refuses the whole batch if any target is running or has a live
Agent, if persistence is not JSONL, or if a stored path does not follow the
per-Session `session-*` directory convention. Workspace source files and shared
attachments are preserved. After success the page reloads so the sidebar reflects
the new Session catalog.

## MCP tool loading

DSH's MCP client supports deferred tool loading, but this bundle does not rewrite
MCP server rows it does not own. To reduce MCP context, set `toolLoading:
on-demand` on each large or infrequently used server:

```yaml
- id: mcp
  config:
    servers:
      github:
        transport: stdio
        command: npx
        args: ['-y', '@modelcontextprotocol/server-github']
        toolLoading: on-demand
```

Existing server entries keep DSH's default unless explicitly overridden. Keep
credentials in DSH's credential provider rather than in this bundle or its files.

## Development

```powershell
pnpm install            # runs `prepare` and builds lib/
pnpm test               # all tests
pnpm run typecheck      # src/ and tests/
pnpm run build          # src/ -> lib/
```

Run one test file:

```powershell
pnpm exec vitest run tests/skill-guard.test.ts
```

`lib/` is generated and not committed. `client.js` is maintained by hand; the
client tests execute it directly in a VM. Before packaging, build first and then
inspect the tarball:

```powershell
pnpm pack --pack-destination .pack
tar -tzf .pack/dsh-efm-integration-<version>.tgz
```

The package should contain `lib/`, `client.js`, `cordis.patch.yml`, `skills/`,
`README.md`, and `package.json`.

## License

MIT
