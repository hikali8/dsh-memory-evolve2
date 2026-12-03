/**
 * dsh-memory-evolve2 — 记忆文件的书写方式（format）。
 *
 * 每个记忆文件首部有一行机器可读的声明：
 *   <!-- dsh-memory-format: timestamp -->
 *   <!-- dsh-memory-format: ordered; stamp: off -->
 * 这一行只给程序看，注入时被剥掉，不进入上下文。
 * 没有声明行时按内容嗅探，嗅探不出来按 timestamp 处理（原插件的存量格式）。
 * @module dsh-memory-evolve2/format
 */
import { FORMAT, FORMATS } from './layout.js'

/** 声明行的起始标记。 */
export const HEADER_MARK = '<!-- dsh-memory-format:'

/** 声明行整行匹配（允许行尾注释）。 */
const HEADER_LINE_RE = /^<!--\s*dsh-memory-format:\s*([^>]*)-->[ \t]*$/

/** 盖戳样式取值。 */
const STAMPS = ['date', 'dateTime', 'time', 'off']

/**
 * 解析声明行。
 * @param {string} text - 文件原文。
 * @returns {{format: string|null, stamp: string|null, found: boolean}} 解析结果。
 */
export function readHeader(text) {
  const lines = String(text === undefined || text === null ? '' : text).split('\n')
  // 声明行只可能在文件最前面的几行（允许前面有空行）
  for (let i = 0; i < Math.min(lines.length, 4); i += 1) {
    const match = HEADER_LINE_RE.exec(lines[i].trim())
    if (match === null) {
      if (lines[i].trim() === '') continue
      return { format: null, stamp: null, found: false }
    }
    // 前缀 <!-- dsh-memory-format: 已经吃掉了 format 这个键，
    // 所以第一段就是写法值，后面的段才是 key: value。
    const parts = match[1].split(';')
    const head = String(parts[0] ?? '').trim()
    if (!FORMATS.includes(head)) return { format: null, stamp: null, found: false }
    let stamp = null
    for (const part of parts.slice(1)) {
      const pair = part.split(':')
      const key = String(pair[0] ?? '').trim().toLowerCase()
      const value = String(pair.slice(1).join(':') ?? '').trim()
      if (key !== 'stamp') continue
      if (STAMPS.includes(value)) stamp = value
      else if (value === 'none') stamp = 'off'
      else if (value === 'on') stamp = 'date'
    }
    return { format: head, stamp, found: true }
  }
  return { format: null, stamp: null, found: false }
}

/**
 * 剥掉首部声明行（其余内容原样返回）。
 * @param {string} text - 文件原文。
 * @returns {string} 正文。
 */
export function stripHeader(text) {
  const source = String(text === undefined || text === null ? '' : text)
  const lines = source.split('\n')
  for (let i = 0; i < Math.min(lines.length, 4); i += 1) {
    if (lines[i].trim() === '') continue
    if (HEADER_LINE_RE.test(lines[i].trim())) {
      return lines.slice(i + 1).join('\n').replace(/^\n+/, '')
    }
    break
  }
  return source
}

/**
 * 从正文嗅探写法。
 * @param {string} body - 已剥掉声明行的正文。
 * @returns {string} timestamp / ordered / unordered。
 */
export function sniffFormat(body) {
  const text = String(body === undefined || body === null ? '' : body)
  if (text.trim() === '') return FORMAT.TIMESTAMP
  if (text.includes('\n§\n')) return FORMAT.TIMESTAMP
  const lines = text.split('\n').filter((line) => line.trim() !== '')
  if (lines.length === 0) return FORMAT.TIMESTAMP
  if (/^\d+\.\s/.test(lines[0])) return FORMAT.ORDERED
  if (/^[-*]\s/.test(lines[0])) return FORMAT.UNORDERED
  return FORMAT.TIMESTAMP
}

/**
 * 定出一个文件实际使用的写法：声明行 > 调用方给的默认值 > 嗅探。
 * @param {string} text - 文件原文。
 * @param {string} [fallback] - 布局表里的默认写法。
 * @returns {{format: string, stamp: string, body: string, declared: boolean}}
 */
export function resolveFormat(text, fallback, fallbackStamp) {
  const header = readHeader(text)
  const body = stripHeader(text)
  const format = header.format ?? (FORMATS.includes(fallback) ? fallback : sniffFormat(body))
  const stamp = header.stamp ?? (typeof fallbackStamp === 'string' && fallbackStamp !== '' ? fallbackStamp : 'date')
  return { format, stamp, body, declared: header.found }
}

/**
 * 生成声明行。
 * @param {{format: string, stamp?: string}} input - 写法与盖戳样式。
 * @returns {string} 声明行（不含换行）。
 */
export function headerLine(input) {
  const format = FORMATS.includes(input.format) ? input.format : FORMAT.TIMESTAMP
  const stamp = input.stamp === undefined || input.stamp === null ? '' : String(input.stamp)
  const tail = stamp === '' || stamp === 'date' ? '' : '; stamp: ' + stamp
  return HEADER_MARK + ' ' + format + tail + ' -->'
}

/**
 * 把声明行放到正文前面（幂等：正文里已有的旧声明行先删掉）。
 * @param {string} body - 正文。
 * @param {{format: string, stamp?: string}} spec - 写法与盖戳样式。
 * @returns {string} 完整文件文本。
 */
export function composeFile(body, spec) {
  const clean = stripHeader(String(body === undefined || body === null ? '' : body)).replace(/^\n+/, '')
  const head = headerLine(spec)
  return clean === '' ? head + '\n' : head + '\n\n' + clean.replace(/\n*$/, '\n')
}
