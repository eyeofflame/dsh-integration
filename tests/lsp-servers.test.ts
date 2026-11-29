import { describe, expect, it } from 'vitest'

import {
  findExtensionConflict,
  parseServerDraft,
  parseStoredServers,
  serializeServers,
} from '../src/lsp-servers/config.js'

const TYPESCRIPT = {
  name: 'typescript',
  command: 'typescript-language-server',
  args: ['--stdio'],
  extensions: { '.ts': 'typescript', '.tsx': 'typescriptreact' },
}

describe('LSP server config', () => {
  it('normalizes a valid draft', () => {
    expect(parseServerDraft({
      name: ' typescript ',
      command: ' typescript-language-server ',
      args: ['--stdio'],
      extensions: { '.TS': 'typescript' },
    })).toEqual({
      name: 'typescript',
      command: 'typescript-language-server',
      args: ['--stdio'],
      extensions: { '.ts': 'typescript' },
    })
  })

  it('rejects malformed names, commands, args, and extensions', () => {
    expect(() => parseServerDraft({ ...TYPESCRIPT, name: 'Bad Name' })).toThrow('name must match')
    expect(() => parseServerDraft({ ...TYPESCRIPT, command: '' })).toThrow('command must be')
    expect(() => parseServerDraft({ ...TYPESCRIPT, command: 'sh\nrm' })).toThrow('single-line')
    expect(() => parseServerDraft({ ...TYPESCRIPT, args: ['ok', 3] })).toThrow('args[1]')
    expect(() => parseServerDraft({ ...TYPESCRIPT, extensions: {} })).toThrow('at least one')
    expect(() => parseServerDraft({ ...TYPESCRIPT, extensions: { ts: 'typescript' } })).toThrow('invalid extension')
    expect(() => parseServerDraft({ ...TYPESCRIPT, extensions: { '.ts': 'bad language' } })).toThrow('invalid language id')
  })

  it('skips invalid persisted entries and reports them', () => {
    const parsed = parseStoredServers({
      version: 1,
      servers: [
        TYPESCRIPT,
        { ...TYPESCRIPT, name: 'Bad Name' },
        { ...TYPESCRIPT, name: 'typescript' },
      ],
    })
    expect(parsed.servers).toHaveLength(1)
    expect(parsed.error).toContain('entry 2')
    expect(parsed.error).toContain('duplicate server name')
  })

  it('rejects an unknown file version', () => {
    expect(parseStoredServers({ version: 2, servers: [] })).toEqual({
      servers: [],
      error: 'LSP server file must contain { version: 1, servers: [...] }',
    })
  })

  it('round trips the durable file shape', () => {
    const parsed = parseStoredServers(JSON.parse(serializeServers([TYPESCRIPT])))
    expect(parsed).toEqual({ servers: [TYPESCRIPT] })
  })

  it('reports an extension claimed by another server', () => {
    expect(findExtensionConflict([TYPESCRIPT], {
      name: 'other',
      command: 'other-ls',
      args: [],
      extensions: { '.TS': 'typescript' },
    })).toBe('extension .ts is already claimed by "typescript"')
    expect(findExtensionConflict([TYPESCRIPT], {
      name: 'other',
      command: 'other-ls',
      args: [],
      extensions: { '.py': 'python' },
    })).toBeUndefined()
  })
})
