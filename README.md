# dsh-efm-integration

English | [简体中文](README.zh.md)

`dsh-efm-integration` is a DeepSeek Harness (DSH) plugin bundle that adds coding
discipline, skill routing, execution limits, and archived-session maintenance to
the same underlying model. It does not replace the model, fork DSH, or modify the
upstream DeepSeek Harness checkout.

## What it adds

| Module | Behavior |
| --- | --- |
| `prompt` | Adds an action-first coding contract to the system prompt. |
| `skill-router` | Publishes `whenToUse` routing hints and injects `always-load` or resident skill bodies, deduplicating unchanged content. |
| `skill-guard` | Denies configured tools until their required skills have been loaded. |
| `verification` | Emits one corrective steer when a turn edits files without running a recognized verification command. |
| `execution-budget` | Applies soft and hard step/time limits to one agent turn. |
| `reasoning-budget` | Cancels a runaway reasoning stream and warns when accumulated reasoning is large. |
| `command-guard` | Refuses long foreground sleeps and filesystem-root scans before execution. |
| `bundled-skill` | Ships the `powershell-usage` skill and exposes it without a user-directory copy. |
| `archive-cleaner` | Adds a sidebar page that permanently deletes archived Sessions and their descendants. |
| `lsp-servers` | Owns the DSH LSP stack and adds a sidebar page to enable or disable language servers without restarting. |

All host plugins are mounted by `cordis.patch.yml`. `client.js` provides the web
sidebar pages. The bundle's `dsh.bundle.patch` and `dsh.client` fields tell DSH how
to load both halves.

## Requirements

- DSH `>=0.2.2-rc.5 <0.3.0`
- Node.js `>=24.9.0`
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
running tool. The soft limit adds one convergence message; the last allowed step
announces itself; the hard limit refuses the next step.

```yaml
- id: dsh-efm-integration-execution-budget
  config:
    softStepLimit: 25
    hardStepLimit: 50
    softTurnMinutes: 10
    hardTurnMinutes: 25
```

Set `softStepLimit` or `softTurnMinutes` to `0` to keep only the hard limit.
`hardStepLimit` must be greater than `softStepLimit`, and `hardTurnMinutes` must
be greater than `softTurnMinutes`, unless the soft value is `0`. Invalid values
fail at plugin load time.

DSH claims each step's inbox batch before `agent/pre-step` runs and never
restores it on rejection, so a hard stop that would drop pending operator input
instead admits exactly one final step. That step receives a "final step"
instruction, the operator's message reaches the model, and the following step is
refused. Input claimed by that refused step is put back into the inbox as
next-step context, so it opens the next turn instead of disappearing. The turn
then ends with reason `blocked`, so the user must send a new prompt to continue.

Elapsed time comes from a monotonic clock, so system clock changes do not move
the budget. The wall-clock limit is only evaluated at step boundaries: one long
tool call can run past `hardTurnMinutes` and finishes before the next step is
refused.

## Reasoning budget

`reasoning-budget` watches the assistant stream. If one model attempt emits more
than `maxStepReasoningChars` of reasoning, that attempt is cancelled. If
accumulated reasoning history exceeds `maxSessionReasoningChars`, the plugin adds
one advisory per turn, repeating only after the total grows by one twentieth of
the threshold.

```yaml
- id: dsh-efm-integration-reasoning-budget
  config:
    maxStepReasoningChars: 32000
    maxSessionReasoningChars: 80000
```

Set either character limit to `0` to disable that check. The plugin never changes
the selected model or reasoning effort.

The limits count characters, not tokens, so a CJK session reaches them at a
different token cost than an English one. The session advisory sums persisted
`reasoning` blocks; a provider adapter that discards thinking may make the
advisory unreliable.

DSH exposes no per-attempt abort, so the per-attempt cap cancels the whole active
turn with a `hook` cause: interrupted reasoning is persisted, partial tool calls
are dropped rather than left without results, and queued work survives because
the cancellation keeps the inbox. The cap also applies to subagent turns, which
share this process; there is no per-agent exemption.

The plugin does not rewrite historical reasoning. DSH's persistence read path only
accepts event types in its static catalog; an out-of-repo event without
`ignorable: true` makes the Session unloadable after restart. Earlier releases
could write `dsh-efm-integration/reasoning-replay` events. Current releases no
longer write them and reject the removed `historyReplay` / `historyKeepRecent`
options at load time.

### Repairing a Session from an earlier release

If DSH reports that a Session contains
`dsh-efm-integration/reasoning-replay` and the event is "not marked ignorable",
the Session was written by an earlier release. Stop DSH, then run the repair
utility against the affected Session file or the whole sessions directory:

```powershell
node scripts/repair-reasoning-replay.mjs "$env:USERPROFILE\.dsh\sessions" --dry-run
node scripts/repair-reasoning-replay.mjs "$env:USERPROFILE\.dsh\sessions"
```

The utility adds `ignorable: true` to legacy reasoning-replay events, creates a
timestamped `.bak-*` backup, and does not renumber events. Use the `DSH_HOME`
sessions path instead when `DSH_HOME` is customized.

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

## Language servers (LSP)

DSH ships an LSP stack (`@deepseek-ai/dsh-lsp`, `@deepseek-ai/dsh-lsp-stdio`,
`@deepseek-ai/dsh-tool-lsp`) but mounts none of it: a deployment must supply the
servers and the configuration. This bundle owns that stack. The `lsp-servers`
module mounts the `ctx.lsp` seam, one stdio provider per enabled server, and the
model-facing `lsp` tool.

The seam offers exactly four read-only operations — `goToDefinition`,
`findReferences`, `goToImplementation`, and `hover`. DSH deliberately excludes
diagnostics, symbol lists, rename, and formatting, so this bundle does not add
them either. Use `verification` (or a compiler) for correctness checks.

### Sidebar page

The web sidebar includes **语言服务器**. It lists each built-in preset, whether its
executable was found, and which launch line will be used, and lets you enable or
disable any preset. Changes are written to
`$DSH_HOME/plugins/dsh-efm-integration/lsp-servers.json` and take effect for
subsequent queries without restarting DSH.

| Preset | Extensions | Install |
| --- | --- | --- |
| `typescript` | `.ts .tsx .mts .cts .js .jsx .mjs .cjs` | `npm install -g typescript-language-server typescript` |
| `python` | `.py .pyi` | `pip install pyright`, `npm install -g pyright`, or `pip install python-lsp-server` |
| `cpp` | `.c .h .cpp .cc .cxx .hpp .hh .hxx` | put `clangd` on `PATH` |
| `java` | `.java` | Eclipse JDT LS with `JDTLS_HOME` (and `JAVA_HOME`), or `jdtls` on `PATH` |
| `rust` | `.rs` | `rustup component add rust-analyzer` |
| `go` | `.go` | `go install golang.org/x/tools/gopls@latest` |

No preset is enabled by default. Language-server processes are reclaimed when DSH
exits; the page shows a restart hint instead of killing processes, because
`dsh-lsp-stdio` owns the pooled servers and a hard kill would leave them running.

### Configuration

```yaml
- id: dsh-efm-integration-lsp-servers
  config:
    # Presets to start enabled when the store has no entry for them yet.
    presets: []
    # `lazy` keeps the lsp tool out of the model's tool list until a provider is
    # live; `always` mounts it permanently.
    toolMount: lazy
    # Refuse sidebar entries that name an arbitrary executable.
    allowCustomServers: false
    # Pin a launch line instead of probing PATH.
    launchOverrides:
      typescript:
        command: node
        args: ['C:/Users/you/AppData/Roaming/npm/node_modules/typescript-language-server/lib/cli.mjs', '--stdio']
    tool:
      maxLocations: 100
      maxResultChars: 16000
      timeoutMs: 60000
```

### Security boundary

The management route requires DSH authentication, an **owner** principal (API
tokens are refused), a same-origin request, and the header
`x-dsh-efm-integration-confirm: LSP_SERVER_CHANGE`.

A language server runs with the filesystem and process authority of the mounted
execution world, so the page cannot supply command lines unless
`allowCustomServers` is turned on in the plugin config. Even then, entries that
name a shell or script host (`cmd`, `powershell`, `pwsh`, `sh`, `bash`, `wscript`,
`mshta`, `rundll32`), contain shell metacharacters, or span multiple lines are
refused. Preset entries can never carry a command: they reference a built-in
preset id only.

### Windows note

The harness spawns without a shell, so an npm `.cmd` or `.ps1` shim cannot be
launched directly, and PATH lookups only accept `.exe`/`.com` targets. Presets
therefore read each installed package's own `package.json#bin` to find its
JavaScript entry point and run it with the harness's Node binary, searching both
every PATH directory and the sibling `lib/node_modules` of a `bin` directory.
`launchOverrides` is the fallback when a server lives outside those locations.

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
`scripts/`, `README.md`, `README.zh.md`, and `package.json`.

## License

MIT
