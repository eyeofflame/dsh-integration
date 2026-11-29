import { readFile } from 'node:fs/promises'
import vm from 'node:vm'
import { describe, expect, it } from 'vitest'

const createElement = (..._args: unknown[]) => null

describe('archive cleaner client bundle', () => {
  it('registers a sidebar panel and its main confirmation page', async () => {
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

    const registrations: unknown[] = []
    const module = loaded!.factory(id => {
      if (id === 'react') return { createElement }
      throw new Error(`unexpected require ${id}`)
    })
    module.apply({
      slots: {
        inject(_name: string, callback: () => unknown) { return callback() },
        register(options: unknown, component: unknown) {
          registrations.push({ options, component })
          return () => {}
        },
      },
    })

    expect(module.name).toBe('dsh-efm-integration-archive-cleaner')
    expect(registrations.map((entry) => (entry as { options: { name: string } }).options.name))
      .toEqual(['main', 'sidebar.panellist', 'main', 'sidebar.panellist'])
  })
})
