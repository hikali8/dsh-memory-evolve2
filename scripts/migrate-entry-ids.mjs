#!/usr/bin/env node
/**
 * 给存量记忆条目补 `[id:xxxxxxxx]`（真同步的前置改造，一次性）。
 *
 *   node scripts/migrate-entry-ids.mjs --dry-run     # 只看会改什么
 *   node scripts/migrate-entry-ids.mjs               # 真写（先整目录备份）
 *
 * 覆盖范围：<cwd>/MEM 与 <DSH_HOME>/memory/global_mem 下所有 .md。
 * 已有的 id 一律保留；只给没有的补。写完按文件的写法重新序列化（编号会重排，属于规范化）。
 */
import { copyFileSync, mkdirSync, readdirSync, statSync } from 'node:fs'
import { basename, dirname, join, relative, sep } from 'node:path'
import { dshHome, resolveConfig } from '../lib/config.js'
import { parseEntries, readText, serializeEntries, atomicWrite } from '../lib/entries.js'
import { ensureEntryId } from '../lib/entryid.js'
import { composeFile, resolveFormat, stripHeader } from '../lib/format.js'
import { stripMeta } from '../lib/entries.js'

/** 列表式文件：首行不是列表项说明有条目之外的前言，重排会吃掉它，直接跳过。 */
function hasPreamble(text, format) {
  if (format !== 'ordered' && format !== 'unordered') return false
  const first = stripHeader(text).split('\n').find((line) => line.trim() !== '')
  if (first === undefined) return false
  return format === 'ordered' ? !/^\d+\.\s/.test(first) : !/^[-*]\s/.test(first)
}

/** 归一化条目（去 id、去列表标记、折空白）——用来验证写前写后条目没丢没变。 */
function normEntries(list) {
  return list
    .map((entry) => stripMeta(entry).replace(/^\d+\.\s+/, '').replace(/^[-*]\s+/, '').replace(/\s+/g, ''))
    .join('\u0000')
}

const args = process.argv.slice(2)
const dryRun = args.includes('--dry-run')
const cwdArg = args.indexOf('--cwd')
const cwd = cwdArg === -1 ? process.cwd() : args[cwdArg + 1]
const config = resolveConfig({})

/** 递归列出 .md 文件。 */
function walk(dir) {
  const out = []
  let rows
  try {
    rows = readdirSync(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const row of rows) {
    const full = join(dir, row.name)
    if (row.isDirectory()) {
      out.push(...walk(full))
    } else if (row.isFile() && /\.md$/i.test(row.name)) {
      out.push(full)
    }
  }
  return out
}

const roots = [join(cwd, 'MEM'), join(dshHome(), 'memory', 'global_mem')].filter((root) => {
  try {
    return statSync(root).isDirectory()
  } catch {
    return false
  }
})

if (roots.length === 0) {
  console.log('没有记忆目录可迁移（' + cwd + '）')
  process.exit(0)
}

const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
const backupRoot = join(cwd, '临时', '记忆备份', 'entryids-' + stamp)
let files = 0
let changedFiles = 0
let addedIds = 0

for (const root of roots) {
  for (const file of walk(root)) {
    files += 1
    const text = readText(file)
    const resolved = resolveFormat(text, undefined, undefined)
    const entries = parseEntries(resolved.body, resolved.format)
    if (entries.length === 0) continue
    let added = 0
    const next = entries.map((entry) => {
      const withId = ensureEntryId(entry)
      if (withId !== entry) added += 1
      return withId
    })
    if (added === 0) continue
    if (hasPreamble(text, resolved.format)) {
      console.log('跳过 ' + file + '：条目之外还有前言，重排会吃掉它（需要人工处理）')
      continue
    }
    changedFiles += 1
    addedIds += added
    const rel = relative(root, file).split(sep).join('/')
    console.log((dryRun ? '[dry] ' : '') + rel + '：补 ' + added + ' 个 id / 共 ' + entries.length + ' 条')
    if (dryRun) continue
    const target = join(backupRoot, basename(root) + '-' + root.replace(/[:\\/]/g, '_').slice(-40), rel)
    mkdirSync(dirname(target), { recursive: true })
    copyFileSync(file, target)
    atomicWrite(file, composeFile(serializeEntries(next, resolved.format), resolved), { createDirs: true })
    // 写完立刻回读验证：条目少一条、改一个字都算失败，用备份还原。
    const after = resolveFormat(readText(file), resolved.format, resolved.stamp)
    if (normEntries(parseEntries(after.body, after.format)) !== normEntries(entries)) {
      copyFileSync(target, file)
      console.log('已还原 ' + rel + '：写后条目与原文件对不上')
    }
  }
}

console.log(
  '\n' + (dryRun ? '预演结束（没写盘）' : '迁移完成') +
    '：扫了 ' + files + ' 个 .md，改了 ' + changedFiles + ' 个文件，补了 ' + addedIds + ' 个 id' +
    (dryRun || changedFiles === 0 ? '' : '\n备份：' + backupRoot),
)
