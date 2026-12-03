/**
 * dsh-memory-evolve2 — 记忆存储：读写某一条轨的文件。
 *
 * 落点由 paths.trackLocation 决定，写法由文件首部声明行决定（缺省取布局表），
 * 本模块不出现任何绝对路径字面量，也不出现第二个文件名。
 * @module dsh-memory-evolve2/store
 */
import { copyFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  atomicWrite,
  coded,
  dateOf,
  findMatchIndex,
  formatDate,
  formatTime,
  normalizeForMatch,
  parseEntries,
  readText,
  serializeEntries,
  stampEntry,
  stripMeta,
  withLock,
} from './entries.js'
import { ensureEntryId, idOf, withEntryId, withoutEntryId } from './entryid.js'
import { composeFile, readHeader, resolveFormat, stripHeader } from './format.js'
import { FORMAT } from './layout.js'
import { listDailyFiles, todayStamp, trackLocation } from './paths.js'

/** 一条轨的读写门面。 */
export class MemoryStore {
  /** @param {object} config - 已解析配置。 */
  constructor(config) {
    this.config = config
  }

  /**
   * 解析一条轨的落点。
   * @param {object} spec - { target, cwd?, date? }
   * @returns {object} 落点与元数据。
   */
  locate(spec) {
    return trackLocation(this.config, spec)
  }

  /**
   * 读一个轨的完整状态（正文 + 实际写法）。
   * @param {object} spec - 轨与上下文。
   * @returns {object} { loc..., text, body, format, stamp, declared }
   */
  read(spec) {
    const loc = this.locate(spec)
    const text = readText(loc.file)
    const resolved = resolveFormat(text, loc.format, loc.stamp)
    return { ...loc, text, body: resolved.body, format: resolved.format, stamp: resolved.stamp, declared: resolved.declared }
  }

  /** 读一条轨的全部条目。 */
  entriesOf(spec) {
    const state = this.read(spec)
    return parseEntries(state.body, state.format)
  }

  /** 一条轨正文字符数。 */
  charsOf(spec) {
    return this.read(spec).body.trim().length
  }

  /**
   * 追加一条（同内容已存在则不重复写）。
   * @param {object} spec - 轨与上下文。
   * @param {string} content - 条目正文。
   * @returns {object} 结果。
   */
  add(spec, content) {
    return this.addMany(spec, [content])
  }

  /**
   * 追加多条（一次落盘，条目按文件写法重排编号）。
   * @param {object} spec - 轨与上下文。
   * @param {string[]} contents - 条目正文数组。
   * @returns {object} 结果。
   */
  addMany(spec, contents) {
    const loc = this.locate(spec)
    const incoming = (Array.isArray(contents) ? contents : [contents])
      .map((item) => ensureEntryId(stampEntry(item, { stamp: loc.stamp })))
      .filter((item) => item !== '')
    if (incoming.length === 0) throw coded('E_EMPTY_CONTENT', 'dsh-memory-evolve2: 内容不能为空')
    return withLock(dirname(loc.file), () => {
      const text = readText(loc.file)
      const resolved = resolveFormat(text, loc.format, loc.stamp)
      const entries = parseEntries(resolved.body, resolved.format)
      const fresh = []
      for (const item of incoming) {
        const needle = normalizeForMatch(item)
        if (entries.concat(fresh).some((entry) => normalizeForMatch(entry) === needle)) continue
        fresh.push(item)
      }
      if (fresh.length === 0) {
        return {
          ok: true,
          duplicate: true,
          rel: loc.rel,
          path: loc.file,
          count: entries.length,
          message: '已存在完全相同的条目，未重复写入（' + loc.rel + ' 仍为 ' + entries.length + ' 条）',
        }
      }
      const next = entries.concat(fresh)
      atomicWrite(loc.file, composeFile(serializeEntries(next, resolved.format), resolved), { createDirs: this.config.createDirs })
      return {
        ok: true,
        rel: loc.rel,
        path: loc.file,
        count: next.length,
        added: fresh.length,
        entry: fresh[0],
        message: '已写入 ' + loc.rel + '（' + entries.length + ' → ' + next.length + ' 条，' + resolved.format + '）',
      }
    })
  }

  /** 整条替换（唯一命中）。 */
  replace(spec, match, content) {
    const loc = this.locate(spec)
    const stamped = stampEntry(content, { stamp: loc.stamp })
    if (stamped === '') throw coded('E_EMPTY_CONTENT', 'dsh-memory-evolve2: 新内容不能为空')
    return withLock(dirname(loc.file), () => {
      const text = readText(loc.file)
      const resolved = resolveFormat(text, loc.format, loc.stamp)
      const entries = parseEntries(resolved.body, resolved.format)
      const index = findMatchIndex(entries, match)
      const keep = idOf(entries[index])
      const next = [...entries]
      // 换正文不换身份：同一条被改写后仍然要能在同步里认出来。
      next[index] = keep === null ? ensureEntryId(stamped) : withEntryId(withoutEntryId(stamped), keep)
      atomicWrite(loc.file, composeFile(serializeEntries(next, resolved.format), resolved), { createDirs: this.config.createDirs })
      return {
        ok: true,
        rel: loc.rel,
        path: loc.file,
        count: next.length,
        removed: entries[index],
        entry: stamped,
        message: '已替换 ' + loc.rel + ' 中 1 条（共 ' + next.length + ' 条）',
      }
    })
  }

  /** 删除整条（唯一命中）。 */
  remove(spec, match) {
    const loc = this.locate(spec)
    return withLock(dirname(loc.file), () => {
      const text = readText(loc.file)
      const resolved = resolveFormat(text, loc.format, loc.stamp)
      const entries = parseEntries(resolved.body, resolved.format)
      const index = findMatchIndex(entries, match)
      const next = entries.filter((_entry, i) => i !== index)
      atomicWrite(loc.file, composeFile(serializeEntries(next, resolved.format), resolved), { createDirs: this.config.createDirs })
      return {
        ok: true,
        rel: loc.rel,
        path: loc.file,
        count: next.length,
        removed: entries[index],
        message: '已从 ' + loc.rel + ' 删除 1 条（剩 ' + next.length + ' 条）',
      }
    })
  }

  /** 预览唯一命中的整条原文（只读）。 */
  peek(spec, match) {
    const state = this.read(spec)
    const entries = parseEntries(state.body, state.format)
    const index = findMatchIndex(entries, match)
    return { ok: true, rel: state.rel, path: state.file, entry: entries[index], index, total: entries.length, format: state.format }
  }

  /**
   * 查询条目。
   * @param {object} spec - 轨与上下文。
   * @param {{filter?: string, since?: string, until?: string, limit?: number, recent?: boolean}} [options] - 查询条件。
   * @returns {Array<{date: string|null, text: string}>} 命中条目。
   */
  list(spec, options = {}) {
    const state = this.read(spec)
    const { filter, since, until, limit, recent } = options
    let rows = []
    if (spec.target === 'daily' && (since !== undefined || until !== undefined)) {
      const dir = dirname(state.file)
      for (const name of listDailyFiles(dir)) {
        const day = name.slice(0, 10)
        if (since !== undefined && since !== '' && day < since) continue
        if (until !== undefined && until !== '' && day > until) continue
        const text = readText(join(dir, name))
        const resolved = resolveFormat(text, state.format, state.stamp)
        for (const entry of parseEntries(resolved.body, resolved.format)) rows.push({ date: day, text: entry })
      }
    } else {
      const fileDate = spec.target === 'daily' ? (spec.date ?? todayStamp()) : null
      rows = parseEntries(state.body, state.format).map((text) => ({ date: fileDate === null ? dateOf(text) : fileDate, text }))
    }
    if (filter !== undefined && String(filter).trim() !== '') {
      const needle = normalizeForMatch(filter)
      rows = rows.filter((row) => normalizeForMatch(row.text).includes(needle))
    }
    if (recent === true) rows = [...rows].reverse()
    if (Number.isInteger(limit) && limit > 0) rows = rows.slice(0, limit)
    return rows
  }

  /**
   * 原样写回一个文件（GUI 编辑保存用）：先备份，再体检，再原子写。
   * 体检结果只报告不阻止——手编辑是用户的权利，备份是安全网。
   * @param {object} spec - 轨与上下文。
   * @param {string} text - 用户编辑后的完整文件文本。
   * @param {{backupRoot?: string}} [options] - 备份根目录。
   * @returns {object} { ok, rel, path, backup, issues }
   */
  writeRaw(spec, text, options = {}) {
    const loc = this.locate(spec)
    const result = writeRawFile(this.config, loc.file, text, options.backupRoot)
    return { ...result, rel: loc.rel, message: '已保存 ' + loc.rel }
  }
}

/**
 * 按绝对路径原样写盘（GUI 编辑保存用）：先备份，再体检，再原子写。
 * @param {object} config - 配置。
 * @param {string} file - 目标文件。
 * @param {string} text - 新文本。
 * @param {string} [backupRoot] - 备份根目录。
 * @returns {object} { ok, path, backup, issues, message }
 */
export function writeRawFile(config, file, text, backupRoot) {
  const before = readText(file)
  const issues = inspectText(text, before, undefined, undefined)
  const backup = before === '' ? null : backupFile(file, before, backupRoot)
  withLock(dirname(file), () => {
    atomicWrite(file, String(text), { createDirs: config.createDirs })
  })
  return { ok: true, path: file, backup, issues, message: '已保存 ' + file }
}

/**
 * 把一个记忆文件按它自己的写法重新序列化一遍（手编辑之后的「规范化」）。
 *
 * 会做什么：编号重排、条目间距统一、条目 id 补齐、声明行补齐。
 * 不会做什么：改一个字的内容。前后条目（去 id、折空白）对不上就整份放弃并报错。
 * @param {object} config - 配置。
 * @param {string} file - 目标文件。
 * @param {string} [backupRoot] - 备份根目录。
 * @returns {object} { ok, path, backup, added, message }
 */
export function normalizeFile(config, file, backupRoot) {
  const before = readText(file)
  if (before.trim() === '') return { ok: false, path: file, message: '这个文件是空的，没什么可规范化' }
  const resolved = resolveFormat(before, undefined, undefined)
  const entries = parseEntries(resolved.body, resolved.format)
  if (entries.length === 0) return { ok: false, path: file, message: '这个文件里没有可辨认的条目（写法：' + resolved.format + '）' }
  // 列表式文件：条目之外的前言会被重排吃掉，宁可拒绝也不静默删字。
  if (resolved.format !== FORMAT.TIMESTAMP) {
    const first = resolved.body.split('\n').find((line) => line.trim() !== '')
    const marker = resolved.format === FORMAT.ORDERED ? /^\d+\.\s/ : /^[-*]\s/
    if (first !== undefined && !marker.test(first)) {
      return { ok: false, path: file, message: '条目之前还有一段不是条目的文字，重排会吃掉它；先手工把它挪进条目或删掉' }
    }
  }
  let added = 0
  const next = entries.map((entry) => {
    const withId = ensureEntryId(entry)
    if (withId !== entry) added += 1
    return withId
  })
  const after = composeFile(serializeEntries(next, resolved.format), resolved)
  const key = (list) => list.map((entry) => stripMeta(entry).replace(/^\d+\.\s+/, '').replace(/^[-*]\s+/, '').replace(/\s+/g, '')).join('\u0000')
  const reread = resolveFormat(after, resolved.format, resolved.stamp)
  if (key(parseEntries(reread.body, reread.format)) !== key(entries)) {
    return { ok: false, path: file, message: '规范化会让条目对不上（可能有条目之外的前言），已放弃，文件没动' }
  }
  const backup = before === '' ? null : backupFile(file, before, backupRoot)
  withLock(dirname(file), () => {
    atomicWrite(file, after, { createDirs: config.createDirs })
  })
  return { ok: true, path: file, backup, added, entries: next.length, message: '已规范化（' + next.length + ' 条' + (added === 0 ? '' : '，补了 ' + added + ' 个 id') + '）' }
}

/**
 * 体检一个待写入的记忆文件文本。
 * @param {string} text - 新文本。
 * @param {string} before - 旧文本。
 * @param {string} fallbackFormat - 布局表里的默认写法。
 * @param {string} fallbackStamp - 布局表里的默认盖戳样式。
 * @returns {Array<{level: string, message: string}>} 问题清单（空数组＝没问题）。
 */
export function inspectText(text, before, fallbackFormat, fallbackStamp) {
  const issues = []
  const source = String(text === undefined || text === null ? '' : text)
  const body = stripHeader(source)
  const resolved = resolveFormat(source, fallbackFormat, fallbackStamp)
  if (!readHeader(source).found) {
    issues.push({ level: 'warn', message: '首部缺少写法声明行（<!-- dsh-memory-format: ' + resolved.format + ' -->），下次保存会自动按嗅探结果处理' })
  }
  const entries = parseEntries(body, resolved.format)
  const oldEntries = parseEntries(stripHeader(String(before ?? '')), resolved.format)
  if (entries.length === 0 && oldEntries.length > 0) {
    issues.push({ level: 'error', message: '这一保存会把文件变成空文件（原有 ' + oldEntries.length + ' 条）' })
  }
  if (resolved.format === FORMAT.ORDERED) {
    const marks = body.split('\n').filter((line) => /^\d+\.\s/.test(line)).map((line) => Number(/^(\d+)/.exec(line)[1]))
    for (let i = 0; i < marks.length; i += 1) {
      if (marks[i] !== i + 1) {
        issues.push({ level: 'warn', message: '有序列表编号不连续：第 ' + (i + 1) + ' 项写的是 ' + marks[i] })
        break
      }
    }
  }
  if (resolved.format !== FORMAT.TIMESTAMP && body.includes('\n§\n')) {
    issues.push({ level: 'warn', message: '列表式文件里出现了 § 分隔符（会被当成条目边界）' })
  }
  return issues
}

/**
 * 备份一个文件到 <备份根>/<YYYYMMDD-HHMMSS>/ 下。
 * @param {string} file - 源文件。
 * @param {string} text - 原文内容。
 * @param {string} [root] - 备份根目录。
 * @returns {string} 备份文件路径。
 */
export function backupFile(file, text, root) {
  const base = root === undefined || root === null || root === '' ? join(process.cwd(), '.dsh-memory-backups') : String(root)
  const dir = join(base, formatDate() + '-' + formatTime().replace(':', ''))
  mkdirSync(dir, { recursive: true })
  const target = join(dir, String(file).split(/[\\/]/).pop())
  try {
    copyFileSync(file, target)
  } catch {
    atomicWrite(target, String(text), { createDirs: true })
  }
  return target
}

export { withLock }
