#!/usr/bin/env node
/**
 * 布局迁移（2026-12-04）：把磁盘上的记忆文件改成 layout.js 认的样子。
 *
 * 只做三件事：改名、补首部声明行、补建缺失的空文件。
 * 不动任何条目内容。可重复执行（已迁移过的会跳过）。
 *
 * 用法：node scripts/migrate-layout.mjs [--cwd <工作区>] [--dry-run]
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { headerLine, readHeader } from '../lib/format.js'
import { TRACKS } from '../lib/layout.js'

const args = process.argv.slice(2)
const dryRun = args.includes('--dry-run')
const cwdIndex = args.indexOf('--cwd')
const cwd = cwdIndex >= 0 ? resolve(args[cwdIndex + 1]) : process.cwd()

const mem = join(cwd, 'MEM')
const archive = join(mem, 'archive')
const stamp = new Date().toISOString().replace(/[:.]/g, '-')
const backupRoot = join(cwd, '临时', '记忆布局迁移-' + stamp.slice(0, 10))

const actions = []
const problems = []

function backup(file) {
  if (!existsSync(file)) return
  const target = join(backupRoot, file.replace(cwd, '').replace(/^[\\/]/, '').replace(/[\\/]/g, '__'))
  if (dryRun) return
  mkdirSync(backupRoot, { recursive: true })
  copyFileSync(file, target)
}

function move(from, to) {
  if (!existsSync(from)) return
  if (existsSync(to)) {
    problems.push('目标已存在，未覆盖：' + to)
    return
  }
  backup(from)
  actions.push('改名 ' + from.replace(cwd, '.') + ' -> ' + to.replace(cwd, '.'))
  if (!dryRun) renameSync(from, to)
}

function ensureHeader(file, format, stampStyle) {
  if (!existsSync(file)) return
  const text = readFileSync(file, 'utf8')
  if (readHeader(text).found) return
  backup(file)
  const line = headerLine({ format, stamp: stampStyle })
  actions.push('补声明行 ' + file.replace(cwd, '.') + '：' + line)
  if (!dryRun) writeFileSync(file, line + '\n\n' + text, 'utf8')
}

function create(file, format, stampStyle) {
  if (existsSync(file)) return
  actions.push('新建 ' + file.replace(cwd, '.') + '（' + format + '）')
  if (!dryRun) {
    mkdirSync(join(file, '..'), { recursive: true })
    writeFileSync(file, headerLine({ format, stamp: stampStyle }) + '\n', 'utf8')
  }
}

if (!existsSync(mem)) {
  console.error('找不到 ' + mem + '，先确认 --cwd')
  process.exit(1)
}

// 1) 改名
move(join(mem, 'KEY.md'), join(mem, 'KEY_NOTE.md'))
move(join(archive, 'KEY-archive.md'), join(archive, 'KEY_NOTE-archive.md'))
move(join(mem, 'USER.md'), join(archive, 'USER_PROFILE.md'))
move(join(archive, 'USER-archive.md'), join(archive, 'USER_PROFILE-archive.md'))

// 2) 补声明行（已有文件一律按它原来的形态声明）
for (const dir of [mem, archive]) {
  if (!existsSync(dir)) continue
  for (const name of readdirSync(dir)) {
    if (!name.toLowerCase().endsWith('.md')) continue
    const file = join(dir, name)
    try {
      if (!statSync(file).isFile()) continue
    } catch {
      continue
    }
    ensureHeader(file, 'timestamp', 'date')
  }
}
if (existsSync(join(mem, 'daily'))) {
  for (const name of readdirSync(join(mem, 'daily'))) {
    if (!name.toLowerCase().endsWith('.md')) continue
    ensureHeader(join(mem, 'daily', name), 'timestamp', 'time')
  }
}

// PRIORITIES 是有序列表、不盖戳，单独处理
ensureHeader(join(mem, 'PRIORITIES.md'), 'ordered', 'off')

// 3) 补建缺失的空文件
for (const [name, def] of Object.entries(TRACKS)) {
  if (name === 'daily' || name === 'project') continue
  const dir = def.dir === 'global' ? undefined : join(mem, def.sub)
  if (dir === undefined) continue
  create(join(dir, def.file), def.format, def.stamp)
}

console.log(dryRun ? '=== 预演（未改动磁盘）===' : '=== 已执行 ===')
for (const line of actions) console.log('  ' + line)
for (const line of problems) console.log('  ! ' + line)
console.log('共 ' + actions.length + ' 项，备份在 ' + backupRoot)
