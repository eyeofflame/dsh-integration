/**
 * Built-in language-server presets and their executable discovery.
 *
 * A preset owns its launch line: the management page can only enable or disable
 * a preset, never supply a command. Windows npm installs ship `.cmd` shims and
 * the harness spawns without a shell, so a `.cmd` cannot be spawned directly;
 * the `nodeModule` candidates launch the package's JavaScript entry with the
 * harness's own Node binary instead.
 * @module dsh-efm-integration/lsp-servers/presets
 */

import { dirname, join } from 'node:path'

/** One resolved launch line for a preset. */
export interface PresetLaunch {
  /** Absolute executable, or a bare name proven present on PATH. */
  readonly command: string
  /** Arguments passed to the executable (no shell interpolation). */
  readonly args: readonly string[]
  /** Where the launch came from, surfaced by the management page. */
  readonly source: string
}

/** One declared way a preset can start its server. */
export type PresetCandidate =
  | { readonly kind: 'exe'; readonly command: string; readonly args?: readonly string[] }
  | { readonly kind: 'nodeModule'; readonly pkg: string; readonly binKey?: string; readonly args?: readonly string[] }
  | { readonly kind: 'jdtlsHome'; readonly homeVariable: string }

/** One built-in language-server preset. */
export interface LspPreset {
  /** Stable id, also the persisted entry's `preset` field. */
  readonly id: string
  /** Sidebar and page label. */
  readonly label: string
  /** Lowercase leading-dot extension to LSP language id. */
  readonly extensions: Readonly<Record<string, string>>
  /** Launch candidates, tried in order. */
  readonly candidates: readonly PresetCandidate[]
  /** Shown when no candidate resolves. */
  readonly installHint: string
}

/** Filesystem facts the resolver needs; injected so tests stay hermetic. */
export interface PresetProbe {
  readonly platform: NodeJS.Platform
  /** PATH directories, in lookup order. */
  readonly pathEntries: readonly string[]
  /** Absolute Node executable used for `nodeModule` launches. */
  readonly nodePath: string
  /** Environment values, e.g. `JDTLS_HOME` and `JAVA_HOME`. */
  readonly env: Readonly<Record<string, string | undefined>>
  /** Whether one path exists as a regular file. */
  isFile(path: string): boolean
  /** Whether one path exists as a directory. */
  isDirectory(path: string): boolean
  /** Basenames directly inside one directory; empty when unreadable. */
  listFiles(directory: string): readonly string[]
  /** Parsed `package.json` content, or undefined when absent or unreadable. */
  readJson(path: string): unknown
  /**
   * Resolve one bare or absolute executable, or undefined when absent. Only
   * directly spawnable targets count: the harness spawns without a shell, so a
   * Windows `.cmd`/`.bat`/`.ps1` shim is not a usable answer.
   */
  which(name: string): string | undefined
}

/** Presets are opt-in: none is enabled until the page or config enables one. */
export const LSP_PRESETS: readonly LspPreset[] = [
  {
    id: 'typescript',
    label: 'TypeScript / JavaScript',
    extensions: {
      '.ts': 'typescript',
      '.tsx': 'typescriptreact',
      '.mts': 'typescript',
      '.cts': 'typescript',
      '.js': 'javascript',
      '.jsx': 'javascriptreact',
      '.mjs': 'javascript',
      '.cjs': 'javascript',
    },
    candidates: [
      { kind: 'nodeModule', pkg: 'typescript-language-server', args: ['--stdio'] },
      { kind: 'exe', command: 'typescript-language-server', args: ['--stdio'] },
    ],
    installHint: 'npm install -g typescript-language-server typescript',
  },
  {
    id: 'python',
    label: 'Python',
    extensions: { '.py': 'python', '.pyi': 'python' },
    candidates: [
      { kind: 'exe', command: 'pyright-langserver', args: ['--stdio'] },
      { kind: 'nodeModule', pkg: 'pyright', binKey: 'pyright-langserver', args: ['--stdio'] },
      { kind: 'exe', command: 'pylsp' },
    ],
    installHint: 'pip install pyright, npm install -g pyright, or pip install python-lsp-server',
  },
  {
    id: 'cpp',
    label: 'C / C++',
    extensions: {
      '.c': 'c', '.h': 'c', '.cpp': 'cpp', '.cc': 'cpp', '.cxx': 'cpp',
      '.hpp': 'cpp', '.hh': 'cpp', '.hxx': 'cpp',
    },
    candidates: [{ kind: 'exe', command: 'clangd' }],
    installHint: 'put clangd on PATH (LLVM release archive or your package manager)',
  },
  {
    id: 'java',
    label: 'Java',
    extensions: { '.java': 'java' },
    candidates: [
      { kind: 'jdtlsHome', homeVariable: 'JDTLS_HOME' },
      { kind: 'exe', command: 'jdtls' },
    ],
    installHint: 'install Eclipse JDT LS and set JDTLS_HOME to its directory, or put jdtls on PATH',
  },
  {
    id: 'rust',
    label: 'Rust',
    extensions: { '.rs': 'rust' },
    candidates: [{ kind: 'exe', command: 'rust-analyzer' }],
    installHint: 'rustup component add rust-analyzer',
  },
  {
    id: 'go',
    label: 'Go',
    extensions: { '.go': 'go' },
    candidates: [{ kind: 'exe', command: 'gopls' }],
    installHint: 'go install golang.org/x/tools/gopls@latest',
  },
]

/** Look up one preset by id. */
export function findPreset(id: string): LspPreset | undefined {
  return LSP_PRESETS.find(preset => preset.id === id)
}

/**
 * Resolve the first launch a preset can actually run on this machine.
 * @param preset - preset whose candidates are tried in order.
 * @param probe - injected PATH, filesystem, and environment facts.
 * @returns the launch to configure, or undefined when nothing resolves.
 */
export function resolvePresetLaunch(preset: LspPreset, probe: PresetProbe): PresetLaunch | undefined {
  for (const candidate of preset.candidates) {
    const launch = resolveCandidate(candidate, probe)
    if (launch !== undefined) return launch
  }
  return undefined
}

function resolveCandidate(candidate: PresetCandidate, probe: PresetProbe): PresetLaunch | undefined {
  switch (candidate.kind) {
    case 'exe': {
      const resolved = probe.which(candidate.command)
      if (resolved === undefined) return undefined
      return { command: resolved, args: candidate.args ?? [], source: candidate.command }
    }
    case 'nodeModule': {
      for (const root of moduleRoots(probe.pathEntries)) {
        const packageDir = joinPath(root, 'node_modules', candidate.pkg)
        const entry = resolvePackageBin(packageDir, candidate.binKey ?? candidate.pkg, probe)
        if (entry === undefined) continue
        return { command: probe.nodePath, args: [entry, ...(candidate.args ?? [])], source: candidate.pkg }
      }
      return undefined
    }
    case 'jdtlsHome': {
      const home = candidateValue(candidate.homeVariable, probe)
      if (home === undefined) return undefined
      const launcher = findLauncherJar(home, probe)
      const configuration = findConfiguration(home, probe)
      if (launcher === undefined || configuration === undefined) return undefined
      const java = findJava(probe)
      if (java === undefined) return undefined
      return {
        command: java,
        args: ['-jar', launcher, '-configuration', configuration],
        source: `${candidate.homeVariable} launcher`,
      }
    }
  }
}

function candidateValue(name: string, probe: PresetProbe): string | undefined {  const value = probe.env[name]?.trim()
  return value === undefined || value.length === 0 ? undefined : value
}

/** JDT LS ships a version-suffixed Equinox launcher jar under `plugins/`. */
function findLauncherJar(home: string, probe: PresetProbe): string | undefined {
  const plugins = joinPath(home, 'plugins')
  if (!probe.isDirectory(plugins)) return undefined
  const match = probe.listFiles(plugins)
    .filter(name => /^org\.eclipse\.equinox\.launcher(_[\d.]+)?\.jar$/.test(name))
    .sort()
    .at(-1)
  return match === undefined ? undefined : joinPath(plugins, match)
}

/** JDT LS needs the platform configuration area that ships beside `plugins/`. */
function findConfiguration(home: string, probe: PresetProbe): string | undefined {
  const suffix = probe.platform === 'win32' ? 'win' : probe.platform === 'darwin' ? 'mac' : 'linux'
  for (const name of [`config_${suffix}`, 'config_linux']) {
    const directory = joinPath(home, name)
    if (probe.isDirectory(directory)) return directory
  }
  return undefined
}

function findJava(probe: PresetProbe): string | undefined {
  const home = candidateValue('JAVA_HOME', probe)
  if (home !== undefined) {
    const binary = joinPath(home, 'bin', probe.platform === 'win32' ? 'java.exe' : 'java')
    if (probe.isFile(binary)) return binary
  }
  return probe.which('java')
}

/** npm keeps packages under `<prefix>/node_modules` while PATH usually names `<prefix>/bin`. */
function moduleRoots(pathEntries: readonly string[]): string[] {
  const roots: string[] = []
  for (const directory of pathEntries) {
    if (directory.length === 0) continue
    roots.push(directory, joinPath(dirname(directory), 'lib'))
  }
  return [...new Set(roots)]
}

/** Resolve a package's own bin entry instead of assuming a `bin/` layout. */
function resolvePackageBin(packageDir: string, pkg: string, probe: PresetProbe): string | undefined {
  const manifest = probe.readJson(joinPath(packageDir, 'package.json'))
  if (!isRecord(manifest)) return undefined
  const relative = pickBin(manifest['bin'], pkg)
  if (relative === undefined) return undefined
  const entry = joinPath(packageDir, ...relative.split('/'))
  return probe.isFile(entry) ? entry : undefined
}

function pickBin(bin: unknown, pkg: string): string | undefined {
  if (typeof bin === 'string') return bin
  if (!isRecord(bin)) return undefined
  const direct = bin[pkg]
  if (typeof direct === 'string') return direct
  const first = Object.values(bin).find(value => typeof value === 'string')
  return typeof first === 'string' ? first : undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Join host path segments; `node:path` normalizes separators for the platform. */
function joinPath(base: string, ...parts: readonly string[]): string {
  return join(base, ...parts)
}
