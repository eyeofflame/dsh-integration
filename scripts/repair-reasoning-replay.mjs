#!/usr/bin/env node
/**
 * Repair Sessions written by dsh-efm-integration versions that persisted
 * `dsh-efm-integration/reasoning-replay` events.
 *
 * DSH's persistence read path accepts only event types in its static
 * KNOWN_SESSION_EVENT_TYPES set. An out-of-repo event must carry
 * `ignorable: true`; otherwise a restart refuses to load the Session. This
 * script adds that marker in place. It never renumbers events.
 *
 * Usage:
 *   node scripts/repair-reasoning-replay.mjs <session-file-or-directory> [--dry-run]
 *
 * Stop DSH before running without --dry-run. A timestamped .bak-* file is
 * created next to every modified Session log.
 */

import {
  chmodSync,
  copyFileSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import zlib from 'node:zlib'

const { zstdCompressSync, zstdDecompressSync } = zlib
if (typeof zstdCompressSync !== 'function' || typeof zstdDecompressSync !== 'function') {
  console.error('this script requires a Node.js build with built-in zstd support')
  process.exit(1)
}

const EVENT_TYPE = 'dsh-efm-integration/reasoning-replay'
const SESSION_LOG = /^session\.v4\.jsonl(?:\.zstd)?$/

const args = process.argv.slice(2)
const dryRun = args.includes('--dry-run')
const target = args.find(argument => !argument.startsWith('--'))

if (target === undefined) {
  console.error('usage: node scripts/repair-reasoning-replay.mjs <session-file-or-directory> [--dry-run]')
  process.exit(1)
}

let files
try {
  files = collectSessionLogs(resolve(target))
} catch (error) {
  console.error(`cannot inspect ${target}: ${messageOf(error)}`)
  process.exit(1)
}
if (files.length === 0) {
  console.error(`no session.v4.jsonl or session.v4.jsonl.zstd files found under ${target}`)
  process.exit(1)
}

console.log(dryRun ? 'dry run: no files will be modified' : 'stop DSH before modifying Session logs')
let repairedFiles = 0
let repairedEvents = 0

for (const file of files) {
  try {
    const result = repair(file, dryRun)
    if (result.events === 0) continue
    repairedFiles += 1
    repairedEvents += result.events
    const suffix = dryRun
      ? 'would repair'
      : `repaired (backup: ${result.backup})`
    console.log(`${suffix} ${result.events} event(s) in ${file}`)
  } catch (error) {
    console.error(`${file}: ${messageOf(error)}`)
    process.exitCode = 1
  }
}

console.log(
  dryRun
    ? `dry run complete: ${repairedEvents} event(s) in ${repairedFiles} file(s) need repair`
    : `done: ${repairedEvents} event(s) in ${repairedFiles} file(s) repaired`,
)

function collectSessionLogs(path) {
  const stats = statSync(path)
  if (stats.isFile()) return [path]
  if (!stats.isDirectory()) return []
  const found = []
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    const child = join(path, entry.name)
    if (entry.isDirectory()) found.push(...collectSessionLogs(child))
    else if (entry.isFile() && SESSION_LOG.test(entry.name)) found.push(child)
  }
  return found
}

function repair(file, readOnly) {
  const compressed = file.endsWith('.zstd')
  const original = readFileSync(file)
  const text = (compressed ? zstdDecompressSync(original) : original).toString('utf8')
  const lines = text.split('\n')
  const headerIndex = lines.findIndex(line => line.trim() !== '')
  if (headerIndex < 0) throw new Error('empty Session log')

  let events = 0
  const repaired = lines.map((line, index) => {
    if (line.trim() === '') return line
    let value
    try {
      value = JSON.parse(line)
    } catch {
      throw new Error(`line ${index + 1} is not valid JSON`)
    }
    if (index === headerIndex) {
      if (value?.type !== 'session' || value?.version !== 4) {
        throw new Error('not a version 4 Session log')
      }
      return line
    }
    if (value?.type !== EVENT_TYPE || value?.ignorable === true) return line
    events += 1
    return JSON.stringify({ ...value, ignorable: true })
  })

  if (events === 0 || readOnly) return { events, backup: undefined }

  const output = repaired.join('\n')
  const backup = `${file}.bak-${Date.now()}`
  copyFileSync(file, backup)

  const temp = `${file}.repair-${process.pid}-${Date.now()}.tmp`
  const data = compressed ? zstdCompressSync(Buffer.from(output, 'utf8')) : Buffer.from(output, 'utf8')
  writeFileSync(temp, data)
  try {
    chmodSync(temp, statSync(file).mode)
    renameSync(temp, file)
  } finally {
    rmSync(temp, { force: true })
  }
  return { events, backup }
}

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}
