/**
 * dsh-memory-evolve2 — 条目格式与安全写盘。
 *
 * 同一个文件只认一种写法（见 format.js），但解析器对存量数据宽容：
 * 旧的 § 分隔块永远能被读出来，有序/无序列表项也能，两种混在一个文件里也不会读错。
 * 写盘一律 临时文件 + rename 原子替换，并在目录级加锁。
 * @module dsh-memory-evolve2/entries
 */
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { idOf as entryIdOf } from './entryid.js'
import { FORMAT } from './layout.js'

/** 时间戳写法的条目分隔符（与原插件 / Hermes MEMORY.md 一致）。 */
export const ENTRY_DELIMITER = '\n§\n'

/** 有序列表项的顶格标记。 */
const ORDERED_RE = /^\d+\.\s/

/** 无序列表项的顶格标记。 */
const UNORDERED_RE = /^[-*]\s/

/** 盖戳后紧接的空格宽度，等于列表标记宽度（续行缩进用同一个数）。 */
const MARK_WIDTH = { [FORMAT.ORDERED]: 3, [FORMAT.UNORDERED]: 2 }

/** 锁文件被认为失效的年龄。 */
const LOCK_STALE_MS = 10000
/** 拿不到锁的最长等待。 */
const LOCK_TIMEOUT_MS = 5000
/** 重试间隔。 */
const LOCK_RETRY_MS = 25
/** 锁文件名（每个目录一个）。 */
const LOCK_NAME = '.dsh-memory-evolve2.lock'

/**
 * 把一个列表式正文切成条目（只按顶格标记切；标记前的散字判为脏数据丢掉）。
 * @param {string} body - 正文。
 * @param {RegExp} marker - 顶格标记正则。
 * @param {number} width - 标记宽度（续行缩进要剥掉的空格数）。
 * @returns {string[]} 条目。
 */
function splitList(body, marker, width) {
  const lines = String(body).split('\n')
  const chunks = []
  let current = null
  for (const line of lines) {
    if (marker.test(line)) {
      if (current !== null) chunks.push(current)
      current = [line]
    } else if (current !== null) {
      current.push(line)
    }
  }
  if (current !== null) chunks.push(current)
  return chunks
    .map((chunk) => {
      const head = chunk[0].replace(marker, '')
      const rest = chunk.slice(1).map((line) => {
        let cut = 0
        while (cut < width && line.charAt(cut) === ' ') cut += 1
        return line.slice(cut)
      })
      return [head].concat(rest).join('\n').trim()
    })
    .filter((entry) => entry.length > 0)
}

/**
 * 拆分文件正文为条目数组。
 * @param {string} body - 正文（已剥掉声明行）。
 * @param {string} [format] - 书写方式，默认 timestamp。
 * @returns {string[]} 条目。
 */
export function parseEntries(body, format = FORMAT.TIMESTAMP) {
  const text = String(body === undefined || body === null ? '' : body)
  if (text.trim() === '') return []
  if (format === FORMAT.ORDERED) {
    // 先按 § 切（存量块），块内再按顶格编号切（新写法）
    return text
      .split(ENTRY_DELIMITER)
      .flatMap((chunk) => splitList(chunk, ORDERED_RE, MARK_WIDTH[FORMAT.ORDERED]))
  }
  if (format === FORMAT.UNORDERED) {
    return text
      .split(ENTRY_DELIMITER)
      .flatMap((chunk) => splitList(chunk, UNORDERED_RE, MARK_WIDTH[FORMAT.UNORDERED]))
  }
  return text
    .split(ENTRY_DELIMITER)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
}

/**
 * 序列化条目为规范正文（不含声明行；空数组 → 空字符串）。
 * @param {string[]} entries - 条目。
 * @param {string} [format] - 书写方式，默认 timestamp。
 * @returns {string} 正文。
 */
export function serializeEntries(entries, format = FORMAT.TIMESTAMP) {
  const rows = Array.isArray(entries) ? entries.map((entry) => String(entry)).filter((entry) => entry.trim().length > 0) : []
  if (rows.length === 0) return ''
  if (format === FORMAT.TIMESTAMP) return rows.join(ENTRY_DELIMITER) + '\n'
  const width = MARK_WIDTH[format] ?? 2
  const pad = ' '.repeat(width)
  const marker = format === FORMAT.ORDERED ? (index) => String(index + 1) + '. ' : () => '- '
  return rows
    .map((row, index) => {
      const lines = row.split('\n')
      const head = marker(index) + lines[0]
      const rest = lines.slice(1).map((line) => (line.trim() === '' ? '' : pad + line))
      return [head].concat(rest).join('\n')
    })
    .join('\n') + '\n'
}

/** YYYY-MM-DD */
export function formatDate(now = new Date()) {
  const mm = String(now.getMonth() + 1).padStart(2, '0')
  const dd = String(now.getDate()).padStart(2, '0')
  return String(now.getFullYear()) + '-' + mm + '-' + dd
}

/** HH:MM */
export function formatTime(now = new Date()) {
  return String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0')
}

/** 任意已存在的时间前缀（日期、日期时间、纯时间）。 */
const ANY_STAMP_RE = /^\[(?:\d{4}-\d{2}-\d{2}(?: \d{2}:\d{2})?|\d{2}:\d{2})\]\s*/

/**
 * 盖时间戳前缀（幂等：先剥掉任何手写/旧的戳，再盖程序戳）。
 * @param {string} content - 条目正文。
 * @param {{stamp?: string, now?: Date}} [options] - 盖戳样式与时间。
 * @returns {string} 盖好戳的条目（空内容返回空字符串）。
 */
export function stampEntry(content, options = {}) {
  const stamp = options.stamp === undefined || options.stamp === null ? 'date' : String(options.stamp)
  const now = options.now ?? new Date()
  let text = String(content === undefined || content === null ? '' : content).trim()
  if (text === '') return ''
  if (stamp === 'off') return text
  text = text.replace(ANY_STAMP_RE, '')
  if (stamp === 'time') return '[' + formatTime(now) + '] ' + text
  if (stamp === 'dateTime') return '[' + formatDate(now) + ' ' + formatTime(now) + '] ' + text
  return '[' + formatDate(now) + '] ' + text
}

/**
 * 剥掉注入/展示时不该出现的程序元数据（条目身份证、摘要标记）。
 * 时间戳保留（它是事实），身份证与 summary 只是元数据。
 * @param {string} entry - 条目原文。
 * @returns {string} 展示文本。
 */
export function stripMeta(entry) {
  let out = String(entry === undefined || entry === null ? '' : entry).trim()
  for (let i = 0; i < 4; i += 1) {
    const next = out
      .replace(/^\[summary:[^\]]*\]\s*/i, '')
      .replace(/^\[id:[^\]]*\]\s*/i, '')
      .replace(/^(\[(?:\d{4}-\d{2}-\d{2}[^\]]*|\d{2}:\d{2})\])[ \t]*\[(?:id|summary):[^\]]*\][ \t]*/i, '$1 ')
    if (next === out) break
    out = next
  }
  return out
}

/** 取条目上的 YYYY-MM-DD（无则 null）。 */
export function dateOf(entry) {
  const match = /^\[(\d{4}-\d{2}-\d{2})/.exec(stripMeta(entry))
  return match === null ? null : match[1]
}

/**
 * 子串匹配的归一化基准：去程序元数据、小写、空白折叠。
 * @param {string} text - 任意文本。
 * @returns {string} 归一化文本。
 */
export function normalizeForMatch(text) {
  return stripMeta(text).toLowerCase().replace(/\s+/g, ' ').trim()
}

/**
 * 在条目数组里找唯一命中的下标。0 条与多条都拒绝。
 * @param {string[]} entries - 条目。
 * @param {string} match - 片段。
 * @returns {number} 下标。
 * @throws {Error} E_MATCH_EMPTY / E_NO_MATCH / E_MATCH_AMBIGUOUS
 */
export function findMatchIndex(entries, match) {
  // 纯 id（ab12cd34 / [mem-ab12cd34] / [id:ab12cd34]）先按身份证认——摘要注入只给 id。
  // 必须在 stripMeta 之前看原文：stripMeta 会把 [id:...] 当成元数据剥掉，剩空串。
  const idNeedle = /^\[?(?:mem-|id:)?([0-9a-f]{8})\]?$/i.exec(String(match === undefined || match === null ? '' : match).trim())
  if (idNeedle !== null) {
    const hit = entries.findIndex((entry) => entryIdOf(entry) === idNeedle[1].toLowerCase())
    if (hit !== -1) return hit
  }
  const needle = normalizeForMatch(match)
  if (needle === '') throw coded('E_MATCH_EMPTY', 'dsh-memory-evolve2: 片段不能为空')
  const hits = []
  entries.forEach((entry, index) => {
    if (normalizeForMatch(entry).includes(needle)) hits.push(index)
  })
  if (hits.length === 0) {
    throw coded('E_NO_MATCH', 'dsh-memory-evolve2: 没有条目包含片段 "' + String(match).trim() + '"')
  }
  if (hits.length > 1) {
    throw coded('E_MATCH_AMBIGUOUS', 'dsh-memory-evolve2: 片段 "' + String(match).trim() + '" 命中 ' + hits.length + ' 条，请给更长的片段')
  }
  return hits[0]
}

/**
 * 读文本；文件不存在按空文件处理，存在但有大小却读到空则报 E_UNREADABLE
 * （宁可停下，也不要用空内容覆盖掉历史）。
 * @param {string} file - 绝对路径。
 * @returns {string} 文本。
 */
export function readText(file) {
  let text
  try {
    text = readFileSync(file, 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return ''
    throw error
  }
  if (text === '') {
    let size = 0
    try {
      size = statSync(file).size
    } catch {
      return ''
    }
    if (size > 0) throw coded('E_UNREADABLE', 'dsh-memory-evolve2: 文件不可读（有 ' + size + ' 字节却读到空）：' + file)
  }
  return text
}

/**
 * 原子写：临时文件 + rename。
 * @param {string} file - 目标绝对路径。
 * @param {string} text - 内容。
 * @param {{createDirs?: boolean}} [options] - 是否建目录。
 * @returns {string} 目标路径。
 */
export function atomicWrite(file, text, options = {}) {
  if (options.createDirs !== false) mkdirSync(dirname(file), { recursive: true })
  const tmp = file + '.tmp.' + process.pid + '.' + Date.now().toString(36)
  writeFileSync(tmp, text, 'utf8')
  renameSync(tmp, file)
  return file
}

/**
 * 在某个目录上加锁执行（同目录的所有写操作互斥）。
 * @param {string} dir - 目录（不存在则创建）。
 * @param {() => any} fn - 临界区。
 * @returns {any} fn 的返回值。
 */
export function withLock(dir, fn) {
  mkdirSync(dir, { recursive: true })
  const lockFile = join(dir, LOCK_NAME)
  const started = Date.now()
  let fd
  for (;;) {
    try {
      fd = openSync(lockFile, 'wx')
      break
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
      let age = 0
      try {
        age = Date.now() - statSync(lockFile).mtimeMs
      } catch {
        age = LOCK_STALE_MS + 1
      }
      if (age > LOCK_STALE_MS) {
        try {
          rmSync(lockFile, { force: true })
        } catch {
          /* 别人先删了，继续抢 */
        }
        continue
      }
      if (Date.now() - started > LOCK_TIMEOUT_MS) {
        throw coded('E_LOCK_TIMEOUT', 'dsh-memory-evolve2: 目录锁等待超时：' + dir)
      }
      sleepSync(LOCK_RETRY_MS)
    }
  }
  try {
    return fn()
  } finally {
    try {
      closeSync(fd)
    } catch {
      /* 已关闭 */
    }
    try {
      rmSync(lockFile, { force: true })
    } catch {
      /* 已被清理 */
    }
  }
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

/** 带机器可读码的错误。 */
export function coded(code, message) {
  const error = new Error(message)
  error.code = code
  return error
}
