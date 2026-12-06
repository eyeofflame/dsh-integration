import { readFile } from 'node:fs/promises'
import vm from 'node:vm'
import { describe, expect, it } from 'vitest'

const createElement = (..._args: unknown[]) => null

interface Registration {
  options: { name: string; id?: string; key?: string; order?: number; label?: string }
  component: unknown
}

async function loadClient(): Promise<{
  moduleName: string
  registrations: Registration[]
  source: string
}> {
  const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')
  let loaded: {
    id: string
    factory: (require: (id: string) => unknown) => {
      name: string
      inject: string[]
      apply(ctx: unknown): void
    }
  } | undefined
  const context = vm.createContext({
    window: {
      __ModuleLoader__: {
        load(value: typeof loaded) { loaded = value },
      },
    },
    require: (id: string) => {
      if (id === 'react') return { createElement }
      throw new Error(`unexpected require ${id}`)
    },
  })

  vm.runInContext(source, context)
  expect(loaded?.id).toBe('dsh-efm-integration')

  const registrations: Registration[] = []
  const module = loaded!.factory(id => {
    if (id === 'react') return { createElement }
    throw new Error(`unexpected require ${id}`)
  })
  module.apply({
    slots: {
      inject(_name: string, callback: () => unknown) { return callback() },
      register(options: Registration['options'], component: unknown) {
        registrations.push({ options, component })
        return () => {}
      },
    },
  })

  return { moduleName: module.name, registrations, source }
}

describe('client bundle', () => {
  it('registers a sidebar panel and its main confirmation page for archived sessions', async () => {
    const { moduleName, registrations, source } = await loadClient()

    expect(moduleName).toBe('dsh-efm-integration-archive-cleaner')
    expect(registrations.map(entry => entry.options.name)).toEqual([
      'main', 'sidebar.panellist', 'main', 'sidebar.panellist', 'main', 'sidebar.panellist',
    ])

    const archive = registrations.find(entry => entry.options.id === 'dsh-efm-integration-archive-cleaner')
    expect(archive?.options.label).toBe('清空全部存档会话')
    expect(source).toContain('/plugins/dsh-efm-integration/archived-sessions')
    expect(source).toContain('DELETE_ALL_ARCHIVED')
    expect(source).toContain('FORCE_DELETE_ARCHIVED')
    expect(source).toContain('强制删除全部存档会话')
    expect(source).toContain('重启')
  })

  it('registers the language-server panel with its endpoint and confirmation contract', async () => {
    const { registrations, source } = await loadClient()

    const lsp = registrations.find(entry => entry.options.id === 'dsh-efm-integration-lsp-servers')
    expect(lsp?.options.label).toBe('语言服务器')
    expect(lsp?.options.order).toBe(21)
    expect(lsp?.component).toBeTypeOf('function')
    expect(source).toContain('/plugins/dsh-efm-integration/lsp-servers')
    expect(source).toContain('LSP_SERVER_CHANGE')
    expect(source).toContain('allowCustomServers')
    expect(source).toContain('重启')
  })

  it('registers the system prompt panel with its endpoint and confirmation contract', async () => {
    const { registrations, source } = await loadClient()

    const prompt = registrations.find(entry => entry.options.id === 'dsh-efm-integration-system-prompt')
    expect(prompt?.options.label).toBe('系统提示词')
    expect(prompt?.options.order).toBe(22)
    expect(prompt?.options.name).toBe('sidebar.panellist')
    expect(registrations.filter(entry => entry.options.key === 'dsh-efm-integration-system-prompt')).toHaveLength(1)
    expect(source).toContain('/plugins/dsh-efm-integration/system-prompt')
    expect(source).toContain('SYSTEM_PROMPT_CHANGE')
    expect(source).toContain('targetPreset')
    expect(source).toContain('全部预设')
  })
})
