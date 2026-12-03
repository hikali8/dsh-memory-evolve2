/**
 * dsh-memory-evolve2 — 待确认队列（注入记忆确认区）。
 *
 * 规则（用户 2026-12-04 定）：只要往「注入全文」的记忆文件里加内容，就先入队，
 * 用户在面板里点确认才落盘；同一个文件的多次添加并进同一个盒子（不重复开盒）。
 * 确认/丢弃都是整体动作：一次点掉，所有盒子清空。
 * @module dsh-memory-evolve2/pending
 */
import { dirname, join } from 'node:path'
import { atomicWrite, coded, parseEntries, readText, serializeEntries, stampEntry, withLock } from './entries.js'
import { ensureEntryId } from './entryid.js'
import { composeFile, resolveFormat } from './format.js'
import { globalRoot, workspaceRoot } from './paths.js'

/** 队列文件名（隐藏文件，不会被当成记忆文件）。 */
export const PENDING_FILE = '.pending.json'

/** 盒子内容的条目分隔符——用户在面板里就看着这个符号分条。 */
export const PENDING_SEPARATOR = '\n§\n'

/** 队列文件落点。 */
function pendingFile(config, kind, cwd) {
  const root = kind === 'global' ? globalRoot(config) : workspaceRoot(config, cwd)
  if (root === undefined) throw coded('E_NO_CWD', 'dsh-memory-evolve2: 无法定位待确认队列（需要有效的会话工作目录）')
  return join(root, PENDING_FILE)
}

/** 读一个队列文件。 */
function readQueue(file) {
  const text = readText(file)
  if (text.trim() === '') return { groups: [] }
  try {
    const parsed = JSON.parse(text)
    return { groups: Array.isArray(parsed.groups) ? parsed.groups : [] }
  } catch {
    return { groups: [] }
  }
}

/** 写一个队列文件（原子）。 */
function writeQueueLocked(file, data) {
  const text = JSON.stringify({ groups: data.groups }, null, 2) + '\n'
  withLock(dirname(file), () => {
    atomicWrite(file, text, { createDirs: true })
  })
}

/** 调用方已持有目录锁时直接写（避免自锁）。 */
function writeQueueUnlocked(file, data) {
  atomicWrite(file, JSON.stringify({ groups: data.groups }, null, 2) + '\n', { createDirs: true })
}

/**
 * 入队。同一文件（大小写不敏感）已有盒子时追加到那个盒子。
 * @param {object} config - 配置。
 * @param {string} cwd - 会话工作目录。
 * @param {object} target - { file, rel, title, format, stamp, scope }
 * @param {string[]} contents - 条目正文。
 * @returns {{queued: boolean, groupId: string, pending: number}}
 */
export function enqueue(config, cwd, target, contents) {
  const items = (Array.isArray(contents) ? contents : [contents])
    .map((item) => stampEntry(item, { stamp: target.stamp }))
    .filter((item) => item !== '')
  if (items.length === 0) throw coded('E_EMPTY_CONTENT', 'dsh-memory-evolve2: 内容不能为空')
  const kind = target.scope === 'global' ? 'global' : 'workspace'
  const file = pendingFile(config, kind, cwd)
  return withLock(dirname(file), () => {
    const data = readQueue(file)
    const key = String(target.file).toLowerCase()
    let group = data.groups.find((row) => String(row.file).toLowerCase() === key)
    if (group === undefined) {
      group = {
        id: 'g' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
        file: target.file,
        rel: target.rel,
        title: target.title,
        format: target.format,
        stamp: target.stamp,
        scope: kind,
        createdAt: new Date().toISOString(),
        items: [],
      }
      data.groups.push(group)
    }
    group.items = group.items.concat(items)
    writeQueueUnlocked(file, data)
    return { queued: true, groupId: group.id, pending: data.groups.length, added: items.length }
  })
}

/**
 * 列出两个队列的全部盒子。
 * @param {object} config - 配置。
 * @param {string} cwd - 会话工作目录。
 * @returns {{groups: Array<object>, count: number, items: number}}
 */
export function listPending(config, cwd) {
  const rows = []
  for (const kind of ['workspace', 'global']) {
    let file
    try {
      file = pendingFile(config, kind, cwd)
    } catch {
      continue
    }
    for (const group of readQueue(file).groups) rows.push({ ...group, scope: kind })
  }
  return { groups: rows, count: rows.length, items: rows.reduce((sum, row) => sum + row.items.length, 0) }
}

/**
 * 确认：把每个盒子的内容写进对应文件（按该文件的写法），然后清空两个队列。
 * @param {object} config - 配置。
 * @param {string} cwd - 会话工作目录。
 * @param {Array<{file: string, text: string}>} [edits] - 面板里编辑过的盒子内容（file -> 整段文本）。
 * @param {{backupRoot?: string}} [options] - 备份根。
 * @returns {object} 结果。
 */
export function confirmPending(config, cwd, edits, options = {}) {
  const edited = new Map()
  for (const row of Array.isArray(edits) ? edits : []) {
    if (row === null || row === undefined) continue
    edited.set(String(row.file).toLowerCase(), String(row.text ?? ''))
  }
  const all = listPending(config, cwd)
  const done = []
  for (const group of all.groups) {
    const override = edited.get(String(group.file).toLowerCase())
    const text = override === undefined ? group.items.join(PENDING_SEPARATOR) : override
    const items = splitBox(text, group.format)
    if (items.length === 0) continue
    const written = appendToFile(group.file, group.format, group.stamp, items)
    done.push({ file: group.file, rel: group.rel, added: items.length, count: written.count })
  }
  clearQueues(config, cwd)
  return {
    ok: true,
    written: done,
    message: done.length === 0 ? '队列里没有可写入的内容，已清空' : '已确认写入 ' + done.length + ' 个文件：' + done.map((row) => row.rel + ' +' + row.added).join('；'),
  }
}

/** 丢弃：清空两个队列，不写任何文件。 */
export function discardPending(config, cwd) {
  const all = listPending(config, cwd)
  clearQueues(config, cwd)
  return { ok: true, discarded: all.items, message: '已丢弃 ' + all.items + ' 条待确认内容（未写入任何文件）' }
}

/**
 * 拆一个盒子里的内容：默认按一行 § 分隔；整段没有 § 但写成了该文件的列表式时，
 * 按那个写法切（用户手写成 1. 2. 也认）。
 * @param {string} text - 盒子文本。
 * @param {string} format - 目标文件的写法。
 * @returns {string[]} 条目。
 */
function splitBox(text, format) {
  const raw = String(text === undefined || text === null ? '' : text)
  const bySeparator = raw.split(PENDING_SEPARATOR).map((item) => item.trim()).filter((item) => item !== '')
  if (bySeparator.length > 1) return bySeparator
  if (format === 'ordered' || format === 'unordered') {
    const byList = parseEntries(raw, format)
    if (byList.length > 1) return byList
  }
  return bySeparator
}

/** 清空两个队列文件。 */
function clearQueues(config, cwd) {
  for (const kind of ['workspace', 'global']) {
    try {
      writeQueueLocked(pendingFile(config, kind, cwd), { groups: [] })
    } catch {
      /* 队列目录不存在＝本来就没有待确认内容 */
    }
  }
}

/**
 * 把若干条目追加到一个已知文件的已知写法里（确认落盘用）。
 * @param {string} file - 目标文件。
 * @param {string} format - 写法。
 * @param {string} stamp - 盖戳样式（条目已盖过戳，这里只用于回读）。
 * @param {string[]} items - 条目。
 * @returns {{count: number}}
 */
export function appendToFile(file, format, stamp, items) {
  return withLock(dirname(file), () => {
    const text = readText(file)
    const resolved = resolveFormat(text, format, stamp)
    const entries = parseEntries(resolved.body, resolved.format)
    const stamped = items.map((item) => ensureEntryId(stampEntry(item, { stamp: resolved.stamp }))).filter((item) => item !== '')
    const next = entries.concat(stamped)
    atomicWrite(file, composeFile(serializeEntries(next, resolved.format), resolved), { createDirs: true })
    return { count: next.length }
  })
}
