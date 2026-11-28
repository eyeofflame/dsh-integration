# DSH Integration Bundle Design

## Goal

Improve DeepSeek Harness coding behavior without changing the model or forking DSH. The deliverable is one installable DSH bundle containing focused plugin modules for a coding contract, Skill routing, and verification discipline.

## Non-goals

- Do not copy another product's complete private or versioned prompt verbatim.
- Do not modify the upstream DSH checkout.
- Do not claim universal parity with another coding agent.
- Do not write plugin state, dependencies, or credentials outside the selected DSH home/profile.

## Architecture

### `prompt`

Registers a compact `systemPrompt.section()` that defines the working contract:

- inspect before changing;
- preserve user changes;
- plan only when useful;
- use Skills when their trigger matches;
- keep MCP tool use narrow;
- verify before claiming completion;
- report unverified work explicitly.

The section is deliberately compact because DSH already contributes detailed per-tool guidance.

### `skill-router`

Uses real `ctx.skills`, `ctx.workingDirectory`, and `agent/pre-step` APIs.

At each pre-step it:

1. snapshots model-invocable Skills for the calling agent;
2. publishes a durable routing supplement containing `whenToUse` where absent from the native catalog;
3. loads full instructions for Skills marked `metadata.always-load: true` or listed in `residentSkills`;
4. deduplicates by a content digest against visible session history;
5. respects cancellation and Skill invocation policy.

The native `@deepseek-ai/dsh-tool-skill` remains responsible for the standard catalog and `skill` tool. This module supplements rather than replaces it.

### `bundled-skill`

Registers the packaged `powershell-usage` Skill and its references through a runtime SkillProvider. The Skill remains available without a copy under `~/.agents/skills`, `~/.dsh/skills`, or a project directory.

### `skill-guard`

Enforces configured tool/Skill prerequisites at `tools/pre-execute`.

- The default bundle rule requires `powershell-usage` before `pwsh`.
- Successful `skill` calls, explicit user invocation, resident Skill injection, and resumed-session history satisfy the prerequisite.
- Downstream permission denials remain authoritative.
- Missing Skill definitions fail explicitly instead of silently disabling the guard.

### `verification`

Observes real tool executions and the turn-stop boundary.

- `tools/post-execute` records successful mutations and successful verification commands for the calling agent and turn.
- `agent/turn-stopping` steers exactly once when the agent edited files but did not run a recognized verification command.
- The reminder asks for the narrowest relevant test, typecheck, lint, build, or explicit disclosure that verification was impossible.
- A configurable per-turn reminder cap prevents a stop loop.

### MCP tool loading

DSH's `mcp-client` supports `toolLoading: on-demand`, but a generic bundle cannot safely rewrite arbitrary existing server rows whose names and transports it does not own. The bundle therefore includes a prompt-level MCP discipline section and documented profile overrides. Users must set `toolLoading: on-demand` on their MCP server rows to obtain equivalent deferred tool-search context behavior.

## Data flow

```text
system prompt -> compact coding contract
agent/pre-step -> skill routing supplement + resident skill instructions
tool execution -> per-agent turn state
agent/turn-stopping -> one corrective verification steer if needed
```

## Safety

- No network calls from plugin runtime code.
- No writes to `$HOME` or `$DSH_HOME` by the plugin.
- No automatic package installation.
- All injected messages carry durable custom sources.
- Max one verification reminder per turn by default.

## Testing

- Prompt tests assert rendered system-prompt behavior through the real DSH `SystemPrompt` service.
- Skill tests drive a real DSH AgentLoop with runtime-registered Skills and a scripted LLM adapter.
- Verification tests drive real tool execution and inspect the next model request after turn-stop steering.
- A typecheck and production build validate package boundaries and exports.

## Acceptance criteria

- A matching Skill's `whenToUse` reaches the model.
- A resident Skill body is injected once and not duplicated at the next step.
- A file mutation without verification produces one corrective steer.
- A successful recognized verification command suppresses the steer.
- The bundled PowerShell Skill is discoverable without a user-directory copy.
- `pwsh` is denied before the required Skill body is present and allowed afterward.
- The output is packaged as an installable `dsh` bundle with `engines.dsh`.
