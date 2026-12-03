/**
 * dsh-memory-evolve2 — 条目身份证（`[id:xxxxxxxx]`）。
 *
 * 记忆条目在文件里是纯文本，同一条被改过一次之后就没有任何东西能认出它还是同一条。
 * 真同步（按条目合并）与「取回全文」都需要这层身份，所以每条落盘时盖一个 8 位十六进制 id。
 *
 * 位置：紧跟在时间戳后面（`[2026-12-04] [id:ab12cd34] 正文`）；没有时间戳则放在开头。
 * 注入与匹配都看不见它：entries.stripMeta / normalizeForMatch 会先剥掉。
 * @module dsh-memory-evolve2/entryid
 */
import { createHash, randomUUID } from 'node:crypto'

/** 条目 id 记号。 */
export const ENTRY_ID_RE = /\[id:\s*([0-9a-z]{6,16})\]/i

/** 条目已有的时间前缀（日期、日期时间、纯时间）。 */
const STAMP_RE = /^\[(?:\d{4}-\d{2}-\d{2}(?: \d{2}:\d{2})?|\d{2}:\d{2})\]\s*/

/** id 长度（十六进制字符数）。 */
const ID_LEN = 8

/**
 * 新 id：正文 + 随机数 → sha1 前 8 位。同一秒内写两条相同正文也不会撞。
 * @param {string} [text] - 条目正文（只作种子）。
 * @returns {string} 8 位小写十六进制。
 */
export function newEntryId(text = '') {
  return createHash('sha1').update(String(text) + '\u0000' + randomUUID()).digest('hex').slice(0, ID_LEN)
}

/**
 * 取条目上的 id。
 * @param {string} entry - 条目原文。
 * @returns {string|null} id（小写）或 null。
 */
export function idOf(entry) {
  const match = ENTRY_ID_RE.exec(String(entry === undefined || entry === null ? '' : entry))
  return match === null ? null : match[1].toLowerCase()
}

/** 条目是否已有 id。 */
export function hasEntryId(entry) {
  return idOf(entry) !== null
}

/**
 * 剥掉 id 记号（其余原样）。
 * @param {string} entry - 条目原文。
 * @returns {string} 无 id 的条目。
 */
export function withoutEntryId(entry) {
  const text = String(entry === undefined || entry === null ? '' : entry)
  const match = ENTRY_ID_RE.exec(text)
  if (match === null) return text.trim()
  const before = text.slice(0, match.index).trimEnd()
  const after = text.slice(match.index + match[0].length).replace(/^[ \t]+/, '')
  return (before === '' ? after : before + ' ' + after).trim()
}

/**
 * 盖 id（已有则原样返回）。
 * @param {string} entry - 条目原文。
 * @param {string} id - id。
 * @returns {string} 盖好 id 的条目。
 */
export function withEntryId(entry, id) {
  const text = String(entry === undefined || entry === null ? '' : entry).trim()
  if (text === '' || id === undefined || id === null || String(id).trim() === '') return text
  if (hasEntryId(text)) return text
  const token = '[id:' + String(id).toLowerCase() + ']'
  const stamp = STAMP_RE.exec(text)
  if (stamp === null) return token + ' ' + text
  const head = text.slice(0, stamp[0].length).trimEnd()
  return head + ' ' + token + ' ' + text.slice(stamp[0].length).replace(/^ /, '')
}

/**
 * 保证有 id：有就保留，没有就现造一个。
 * @param {string} entry - 条目原文。
 * @returns {string} 带 id 的条目。
 */
export function ensureEntryId(entry) {
  const text = String(entry === undefined || entry === null ? '' : entry).trim()
  if (text === '') return ''
  if (hasEntryId(text)) return text
  return withEntryId(text, newEntryId(text))
}

/**
 * 把一条的 id 换成另一个（替换正文时保住身份）。
 * @param {string} entry - 已带 id 的条目。
 * @param {string} id - 要换上的 id。
 * @returns {string} 换好 id 的条目。
 */
export function replaceEntryId(entry, id) {
  const text = String(entry === undefined || entry === null ? '' : entry)
  const token = '[id:' + String(id).toLowerCase() + ']'
  if (!ENTRY_ID_RE.test(text)) return withEntryId(text, id)
  return text.replace(ENTRY_ID_RE, token)
}
