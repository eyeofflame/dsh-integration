import { describe, expect, it } from 'vitest'

import {
  findExtensionConflict,
  isServerName,
  parseEntryDraft,
  parseStoredServers,
  planMount,
  providerIdFor,
  serializeServers,
  type LspServerEntry,
} from '../src/lsp-servers/config.js'
import { LSP_PRESETS } from '../src/lsp-servers/presets.js'

const OPEN = { allowCustomServers: true }
const LOCKED = { allowCustomServers: false }

function customEntry(overrides: Partial<LspServerEntry> = {}): LspServerEntry {
  return {
    name: 'myserver',
    command: 'clangd',
    args: ['--background-index'],
    extensions: { '.c': 'c' },
    enabled: true,
    ...overrides,
  }
}

describe('lsp server entries', () => {
  it('accepts a preset entry and refuses a preset that carries a command', () => {
    expect(parseEntryDraft({ name: 'typescript', preset: 'typescript' }, LOCKED))
      .toEqual({ name: 'typescript', preset: 'typescript', enabled: true })

    expect(() => parseEntryDraft({ name: 'x', preset: 'nope' }, LOCKED))
      .toThrow('unknown preset "nope"')
    expect(() => parseEntryDraft({ name: 'x', preset: 'go', command: 'gopls' }, OPEN))
      .toThrow('preset entries must not carry command or args')
    expect(() => parseEntryDraft({ name: 'x', preset: 'go', extensions: { '.go': 'go' } }, OPEN))
      .toThrow('preset entries take extensions from the preset')
  })

  it('keeps custom commands behind the allowCustomServers switch', () => {
    expect(() => parseEntryDraft({ name: 'x', command: 'clangd', extensions: { '.c': 'c' } }, LOCKED))
      .toThrow('custom language servers are disabled')

    const parsed = parseEntryDraft({ name: 'x', command: 'clangd', extensions: { '.c': 'c' } }, OPEN)
    expect(parsed).toEqual({ name: 'x', command: 'clangd', args: [], extensions: { '.c': 'c' }, enabled: true })
  })

  it('refuses shells, script hosts, metacharacters, and multi-line commands', () => {
    const cases: Array<[string, string]> = [
      ['cmd.exe', 'shell or script host'],
      ['C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', 'shell or script host'],
      ['node; rm -rf /', 'shell metacharacters'],
      ['npx|more', 'shell metacharacters'],
      ['/bin/sh', 'shell or script host'],
    ]
    for (const [command, reason] of cases) {
      expect(() => parseEntryDraft({ name: 'x', command, extensions: { '.c': 'c' } }, OPEN), command)
        .toThrow(reason)
    }
    expect(() => parseEntryDraft({ name: 'x', command: 'clangd\n--evil', extensions: { '.c': 'c' } }, OPEN))
      .toThrow('single line')
  })

  it('normalizes extensions and rejects malformed maps', () => {
    expect(parseEntryDraft({ name: 'x', command: 'clangd', extensions: { '.C': 'cpp' } }, OPEN).extensions)
      .toEqual({ '.c': 'cpp' })
    expect(() => parseEntryDraft({ name: 'x', command: 'clangd', extensions: { c: 'cpp' } }, OPEN))
      .toThrow('invalid extension "c"')
    expect(() => parseEntryDraft({ name: 'x', command: 'clangd', extensions: {} }, OPEN))
      .toThrow('at least one entry')
    expect(() => parseEntryDraft({ name: 'x', command: 'clangd', extensions: { '.c': '' } }, OPEN))
      .toThrow('invalid language id')
    expect(() => parseEntryDraft({ name: 'BAD NAME', command: 'clangd', extensions: { '.c': 'c' } }, OPEN))
      .toThrow('^[a-z0-9]')
  })

  it('validates the stored document without losing the good entries', () => {
    const parsed = parseStoredServers({
      version: 2,
      servers: [
        { name: 'go', preset: 'go', enabled: true },
        { name: 'broken', preset: 'nope' },
        { name: 'go', preset: 'rust' },
      ],
    }, LOCKED)

    expect(parsed.servers).toEqual([{ name: 'go', preset: 'go', enabled: true }])
    expect(parsed.error).toContain('entry 2: unknown preset "nope"')
    expect(parsed.error).toContain('duplicate server name "go"')
  })

  it('reports a legacy version instead of loading it', () => {
    const parsed = parseStoredServers({ version: 1, servers: [] }, OPEN)
    expect(parsed.servers).toEqual([])
    expect(parsed.error).toContain('version: 2')
  })

  it('refuses custom entries while reading a store that no longer allows them', () => {
    const document = serializeServers([customEntry()])
    const reopened = parseStoredServers(JSON.parse(document) as unknown, LOCKED)
    expect(reopened.servers).toEqual([])
    expect(reopened.error).toContain('custom language servers are disabled')
  })

  it('round-trips through serialization', () => {
    const entries: LspServerEntry[] = [
      { name: 'typescript', preset: 'typescript', enabled: true },
      customEntry(),
      { name: 'off', preset: 'go', enabled: false },
    ]
    const text = serializeServers(entries)
    expect(text.endsWith('\n')).toBe(true)
    const parsed = parseStoredServers(JSON.parse(text) as unknown, OPEN)
    expect(parsed.servers).toEqual(entries)
    expect(parsed.error).toBeUndefined()
  })

  it('checks extension conflicts only among enabled entries', () => {
    const go: LspServerEntry = { name: 'go', preset: 'go', enabled: true }
    const disabledGo: LspServerEntry = { name: 'go-off', preset: 'go', enabled: false }
    const clash: LspServerEntry = { name: 'extra', command: 'custom', extensions: { '.go': 'go' }, enabled: true }

    expect(findExtensionConflict([go], clash)).toContain('.go is already claimed by "go"')
    expect(findExtensionConflict([disabledGo], clash)).toBeUndefined()
    expect(findExtensionConflict([go], disabledGo)).toBeUndefined()
  })

  it('plans a mount only for enabled entries with a resolvable launch', () => {
    const preset = LSP_PRESETS.find(entry => entry.id === 'go')!
    const entry: LspServerEntry = { name: 'go', preset: 'go', enabled: true }
    const launch = { command: '/usr/local/bin/gopls', args: [], source: 'gopls' }

    expect(planMount(entry, preset, launch)).toEqual({ mount: {
      entry,
      providerId: 'dsh-efm-integration-go',
      launch: { command: '/usr/local/bin/gopls', args: [] },
      extensions: { '.go': 'go' },
      source: 'gopls',
    } })
    expect(planMount({ ...entry, enabled: false }, preset, launch).error).toBe('disabled')
    expect(planMount(entry, preset, undefined).error).toContain('not installed on this machine')
    expect(planMount(entry, preset, undefined).error).toContain(preset.installHint)
    expect(planMount(entry, undefined, undefined).error).toContain('unknown preset "go"')
    expect(planMount(customEntry(), undefined, undefined).mount?.providerId).toBe(providerIdFor('myserver'))
  })

  it('namespacing provider ids and validating names', () => {
    expect(providerIdFor('go')).toBe('dsh-efm-integration-go')
    expect(isServerName('go')).toBe(true)
    expect(isServerName('Go Lang')).toBe(false)
    expect(isServerName('-lead')).toBe(false)
  })

  it('ships presets with disjoint lowercase extension maps', () => {
    const ids = LSP_PRESETS.map(preset => preset.id)
    expect(new Set(ids).size).toBe(ids.length)

    const claimed = new Map<string, string>()
    for (const preset of LSP_PRESETS) {
      expect(Object.keys(preset.extensions).length).toBeGreaterThan(0)
      for (const [extension, language] of Object.entries(preset.extensions)) {
        expect(extension).toMatch(/^\.[a-z0-9_+-]+$/)
        expect(language).toBeTruthy()
        const owner = claimed.get(extension)
        expect(owner, `${preset.id} reuses ${extension} from ${owner ?? 'nobody'}`).toBeUndefined()
        claimed.set(extension, preset.id)
      }
    }
    expect(ids).toEqual(['typescript', 'python', 'cpp', 'java', 'rust', 'go'])
  })
})
