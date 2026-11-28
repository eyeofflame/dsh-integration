# DSH Integration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build an installable DSH bundle that improves coding discipline, Skill routing, and verification behavior for the same model.

**Architecture:** Three independent plugin modules share no mutable global state. A bundle patch mounts them beside the stock DSH base profile.

**Tech Stack:** TypeScript, DSH 0.2.3-alpha.2, Cordis 4.2.0-alpha.1, Vitest, pnpm.

**Spec:** `docs/superpowers/specs/2026-11-28-dsh-integration-design.md`

## Global Constraints

- Support `dsh >=0.2.3-alpha.2 <0.3.0`.
- Support Node.js `>=22.13`.
- Do not modify files outside the plugin repository.
- Do not add runtime network access.
- Keep each plugin module independently disableable.
- Use RED-GREEN-REFACTOR for every behavior.

---

### Task 1: Coding Contract Prompt

**Files:**
- Create: `src/prompt/index.ts`
- Test: `tests/prompt.test.ts`

**Interfaces:**
- Produces: `name`, `inject`, `apply(ctx)`.
- Consumes: `ctx.systemPrompt.section()`.

- [ ] **Step 1: Write the failing test**

```ts
it('adds coding and verification rules to the assembled prompt', async () => {
  const ctx = new Context()
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt, { includeHarnessIdentity: false })
  await ctx.plugin(IntegrationPrompt)
  const text = renderPrompt(await ctx.systemPrompt.assemble())
  expect(text).toContain('Inspect the repository before making assumptions')
  expect(text).toContain('Do not claim work is complete without verification evidence')
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm test tests/prompt.test.ts`
Expected: FAIL because `src/prompt/index.ts` does not exist.

- [ ] **Step 3: Implement the prompt section**

```ts
export const name = 'dsh-efm-integration-prompt'
export const inject = ['systemPrompt']
export function apply(ctx: Context): void {
  ctx.systemPrompt.section({ name: 'dsh-efm-integration:contract', order: 900, text: CONTRACT })
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm test tests/prompt.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/prompt/index.ts tests/prompt.test.ts
git commit -m "feat: add coding contract prompt"
```

### Task 2: Skill Routing Supplement

**Files:**
- Create: `src/skill-router/index.ts`
- Create: `tests/support/mock-adapter.ts`
- Create: `tests/support/session.ts`
- Test: `tests/skill-router.test.ts`

**Interfaces:**
- Consumes: `ctx.skills.snapshot()`, `ctx.skills.get()`, `ctx.workingDirectory.ensure()`, `ctx.agents`.
- Produces: durable `dsh-efm-integration-skill-router` and `dsh-efm-integration-resident-skill` context messages.

- [ ] **Step 1: Write failing routing and resident-load tests**

```ts
it('publishes whenToUse routing hints', async () => {
  const ctx = await harness()
  ctx.skills.register({
    name: 'firefox-fix',
    description: 'Fix Firefox-only UI defects.',
    whenToUse: 'Use when Chromium works but Firefox is broken.',
    source: 'test', content: '# Firefox fix',
  })
  const { agent, adapter } = await runPrompt(ctx, 'fix the Firefox shimmer')
  expect(requestText(adapter, 0)).toContain('Chromium works but Firefox is broken')
})

it('injects always-load skill bodies once', async () => {
  const ctx = await harness()
  ctx.skills.register({
    name: 'engineer-style',
    description: 'Persistent engineering style.',
    source: 'test',
    metadata: { 'always-load': true },
    content: 'Always inspect before editing.',
  })
  const { adapter } = await runPrompt(ctx, 'change the parser')
  expect(requestText(adapter, 0)).toContain('Always inspect before editing.')
})
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm test tests/skill-router.test.ts`
Expected: FAIL because `src/skill-router/index.ts` does not exist.

- [ ] **Step 3: Implement snapshots, digests, and message injection**

```ts
ctx.on('agent/pre-step', async ({ agent, signal }, next) => {
  const decision = await next()
  if (decision.kind === 'reject') return decision
  const cwd = await ctx.workingDirectory.ensure(agent, signal)
  const snapshot = await ctx.skills.snapshot({ cwd, signal, scope: agent })
  const injected = await buildRouterMessages(ctx, agent, snapshot, config, signal)
  return { ...decision, messages: [...decision.messages, ...injected] }
})
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `pnpm test tests/skill-router.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/skill-router tests/skill-router.test.ts tests/support
git commit -m "feat: improve skill routing and resident loading"
```

### Task 3: Verification Gate

**Files:**
- Create: `src/verification/index.ts`
- Test: `tests/verification.test.ts`

**Interfaces:**
- Consumes: `tools/post-execute`, `agent/pre-step`, `agent/turn-stopping`.
- Produces: at most one `dsh-efm-integration-verification-gate` steering message per turn.

- [ ] **Step 1: Write failing gate tests**

```ts
it('steers once after an edit without verification', async () => {
  const { adapter } = await runToolSequence('write', 'done')
  expect(adapter.requests).toHaveLength(2)
  expect(requestText(adapter, 1)).toContain('Verification gate')
})

it('does not steer after a successful test command', async () => {
  const { adapter } = await runToolSequence('write', 'pwsh', 'done')
  expect(adapter.requests).toHaveLength(1)
})
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm test tests/verification.test.ts`
Expected: FAIL because `src/verification/index.ts` does not exist.

- [ ] **Step 3: Implement per-agent state and turn-stop steering**

```ts
ctx.on('tools/post-execute', async (exec, result, next) => {
  const decision = await next()
  observeTool(exec, result, states)
  return decision
})
ctx.on('agent/turn-stopping', ({ agent, turn }) => {
  const state = states.get(agent)
  if (needsVerification(state, config)) agent.steer(createVerificationMessage())
})
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `pnpm test tests/verification.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/verification/index.ts tests/verification.test.ts
git commit -m "feat: add verification gate"
```

### Task 4: Bundle Documentation and Release Validation

**Files:**
- Create: `README.md`
- Create: `docs/mcp-on-demand.md`
- Modify: `cordis.patch.yml`
- Modify: `package.json`

**Interfaces:**
- Produces: installable `dsh.bundle` package and profile instructions.

- [ ] **Step 1: Document installation and MCP caveat**

```bash
dsh plugin --profile web add github:<owner>/dsh-efm-integration#<sha>
```

Document that MCP servers need `toolLoading: on-demand` in their profile patch.

- [ ] **Step 2: Run the full verification suite**

Run: `pnpm test && pnpm run typecheck && pnpm run build`
Expected: all commands exit 0.

- [ ] **Step 3: Inspect package contents**

Run: `pnpm pack --dry-run`
Expected: `lib`, `cordis.patch.yml`, `README.md`, and `docs` are included; tests and the upstream checkout are excluded.

- [ ] **Step 4: Commit**

```bash
git add README.md docs cordis.patch.yml package.json
git commit -m "docs: document bundle installation and verification"
```

---

## Self-Review

- Spec coverage: prompt contract -> Task 1; Skill routing -> Task 2; verification -> Task 3; MCP limitation and packaging -> Task 4.
- Placeholder scan: no TODO/TBD implementation steps.
- Type consistency: module names and message source kinds are consistent across tasks.
