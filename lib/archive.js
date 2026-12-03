/**
 * dsh-memory-evolve2 — 归档：主轨 <-> archive/ 的双向搬运。
 *
 * 顺序是安全属性，不是风格：
 *   移入 = 预览(peek) -> 写归档(append) -> 删主轨(remove)
 *   移回 = 命中归档 -> 写回主轨(add)   -> 删归档(removeEntry)
 * 任何一步失败都不丢数据：宁可归档里多一条，也不让主轨先消失。
 * @module dsh-memory-evolve2/archive
 */
import { dirname } from 'node:path'
import {
  atomicWrite,
  coded,
  findMatchIndex,
  normalizeForMatch,
  parseEntries,
  readText,
  serializeEntries,
  withLock,
} from './entries.js'
import { ensureEntryId } from './entryid.js'
import { composeFile, resolveFormat } from './format.js'
import { archiveLocation } from './paths.js'

/** 归档文件的读写门面。 */
export class ArchiveStore {
  /** @param {object} config - 已解析配置。 */
  constructor(config) {
    this.config = config
  }

  /** 解析一条轨的归档文件落点。 */
  locate(spec) {
    return archiveLocation(this.config, spec)
  }

  /** 读归档文件状态。 */
  read(spec) {
    const loc = this.locate(spec)
    const text = readText(loc.file)
    const resolved = resolveFormat(text, loc.format, loc.stamp)
    return { ...loc, text, body: resolved.body, format: resolved.format, stamp: resolved.stamp }
  }

  /** 读归档条目。 */
  entriesOf(spec) {
    const state = this.read(spec)
    return parseEntries(state.body, state.format)
  }

  /** 追加一条到归档（原子写 + 目录锁，保留原文不做重盖戳）。 */
  append(spec, content) {
    const loc = this.locate(spec)
    const text = String(content === undefined || content === null ? '' : content).trim()
    if (text === '') throw coded('E_EMPTY_CONTENT', 'dsh-memory-evolve2: 归档内容不能为空')
    return withLock(dirname(loc.file), () => {
      const fileText = readText(loc.file)
      const resolved = resolveFormat(fileText, loc.format, loc.stamp)
      const entries = parseEntries(resolved.body, resolved.format)
      const next = entries.concat([ensureEntryId(text)])
      atomicWrite(loc.file, composeFile(serializeEntries(next, resolved.format), resolved), { createDirs: this.config.createDirs })
      return { ok: true, rel: loc.rel, path: loc.file, total: next.length, format: resolved.format }
    })
  }

  /**
   * 按整条原文删除归档里的一条。
   * @param {object} spec - 轨与上下文。
   * @param {string} exact - 要删除的整条原文。
   */
  removeEntry(spec, exact) {
    const loc = this.locate(spec)
    const needle = normalizeForMatch(exact)
    return withLock(dirname(loc.file), () => {
      const fileText = readText(loc.file)
      const resolved = resolveFormat(fileText, loc.format, loc.stamp)
      const entries = parseEntries(resolved.body, resolved.format)
      const index = entries.findIndex((entry) => normalizeForMatch(entry) === needle)
      if (index === -1) return { ok: false, rel: loc.rel, path: loc.file, total: entries.length }
      const next = entries.filter((_entry, i) => i !== index)
      atomicWrite(loc.file, composeFile(serializeEntries(next, resolved.format), resolved), { createDirs: this.config.createDirs })
      return { ok: true, rel: loc.rel, path: loc.file, total: next.length }
    })
  }
}

/**
 * 移入归档：三步，顺序不可换。
 * @param {object} store - 主轨存储。
 * @param {ArchiveStore} archive - 归档存储。
 * @param {object} spec - 轨与上下文。
 * @param {string} match - 唯一命中片段。
 * @returns {object} 结果。
 */
export function archiveEntry(store, archive, spec, match) {
  const preview = store.peek(spec, match)
  const appended = archive.append(spec, preview.entry)
  let removed
  try {
    removed = store.remove(spec, match)
  } catch (error) {
    return {
      ok: false,
      partial: true,
      code: error.code ?? 'E_ARCHIVE_PARTIAL',
      message:
        '归档已写入 ' + appended.rel + '（' + appended.total + ' 条），但从主轨删除失败：' +
        (error.message ?? String(error)) + '。主轨条目仍在，归档里多出一条，可手工清理。',
      total: appended.total,
    }
  }
  return {
    ok: true,
    rel: preview.rel,
    archiveRel: appended.rel,
    total: appended.total,
    entry: preview.entry,
    message: '已归档：' + preview.rel + ' 的 1 条 -> ' + appended.rel + '（现 ' + appended.total + ' 条），主轨剩 ' + removed.count + ' 条',
  }
}

/**
 * 移回主轨：把归档里唯一命中那条写回原轨，再从归档删除。
 * @param {object} store - 主轨存储。
 * @param {ArchiveStore} archive - 归档存储。
 * @param {object} spec - 轨与上下文。
 * @param {string} match - 唯一命中片段。
 * @returns {object} 结果。
 */
export function restoreEntry(store, archive, spec, match) {
  const state = archive.read(spec)
  const entries = parseEntries(state.body, state.format)
  const index = findMatchIndex(entries, match)
  const raw = entries[index]
  const content = stripArchiveMarks(raw)
  if (content === '') throw coded('E_EMPTY_CONTENT', 'dsh-memory-evolve2: 归档条目剥离元数据后为空')
  const added = store.add(spec, content)
  const cleaned = archive.removeEntry(spec, raw)
  const warning = cleaned.ok ? '' : '（归档文件清理失败：' + state.rel + '，请手工删除该条）'
  return {
    ok: true,
    rel: state.rel,
    targetRel: added.rel,
    count: added.count,
    entry: added.entry,
    message: '已移回：' + state.rel + ' 的 1 条 -> ' + added.rel + '（现 ' + added.count + ' 条）' + warning,
  }
}

/**
 * 剥掉归档行上的程序标记与行尾说明（日期由主轨重盖）。
 * @param {string} entry - 归档条目原文。
 * @returns {string} 写回主轨的正文。
 */
export function stripArchiveMarks(entry) {
  return String(entry === undefined || entry === null ? '' : entry)
    .replace(/^\[\d{4}-\d{2}-\d{2}[^\]]*\]\s*/, '')
    .replace(/\n（归档理由：[^\n]*）\s*$/, '')
    .replace(/\n（原轨：[^\n]*）\s*$/, '')
    .trim()
}
