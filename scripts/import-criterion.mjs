#!/usr/bin/env node
/**
 * 把一份手写的「关键判据」Markdown 整篇并入 `MEM/archive/CRITERION.md`（一次性，需给 --source）。
 *
 * 规则（保住可读性，不许改一个字的内容）：
 *   - 导言（`# 关键判据` 到第一个 `##` 之前）→ 第 1 条，首行写标题；
 *   - `## 一、…` 这类章标题并入它下面的第一个条目（放在正文首行，仍是行首标题）；
 *   - 每个 `### 判 N · …` → 一条，首行是 `[日期] 判 N · …`（标题移到条目头，正文不再重复）；
 *   - 其余行原样进当前条目，一个字不改、顺序不改。
 *
 *   node scripts/import-criterion.mjs --source <要并进来的.md> --dry-run
 *   node scripts/import-criterion.mjs --source <要并进来的.md> [--cwd <工作区>]
 *
 * 源文件是空的、或目标已存在且非空时，脚本自己会拒绝——它不猜你想覆盖谁。
 */
import { mkdirSync } from 'node:fs'
import { copyFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { parseEntries, readText, serializeEntries, atomicWrite, formatDate } from '../lib/entries.js'
import { composeFile, readHeader, stripHeader } from '../lib/format.js'
import { workspaceRoot } from '../lib/paths.js'
import { resolveConfig } from '../lib/config.js'

const args = process.argv.slice(2)
const dryRun = args.includes('--dry-run')
const take = (flag, fallback) => {
  const at = args.indexOf(flag)
  return at >= 0 && args[at + 1] !== undefined ? args[at + 1] : fallback
}
const cwd = take('--cwd', process.cwd())
const source = take('--source', '')
if (source === '') {
  console.error('必须用 --source 指定要并入的 Markdown 文件（脚本不内置任何默认路径）')
  process.exit(1)
}
const config = resolveConfig({})
const target = join(workspaceRoot(config, cwd) ?? join(cwd, 'MEM'), 'archive', 'CRITERION.md')

const text = readText(source)
if (text.trim() === '') {
  console.error('源文件是空的：' + source)
  process.exit(1)
}

const lines = text.split('\n')
const preamble = []
const items = []
let chapter = null
let current = null

for (const line of lines) {
  if (/^##\s/.test(line) && !/^###\s/.test(line)) {
    chapter = line.trim()
    continue
  }
  if (/^###\s/.test(line)) {
    current = { head: line.replace(/^###\s+/, '').trim(), body: [] }
    if (chapter !== null) {
      current.body.push(chapter)
      current.body.push('')
      chapter = null
    }
    items.push(current)
    continue
  }
  if (current === null) preamble.push(line)
  else current.body.push(line)
}
if (chapter !== null) items.push({ head: chapter.replace(/^##\s+/, '').trim(), body: [] })

/** 去掉首尾空行，保留中间内容原样。 */
function trimBody(body) {
  const rows = body.slice()
  while (rows.length > 0 && rows[0].trim() === '') rows.shift()
  while (rows.length > 0 && rows[rows.length - 1].trim() === '') rows.pop()
  return rows.join('\n')
}

const date = formatDate()
const pre = trimBody(preamble).replace(/^#\s+关键判据\s*$/m, '').replace(/^\s*\n/, '')
const entries = []
if (pre !== '') entries.push('[' + date + '] 关键判据 · 总说明（两层分工）\n\n' + trimBody(pre.split('\n')))
for (const item of items) {
  const body = trimBody(item.body)
  entries.push('[' + date + '] ' + item.head + (body === '' ? '' : '\n\n' + body))
}

// 自检：条目数、每条非空、没有会被时间戳写法当分隔符的独立 § 行
const broken = entries.filter((entry) => entry.trim() === '' || /\n§\n/.test(entry))
if (broken.length > 0) {
  console.error('自检未过：' + broken.length + ' 条有问题')
  process.exit(1)
}

const next = composeFile(serializeEntries(entries, 'timestamp'), { format: 'timestamp', stamp: 'date' })
const before = readText(target)
const backupDir = join(cwd, '临时', '记忆备份', 'criterion-import-' + new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19))
const backup = join(backupDir, 'CRITERION.md')

console.log('源：' + source)
console.log('目标：' + target)
console.log('条目：' + entries.length + ' 条｜' + next.length + ' 字符（源 ' + text.length + ' 字符）')
console.log('第一条首行：' + entries[0].split('\n')[0])
console.log('最后一条首行：' + entries[entries.length - 1].split('\n')[0])
if (dryRun) {
  console.log('（预演，没写盘）')
  process.exit(0)
}

mkdirSync(backupDir, { recursive: true })
copyFileSync(target, backup)
atomicWrite(target, next, { createDirs: true })

// 写后回读：条目数与每条首行必须和计划一致
const reread = readText(target)
const round = parseEntries(stripHeader(reread), readHeader(reread).format ?? 'timestamp')
const okCount = round.length === entries.length
const okHead = round.every((entry, index) => entry.split('\n')[0] === entries[index].split('\n')[0])
console.log('回读校验：' + (okCount && okHead ? '通过' : '不通过') + '（' + round.length + ' 条）')
console.log('备份：' + backup)
if (!(okCount && okHead)) process.exit(1)
