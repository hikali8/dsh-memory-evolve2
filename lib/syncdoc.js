/**
 * dsh-memory-evolve2 — 记忆同步的文档与合并（按条目 id 合并的纯函数在这里）。
 *
 * 分工：本文件只做「导出成一份 JSON」与「把一份 JSON 按 id 并进来」，
 * 不碰 git、不碰后台定时器——git 那层在 sync.js。
 *
 * 合并规则（可单测）：
 *   1) 同一个 id ＝ 同一条的不同版本 → 只留一份；两份正文不同时按条目日期取新，旧的进冲突清单。
 *   2) 没有 id 的条目（老数据）按「去 id 归一化正文」判重，正文相同视为同一条。
 *   3) 本地顺序不动，新条目一律追加在后面——顺序是用户写的，合并无权重排。
 * @module dsh-memory-evolve2/syncdoc
 */
import { readdirSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import {
  atomicWrite,
  dateOf,
  normalizeForMatch,
  parseEntries,
  readText,
  serializeEntries,
} from './entries.js'
import { ensureEntryId, idOf, withEntryId, withoutEntryId } from './entryid.js'
import { composeFile, resolveFormat } from './format.js'
import { globalRoot, workspaceRoot } from './paths.js'

/** 文档版本（字段变化时加一）。 */
export const SYNC_VERSION = 1

/** 不参与同步的文件（隐藏文件与导出目录）。 */
const SKIP_DIRS = new Set(['.sync', 'node_modules'])

/**
 * 递归列出某个根下的 .md 文件（跳过隐藏目录）。
 * @param {string} dir - 根目录。
 * @param {string} [prefix] - 相对前缀。
 * @returns {Array<{rel: string, file: string}>} 文件清单。
 */
function walkMarkdown(dir, prefix = '') {
  const out = []
  let rows
  try {
    rows = readdirSync(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const row of rows) {
    const rel = prefix === '' ? row.name : prefix + '/' + row.name
    const full = join(dir, row.name)
    if (row.isDirectory()) {
      if (SKIP_DIRS.has(row.name)) continue
      out.push(...walkMarkdown(full, rel))
    } else if (row.isFile() && /\.md$/i.test(row.name)) {
      out.push({ rel, file: full })
    }
  }
  return out
}

/**
 * 列出参与同步的记忆文件。
 * @param {object} config - 已解析配置。
 * @param {string} cwd - 工作区。
 * @returns {Array<{area: string, rel: string, file: string, format: string, stamp: string}>} 文件清单。
 */
export function memoryFileList(config, cwd) {
  const out = []
  const spaces = [
    { area: 'workspace', root: workspaceRoot(config, cwd) },
    { area: 'global', root: globalRoot(config) },
  ]
  for (const space of spaces) {
    if (space.root === undefined) continue
    let ok = false
    try {
      ok = statSync(space.root).isDirectory()
    } catch {
      ok = false
    }
    if (!ok) continue
    for (const row of walkMarkdown(space.root)) {
      const text = readText(row.file)
      const resolved = resolveFormat(text, undefined, undefined)
      out.push({ area: space.area, root: space.root, rel: row.rel.split(sep).join('/'), file: row.file, format: resolved.format, stamp: resolved.stamp })
    }
  }
  return out
}

/**
 * 导出一份同步文档。
 * @param {object} config - 已解析配置。
 * @param {string} cwd - 工作区。
 * @param {{host?: string, now?: Date}} [options] - 机器名与时间。
 * @returns {object} 文档。
 */
export function buildSyncDoc(config, cwd, options = {}) {
  const now = options.now ?? new Date()
  const files = []
  let total = 0
  for (const row of memoryFileList(config, cwd)) {
    const resolved = resolveFormat(readText(row.file), row.format, row.stamp)
    const entries = parseEntries(resolved.body, resolved.format).map((entry) => ensureEntryId(entry))
    if (entries.length === 0) continue
    total += entries.length
    files.push({
      area: row.area,
      rel: row.rel,
      format: resolved.format,
      stamp: resolved.stamp,
      entries: entries.map((entry) => ({ id: idOf(entry), date: dateOf(entry), text: withoutEntryId(entry) })),
    })
  }
  return {
    version: SYNC_VERSION,
    exportedAt: now.toISOString(),
    host: String(options.host ?? ''),
    workspace: cwd,
    files,
    count: total,
    message: '导出 ' + files.length + ' 个文件、' + total + ' 条记忆',
  }
}

/**
 * 合并两份条目表（纯函数）。
 * @param {string[]} local - 本地条目（原文，可能带 id）。
 * @param {Array<{id?: string|null, date?: string|null, text: string}>} incoming - 外来条目。
 * @returns {{entries: string[], added: number, updated: number, conflicts: Array<object>}} 合并结果。
 */
export function mergeEntryLists(local, incoming) {
  const entries = (Array.isArray(local) ? local : []).map((entry) => String(entry))
  const index = new Map()
  entries.forEach((entry, i) => {
    const id = idOf(entry)
    if (id !== null) index.set('id:' + id, i)
  })
  const byText = new Map()
  entries.forEach((entry, i) => byText.set(normalizeForMatch(entry), i))
  let added = 0
  let updated = 0
  const conflicts = []
  for (const raw of Array.isArray(incoming) ? incoming : []) {
    const text = String(raw?.text ?? '').trim()
    if (text === '') continue
    const id = raw?.id === undefined || raw?.id === null || raw?.id === '' ? null : String(raw.id).toLowerCase()
    const hop = id === null ? byText.get(normalizeForMatch(text)) : index.get('id:' + id)
    if (hop === undefined) {
      const minted = id === null ? ensureEntryId(text) : withEntryId(text, id)
      entries.push(minted)
      if (id !== null) index.set('id:' + id, entries.length - 1)
      byText.set(normalizeForMatch(minted), entries.length - 1)
      added += 1
      continue
    }
    const current = entries[hop]
    if (normalizeForMatch(current) === normalizeForMatch(text)) continue
    const localDate = dateOf(current)
    const otherDate = raw?.date === undefined || raw?.date === null || raw?.date === '' ? dateOf(text) : String(raw.date)
    const newer = otherDate !== null && (localDate === null || String(otherDate) > String(localDate))
    conflicts.push({ id: id ?? idOf(current), local: current, incoming: text, kept: newer ? 'incoming' : 'local' })
    if (newer) {
      entries[hop] = idOf(current) === null ? ensureEntryId(text) : withEntryId(withoutEntryId(text), idOf(current))
      updated += 1
    }
  }
  return { entries, added, updated, conflicts }
}

/**
 * 把一份同步文档并进本地文件（先备份，再原子写；只在真有变化时才写）。
 * @param {object} config - 已解析配置。
 * @param {string} cwd - 工作区。
 * @param {object} doc - buildSyncDoc 产出的文档。
 * @param {{backupRoot?: string, dryRun?: boolean}} [options] - 备份根与预演。
 * @returns {{ok: boolean, files: Array<object>, added: number, updated: number, conflicts: Array<object>, message: string}}
 */
export function applySyncDoc(config, cwd, doc, options = {}) {
  const plan = planSyncDoc(config, cwd, doc)
  if (options.dryRun !== true) {
    for (const row of plan.files) {
      if (row.changed !== true) continue
      if (typeof options.backupRoot === 'string' && options.backupRoot !== '' && row.before !== '') {
        const dir = join(options.backupRoot, row.area)
        atomicWrite(join(dir, row.rel.replace(/[\\/]/g, '-')), row.before, { createDirs: true })
      }
      atomicWrite(row.file, row.after, { createDirs: config.createDirs })
    }
  }
  return {
    ok: true,
    dryRun: options.dryRun === true,
    files: plan.files.map((row) => ({ area: row.area, rel: row.rel, added: row.added, updated: row.updated, changed: row.changed, conflicts: row.conflicts.length })),
    added: plan.added,
    updated: plan.updated,
    conflicts: plan.conflicts,
    message:
      (options.dryRun === true ? '预演：' : '') + '并进 ' + plan.files.filter((row) => row.changed).length + ' 个文件，新增 ' + plan.added + ' 条、改写 ' + plan.updated + ' 条' +
      (plan.conflicts.length === 0 ? '，没有冲突' : '，' + plan.conflicts.length + ' 条冲突（旧的留本地，清单见下）'),
  }
}

/**
 * 只算不改：把文档与本地逐文件对一遍，给出将要写什么。
 * @param {object} config - 已解析配置。
 * @param {string} cwd - 工作区。
 * @param {object} doc - 同步文档。
 * @returns {{files: Array<object>, added: number, updated: number, conflicts: Array<object>}} 计划。
 */
export function planSyncDoc(config, cwd, doc) {
  const incomingFiles = Array.isArray(doc?.files) ? doc.files : []
  const known = new Map()
  for (const row of memoryFileList(config, cwd)) known.set(row.area + '/' + row.rel, row)
  const files = []
  let added = 0
  let updated = 0
  const conflicts = []
  for (const row of incomingFiles) {
    const key = (row?.area === 'global' ? 'global' : 'workspace') + '/' + String(row?.rel ?? '')
    const local = known.get(key)
    const area = key.startsWith('global/') ? 'global' : 'workspace'
    const rel = key.slice(area.length + 1)
    const root = area === 'global' ? globalRoot(config) : workspaceRoot(config, cwd)
    if (root === undefined) continue
    const file = local?.file ?? join(root, rel.split('/').join(sep))
    const before = readText(file)
    const resolved = resolveFormat(before, local?.format ?? row?.format, local?.stamp ?? row?.stamp)
    const entries = parseEntries(resolved.body, resolved.format)
    const merged = mergeEntryLists(entries, row?.entries ?? [])
    const after = composeFile(serializeEntries(merged.entries, resolved.format), resolved)
    const changed = merged.added > 0 || merged.updated > 0
    added += merged.added
    updated += merged.updated
    for (const conflict of merged.conflicts) conflicts.push({ file: key, ...conflict })
    files.push({ area, rel, file, before, after, resolvedFormat: resolved.format, added: merged.added, updated: merged.updated, changed, conflicts: merged.conflicts })
  }
  return { files, added, updated, conflicts }
}
