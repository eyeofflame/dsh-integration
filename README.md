# dsh-efm-integration

English | [简体中文](README.zh.md)

`dsh-efm-integration` is a DeepSeek Harness (DSH) plugin bundle that adds coding
discipline, skill routing, and archived-session maintenance to the
same underlying model. It does not replace the model, fork DSH, or modify the
upstream DeepSeek Harness checkout.

## What it adds

| Module | Behavior |
| --- | --- |
| `prompt` | Adds an action-first coding contract to the system prompt. |
| `skill-router` | Publishes `whenToUse` routing hints and injects `always-load` or resident skill bodies, deduplicating unchanged content. |
| `skill-guard` | Denies configured tools until their required skills have been loaded. |
| `command-guard` | Refuses long foreground sleeps and filesystem-root scans before execution. |
| `bundled-skill` | Ships the `powershell-usage` skill and exposes it without a user-directory copy. |
| `archive-cleaner` | Adds a sidebar page for safe or forced deletion of archived roots and their subagent descendants; live Sessions finish after a restart. |
| `lsp-servers` | Owns the DSH LSP stack and adds a sidebar page to enable or disable language servers without restarting. |

All host plugins are mounted by `cordis.patch.yml`. `client.js` provides the web
sidebar pages. The bundle's `dsh.bundle.patch` and `dsh.client` fields tell DSH how
to load both halves.

## Requirements

- DSH `>=0.2.2-rc.5 <0.3.0`
- Node.js `>=24.9.0`
- pnpm `10.18.3` when building from source

## Install

From npm (the published package, no build needed):

```sh
dsh plugin --profile web add dsh-efm-integration
```

`dsh plugin add` runs pnpm under the hood, so this resolves against the registry
your profile's pnpm uses. A freshly published version may take a while to reach
the npmmirror mirror; check with `pnpm view dsh-efm-integration version` or point
the profile at the official registry.

From a local checkout:

```sh
dsh plugin --profile web add /absolute/path/to/dsh-efm-integration
```

From a Git repository:

```sh
dsh plugin --profile web add github:eyeofflame/dsh-efm-integration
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

## System prompt

By default the `prompt` module appends one section — the coding-agent execution
contract — to the system prompt DSH assembles. To send a complete system prompt
of your own instead, set exactly one of `prompt` (inline text) or `promptFile`
(a UTF-8 file path) on the plugin row:

```yaml
- id: dsh-efm-integration-prompt
  name: 'dsh-efm-integration/prompt'
  config:
    promptFile: 'D:/prompts/system.md'
```

The configured text then **replaces every system-prompt section**: DSH's
first-party guidance, the harness identity opener, and this bundle's execution
contract are all dropped. Three things are deliberately unaffected:

- **Tool schemas** are still assembled and sent, so the model keeps its tools.
- **Runtime context** such as the current-directory snapshot is delivered as
  user-role context and is not part of the replaced text.
- **The text is not interpolated.** `{{…}}` stays literal, so a prompt that
  documents template syntax cannot break assembly.

Setting both keys, an empty `prompt`, a missing `promptFile`, or an empty file
fails at plugin load time. Sections from other plugins (skills, MCP
instructions, LSP guidance) are dropped as well, so a replacement prompt is
responsible for any guidance the model still needs.

### Custom prompt sidebar and pure mode

The **系统提示词** sidebar page saves a replacement prompt at runtime. It is
stored under `$DSH_HOME/plugins/dsh-efm-integration/system-prompt.json` and
takes effect from the next model step without restarting DSH. **恢复默认**
deletes the saved file and restores the bundled contract. Text is limited to
128 KiB (UTF-8).

The page also has an **agent preset** selector. The saved text can target one
DSH preset (`standard`, `minimal`, …) or **全部预设** (all presets, the original
global behavior). Only sessions using the target preset receive the replacement
and its pure-mode effects; other presets keep their own prompt, runtime context,
tools, and plugin injections. The selector lists the presets DSH currently
declares, hiding broken ones. A saved target that later disappears is reported
as unavailable and does not silently become global. Older single-prompt files
are migrated to the all-presets target.

A saved prompt activates **pure mode** for its target:

- The saved text becomes the only system prompt. Harness identity, skill
  routing, MCP instructions, tool guidance, and other plugins' sections are not
  sent.
- `skill-router` stops injecting user-role messages for those sessions.
- Runtime-context snapshots are stripped entirely — including every required
  context that plain suppression keeps (the working-directory snapshot, the
  subagent identity, and any other plugin's required context). The time-context
  plugin's per-step timestamp message is filtered out of the entering messages
  as well. A session that already retained a snapshot records one
  "runtime context: none" reminder when pure mode starts applying; snapshots
  already committed to history are never rewritten.
- Presets whose persona is a complete prompt (for example the bundled
  `minimal` preset) are overridden as well: the persona section is shadowed in
  the session's scope, so the saved prompt stays the only system prompt.
- Tools are denied for agents using the target preset (or for every agent with
  the all-presets target), so the model receives no tool schemas and cannot
  execute tools.

Deployment configuration wins: if `prompt`/`promptFile` is set on the plugin
row, the page is read-only and the configured replacement keeps its original
global semantics (tools and runtime context remain). The management route
requires an owner principal, a same-origin request, and the header
`x-dsh-efm-integration-confirm: SYSTEM_PROMPT_CHANGE`.

Pure mode has three limits: DSH records prompt changes as `system/message`
events in the Session; tools registered directly in an agent's own scope are
not affected by the global denial, so absolute zero tools cannot be guaranteed;
and a step already in progress may have resolved its tool set. Do not put
secrets in the saved text — it is model-visible and logged.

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

## Legacy session repair

Earlier releases shipped `execution-budget` and `reasoning-budget` modules; both
were removed in 0.4.0. The reasoning module once wrote
`dsh-efm-integration/reasoning-replay` events, and DSH refuses to load a Session
whose event type is outside its static catalog unless the event carries
`ignorable: true`.

If DSH reports such an event as "not marked ignorable", stop DSH and repair the
affected Session file or the whole sessions directory:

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

The web sidebar includes **清空全部存档会话**. It shows each archived root as a
group with its subagent descendants. Ordinary forks are independent Sessions and
are never included in a root's deletion group.

Two actions are available:

- **永久删除可删除的会话** uses
  `x-dsh-efm-integration-confirm: DELETE_ALL_ARCHIVED`. It deletes only groups
  with no live Agent and no running turn, subagent, job, or schedule. One busy
  group does not block the other groups.
- **强制删除全部存档会话** uses
  `x-dsh-efm-integration-confirm: FORCE_DELETE_ARCHIVED`. It first requests a stop
  for every non-blocked group. Groups that become quiescent are deleted
  immediately. Groups that still have a live Agent are queued in
  `$DSH_HOME/plugins/dsh-efm-integration/pending-deletions.json` and finalized
  when DSH next starts, after the Agent and its write handle are released.

Deletion removes:

- JSONL Session log directories for archived roots and their subagent
  descendants;
- the Sessions' Workspace accounting;
- their entries in the global archive set.

Both actions require DSH authentication and a same-origin POST; force does not
require the owner principal. Both still refuse non-JSONL persistence, an unknown
sessions root, or a path outside the per-Session `session-*` directory
convention; force does not bypass those checks. Workspace source files and shared attachments are preserved.
After a safe deletion the page reloads; a forced deletion that queued live groups
shows the restart requirement instead.

The route defaults to `dshHomePath('sessions')` and accepts plugin config when
the JSONL backend uses another root:

```yaml
- id: dsh-efm-integration-archive-cleaner
  name: 'dsh-efm-integration/archive-cleaner'
  config:
    sessionsRoot: 'D:/dsh-home/sessions'
    forceStopTimeoutMs: 5000
```

## Language servers (LSP)

DSH ships an LSP stack (`@deepseek-ai/dsh-lsp`, `@deepseek-ai/dsh-lsp-stdio`,
`@deepseek-ai/dsh-tool-lsp`) but mounts none of it: a deployment must supply the
servers and the configuration. This bundle owns that stack. The `lsp-servers`
module mounts the `ctx.lsp` seam, one stdio provider per enabled server, and the
model-facing `lsp` tool.

The seam offers exactly four read-only operations — `goToDefinition`,
`findReferences`, `goToImplementation`, and `hover`. DSH deliberately excludes
diagnostics, symbol lists, rename, and formatting, so this bundle does not add
them either. Use a compiler for correctness checks.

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
pnpm run build          # src/ -> lib/
```

`lib/` is generated and not committed. `client.js` is maintained by hand. Before
packaging, build first and then inspect the tarball:

```powershell
pnpm pack --pack-destination .pack
tar -tzf .pack/dsh-efm-integration-<version>.tgz
```

The package should contain `lib/`, `client.js`, `cordis.patch.yml`, `skills/`,
`scripts/`, `README.md`, `README.zh.md`, and `package.json`.

## License

MIT
