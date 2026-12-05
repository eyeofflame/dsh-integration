import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  LSP_PRESETS,
  findPreset,
  resolvePresetLaunch,
  type PresetProbe,
} from '../src/lsp-servers/presets.js'

interface Fixture {
  platform?: NodeJS.Platform
  pathEntries?: string[]
  files?: string[]
  directories?: string[]
  dirListings?: Record<string, string[]>
  manifests?: Record<string, unknown>
  resolved?: Record<string, string>
  env?: Record<string, string | undefined>
  nodePath?: string
}

function probe(fixture: Fixture): PresetProbe {
  const files = new Set(fixture.files ?? [])
  const directories = new Set(fixture.directories ?? [])
  const resolved = fixture.resolved ?? {}
  const manifests = fixture.manifests ?? {}
  return {
    platform: fixture.platform ?? 'linux',
    pathEntries: fixture.pathEntries ?? [],
    nodePath: fixture.nodePath ?? '/runtime/node',
    env: fixture.env ?? {},
    isFile: path => files.has(path),
    isDirectory: path => directories.has(path),
    listFiles: directory => fixture.dirListings?.[directory] ?? [],
    readJson: path => manifests[path],
    which: name => resolved[name] ?? (files.has(name) ? name : undefined),
  }
}

/** A global npm install: `<prefix>/node_modules/<pkg>` with a manifest bin map. */
function npmInstall(prefix: string, pkg: string, bin: Record<string, string> | string) {
  const packageDir = join(prefix, 'node_modules', pkg)
  const entries = typeof bin === 'string' ? [join(packageDir, ...bin.split('/'))]
    : Object.values(bin).flatMap(value => [join(packageDir, ...value.split('/'))])
  return {
    packageDir,
    files: entries,
    manifests: { [join(packageDir, 'package.json')]: { bin } },
  }
}

describe('lsp presets', () => {
  it('launches a Windows npm global through the harness Node binary', () => {
    const install = npmInstall('C:\\npm', 'typescript-language-server', { 'typescript-language-server': 'lib/cli.mjs' })
    const launch = resolvePresetLaunch(findPreset('typescript')!, probe({
      platform: 'win32',
      pathEntries: ['C:\\npm'],
      files: [...install.files, join(install.packageDir, 'package.json')],
      manifests: install.manifests,
      nodePath: 'C:\\node\\node.exe',
    }))

    expect(launch).toEqual({
      command: 'C:\\node\\node.exe',
      args: [join(install.packageDir, 'lib', 'cli.mjs'), '--stdio'],
      source: 'typescript-language-server',
    })
  })

  it('finds packages under the sibling lib directory of a bin PATH entry', () => {
    const install = npmInstall('/usr/local/lib', 'typescript-language-server', 'server.js')
    const launch = resolvePresetLaunch(findPreset('typescript')!, probe({
      pathEntries: ['/usr/local/bin'],
      files: [...install.files, join(install.packageDir, 'package.json')],
      manifests: install.manifests,
    }))

    expect(launch?.command).toBe('/runtime/node')
    expect(launch?.args[0]).toBe(join('/usr/local/lib', 'node_modules', 'typescript-language-server', 'server.js'))
  })

  it('prefers the language-server bin key over the package bin', () => {
    const install = npmInstall('/npm', 'pyright', { pyright: 'index.js', 'pyright-langserver': 'langserver.index.js' })
    const launch = resolvePresetLaunch(findPreset('python')!, probe({
      pathEntries: ['/npm'],
      files: [...install.files, join(install.packageDir, 'package.json')],
      manifests: install.manifests,
    }))

    expect(launch?.args[0]).toBe(join(install.packageDir, 'langserver.index.js'))
  })

  it('ignores an install whose manifest bin entry is missing on disk', () => {
    const install = npmInstall('/npm', 'typescript-language-server', { 'typescript-language-server': 'lib/absent.mjs' })
    const launch = resolvePresetLaunch(findPreset('typescript')!, probe({
      pathEntries: ['/npm'],
      files: [join(install.packageDir, 'package.json')],
      manifests: install.manifests,
    }))

    expect(launch).toBeUndefined()
  })

  it('falls back to the bare executable when no package install exists', () => {
    const launch = resolvePresetLaunch(findPreset('typescript')!, probe({
      pathEntries: ['/usr/local/bin'],
      resolved: { 'typescript-language-server': '/usr/local/bin/typescript-language-server' },
    }))

    expect(launch).toEqual({
      command: '/usr/local/bin/typescript-language-server',
      args: ['--stdio'],
      source: 'typescript-language-server',
    })
  })

  it('orders python candidates as exe, npm bundle, then pylsp', () => {
    const preset = findPreset('python')!
    expect(resolvePresetLaunch(preset, probe({ resolved: { 'pyright-langserver': '/bin/pyright-langserver' } })))
      .toMatchObject({ command: '/bin/pyright-langserver' })

    const install = npmInstall('/npm', 'pyright', { 'pyright-langserver': 'langserver.index.js' })
    expect(resolvePresetLaunch(preset, probe({
      pathEntries: ['/npm'],
      files: [...install.files, join(install.packageDir, 'package.json')],
      manifests: install.manifests,
    }))).toMatchObject({ command: '/runtime/node' })

    expect(resolvePresetLaunch(preset, probe({ resolved: { pylsp: '/bin/pylsp' } })))
      .toMatchObject({ command: '/bin/pylsp' })
  })

  it('resolves native servers from PATH only', () => {
    for (const id of ['cpp', 'rust', 'go'] as const) {
      const preset = findPreset(id)!
      expect(resolvePresetLaunch(preset, probe({})), id).toBeUndefined()
      const name = { cpp: 'clangd', rust: 'rust-analyzer', go: 'gopls' }[id]
      expect(resolvePresetLaunch(preset, probe({ resolved: { [name]: `/bin/${name}` } })))
        .toEqual({ command: `/bin/${name}`, args: [], source: name })
    }
  })

  it('builds a JDT LS command from JDTLS_HOME and JAVA_HOME', () => {
    const jar = join('/jdtls', 'plugins', 'org.eclipse.equinox.launcher_1.6.0.jar')
    const configuration = join('/jdtls', 'config_linux')
    const launch = resolvePresetLaunch(findPreset('java')!, probe({
      env: { JDTLS_HOME: '/jdtls', JAVA_HOME: '/jdk' },
      directories: [join('/jdtls', 'plugins'), configuration],
      dirListings: { [join('/jdtls', 'plugins')]: ['org.eclipse.equinox.launcher_1.6.0.jar'] },
      files: [jar, join('/jdk', 'bin', 'java')],
    }))

    expect(launch).toEqual({
      command: join('/jdk', 'bin', 'java'),
      args: ['-jar', jar, '-configuration', configuration],
      source: 'JDTLS_HOME launcher',
    })
  })

  it('skips JDTLS_HOME when the launcher jar or configuration area is missing', () => {
    const launch = resolvePresetLaunch(findPreset('java')!, probe({
      env: { JDTLS_HOME: '/jdtls' },
      directories: [join('/jdtls', 'plugins')],
      dirListings: { [join('/jdtls', 'plugins')]: ['other.jar'] },
      resolved: { jdtls: '/bin/jdtls' },
    }))

    expect(launch).toEqual({ command: '/bin/jdtls', args: [], source: 'jdtls' })
  })

  it('falls back to PATH java when JAVA_HOME is unset', () => {
    const jar = join('/jdtls', 'plugins', 'org.eclipse.equinox.launcher.jar')
    const launch = resolvePresetLaunch(findPreset('java')!, probe({
      env: { JDTLS_HOME: '/jdtls' },
      directories: [join('/jdtls', 'plugins'), join('/jdtls', 'config_linux')],
      dirListings: { [join('/jdtls', 'plugins')]: ['org.eclipse.equinox.launcher.jar'] },
      files: [jar],
      resolved: { java: '/usr/bin/java' },
    }))

    expect(launch?.command).toBe('/usr/bin/java')
  })

  it('reports no launch for every preset on a machine with nothing installed', () => {
    for (const preset of LSP_PRESETS) {
      expect(resolvePresetLaunch(preset, probe({})), preset.id).toBeUndefined()
    }
  })

  it('looks presets up by id', () => {
    expect(findPreset('typescript')?.label).toBe('TypeScript / JavaScript')
    expect(findPreset('nope')).toBeUndefined()
  })
})
