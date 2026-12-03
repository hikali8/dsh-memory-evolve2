/**
 * dsh-memory-evolve2 — 书签（P5-1）与画板（P5-2）的落盘层。
 *
 * 两样东西都随工作区走：书签在 MEM/bookmarks/bookmarks.json，画板在 MEM/canvas/boards.json。
 * 书签记的是「哪一轮值得回头看」——会话 id 与工作目录由工具调用自己带上，
 * 摘要由模型在打点时给（宿主不额外读会话内容）。
 * @module dsh-memory-evolve2/bookmark
 */
import { dirname, join } from 'node:path'
import { atomicWrite, coded, readText, withLock } from './entries.js'
import { workspaceRoot } from './paths.js'

/** 保留条数。 */
const MAX_BOOKMARKS = 500

/** 画板个数上限。 */
const MAX_BOARDS = 50

/** 一个 8 字的短 id。 */
function shortId(prefix) {
  return prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 4)
}

/** 书签文件。 */
export function bookmarksFile(config, cwd) {
  const root = workspaceRoot(config, cwd)
  if (root === undefined) throw coded('E_NO_CWD', 'dsh-memory-evolve2: 无法定位书签（需要有效的会话工作目录）')
  return join(root, 'bookmarks', 'bookmarks.json')
}

/** 画板文件。 */
export function boardsFile(config, cwd) {
  const root = workspaceRoot(config, cwd)
  if (root === undefined) throw coded('E_NO_CWD', 'dsh-memory-evolve2: 无法定位画板（需要有效的会话工作目录）')
  return join(root, 'canvas', 'boards.json')
}

/** 读一份 JSON 数组文件（坏文件当空）。 */
function readList(file) {
  const text = readText(file)
  if (text.trim() === '') return []
  try {
    const parsed = JSON.parse(text)
    if (Array.isArray(parsed)) return parsed
    if (parsed !== null && typeof parsed === 'object' && Array.isArray(parsed.items)) return parsed.items
    if (parsed !== null && typeof parsed === 'object' && Array.isArray(parsed.boards)) return parsed.boards
    return []
  } catch {
    return []
  }
}

/** 写一份 JSON 数组文件。 */
function writeList(file, rows, key) {
  withLock(dirname(file), () => {
    const body = key === undefined ? rows : { [key]: rows }
    atomicWrite(file, JSON.stringify(body, null, 2) + '\n', { createDirs: true })
  })
}

/**
 * 列书签（最新在前）。
 * @param {object} config - 配置。
 * @param {string} cwd - 工作目录。
 * @returns {Array<object>} 书签。
 */
export function listBookmarks(config, cwd) {
  return readList(bookmarksFile(config, cwd)).slice().reverse()
}

/**
 * 加一条书签。
 * @param {object} config - 配置。
 * @param {string} cwd - 工作目录。
 * @param {{note?: string, excerpt?: string, sessionId?: string, turn?: string}} input - 参数。
 * @returns {object} 结果。
 */
export function addBookmark(config, cwd, input = {}) {
  const note = String(input.note ?? '').trim()
  const excerpt = String(input.excerpt ?? '').trim().slice(0, 2000)
  if (note === '' && excerpt === '') throw coded('E_EMPTY_NOTE', '书签至少要有 note 或 excerpt')
  const rows = readList(bookmarksFile(config, cwd))
  const record = {
    id: shortId('b'),
    at: new Date().toISOString(),
    sessionId: String(input.sessionId ?? ''),
    turn: String(input.turn ?? ''),
    note: note.slice(0, 200),
    excerpt,
  }
  rows.push(record)
  writeList(bookmarksFile(config, cwd), rows.slice(-MAX_BOOKMARKS))
  return { ok: true, id: record.id, count: rows.length, message: '已加书签 ' + record.id + (note === '' ? '' : '：' + record.note) }
}

/**
 * 删一条书签。
 * @param {object} config - 配置。
 * @param {string} cwd - 工作目录。
 * @param {string} id - 书签 id。
 * @returns {object} 结果。
 */
export function removeBookmark(config, cwd, id) {
  const rows = readList(bookmarksFile(config, cwd))
  const kept = rows.filter((row) => row.id !== id)
  if (kept.length === rows.length) return { ok: false, error: '书签不存在：' + String(id) }
  writeList(bookmarksFile(config, cwd), kept)
  return { ok: true, id, count: kept.length, message: '已删书签 ' + id }
}

/**
 * 列画板（按更新时间倒序）。
 * @param {object} config - 配置。
 * @param {string} cwd - 工作目录。
 * @returns {Array<object>} 画板。
 */
export function listBoards(config, cwd) {
  return readList(boardsFile(config, cwd)).slice().sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')))
}

/** 规整一块板的节点与连线（只留认识的字段）。 */
function normalizeBoard(input, existing) {
  const title = String(input.title ?? existing?.title ?? '').trim()
  if (title === '') throw coded('E_EMPTY_TITLE', '画板要有标题')
  const nodes = (Array.isArray(input.nodes) ? input.nodes : existing?.nodes ?? []).slice(0, 200).map((node, index) => ({
    id: String(node?.id ?? 'n' + (index + 1)),
    text: String(node?.text ?? '').slice(0, 500),
    x: Number.isFinite(node?.x) ? node.x : 40 + (index % 5) * 160,
    y: Number.isFinite(node?.y) ? node.y : 40 + Math.floor(index / 5) * 110,
    kind: String(node?.kind ?? 'note'),
  }))
  const known = new Set(nodes.map((node) => node.id))
  const edges = (Array.isArray(input.edges) ? input.edges : existing?.edges ?? [])
    .filter((edge) => known.has(String(edge?.from)) && known.has(String(edge?.to)))
    .slice(0, 400)
    .map((edge) => ({ from: String(edge.from), to: String(edge.to), label: String(edge?.label ?? '').slice(0, 40) }))
  return { title, nodes, edges }
}

/**
 * 新建或整块替换一块板。
 * @param {object} config - 配置。
 * @param {string} cwd - 工作目录。
 * @param {object} input - { id?, title, nodes?, edges? }
 * @returns {object} 结果。
 */
export function upsertBoard(config, cwd, input = {}) {
  const rows = readList(boardsFile(config, cwd))
  const id = String(input.id ?? '').trim()
  const at = rows.findIndex((row) => row.id === id)
  const existing = at >= 0 ? rows[at] : undefined
  if (id !== '' && existing === undefined) throw coded('E_BOARD_MISSING', '画板不存在：' + id)
  const board = { ...normalizeBoard(input, existing) }
  const record = existing === undefined ? { id: shortId('c'), ...board, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() } : { ...existing, ...board, updatedAt: new Date().toISOString() }
  if (existing === undefined) rows.push(record)
  else rows[at] = record
  if (rows.length > MAX_BOARDS) throw coded('E_BOARD_LIMIT', '画板最多 ' + MAX_BOARDS + ' 块，先删掉不用的')
  writeList(boardsFile(config, cwd), rows)
  return { ok: true, id: record.id, nodes: record.nodes.length, edges: record.edges.length, message: (existing === undefined ? '已新建画板 ' : '已更新画板 ') + record.title }
}

/**
 * 删一块板。
 * @param {object} config - 配置。
 * @param {string} cwd - 工作目录。
 * @param {string} id - 板 id。
 * @returns {object} 结果。
 */
export function removeBoard(config, cwd, id) {
  const rows = readList(boardsFile(config, cwd))
  const kept = rows.filter((row) => row.id !== id)
  if (kept.length === rows.length) return { ok: false, error: '画板不存在：' + String(id) }
  writeList(boardsFile(config, cwd), kept)
  return { ok: true, id, message: '已删画板 ' + id }
}

/**
 * 统一动作分派（工具与 HTTP 共用）。
 * @param {object} config - 配置。
 * @param {string} cwd - 工作目录。
 * @param {string} action - 动作。
 * @param {object} [input] - 参数。
 * @returns {object} 结果。
 */
export function runBookmarkAction(config, cwd, action, input = {}) {
  try {
    if (action === 'list') {
      const rows = listBookmarks(config, cwd)
      const lines = rows.slice(0, 20).map((row) => '- ' + row.id + '｜' + String(row.at).slice(0, 16).replace('T', ' ') + '｜' + (row.note === '' ? row.excerpt.slice(0, 40) : row.note))
      return { ok: true, count: rows.length, items: rows, message: '书签 ' + rows.length + ' 条' + (lines.length === 0 ? '' : '\n' + lines.join('\n')) }
    }
    if (action === 'add') return addBookmark(config, cwd, input)
    if (action === 'remove') return removeBookmark(config, cwd, input.id)
    return { ok: false, error: '未知动作 "' + String(action) + '"（可用 list/add/remove）' }
  } catch (error) {
    return { ok: false, error: (error.code === undefined ? '' : '[' + error.code + '] ') + (error instanceof Error ? error.message : String(error)) }
  }
}

/**
 * 统一动作分派：画板。
 * @param {object} config - 配置。
 * @param {string} cwd - 工作目录。
 * @param {string} action - 动作。
 * @param {object} [input] - 参数。
 * @returns {object} 结果。
 */
export function runCanvasAction(config, cwd, action, input = {}) {
  try {
    if (action === 'list') {
      const rows = listBoards(config, cwd)
      const lines = rows.map((row) => '- ' + row.id + '｜' + row.title + '（' + row.nodes.length + ' 个节点 / ' + row.edges.length + ' 条连线）')
      return { ok: true, count: rows.length, boards: rows.map((row) => ({ id: row.id, title: row.title, nodes: row.nodes.length, edges: row.edges.length, updatedAt: row.updatedAt })), message: '画板 ' + rows.length + ' 块' + (lines.length === 0 ? '' : '\n' + lines.join('\n')) }
    }
    if (action === 'get') {
      const rows = listBoards(config, cwd)
      const row = rows.find((item) => item.id === String(input.id ?? ''))
      if (row === undefined) throw coded('E_BOARD_MISSING', '画板不存在：' + String(input.id))
      return { ok: true, board: row, message: '画板 ' + row.title + '：' + row.nodes.map((node) => node.text).join(' / ') }
    }
    if (action === 'upsert') return upsertBoard(config, cwd, input)
    if (action === 'remove') return removeBoard(config, cwd, String(input.id ?? ''))
    return { ok: false, error: '未知动作 "' + String(action) + '"（可用 list/get/upsert/remove）' }
  } catch (error) {
    return { ok: false, error: (error.code === undefined ? '' : '[' + error.code + '] ') + (error instanceof Error ? error.message : String(error)) }
  }
}

/**
 * 构造 dbookmark 工具定义。
 * @param {object} config - 配置。
 * @returns {object} 工具定义。
 */
export function bookmarkTool(config) {
  return {
    name: 'dbookmark',
    description:
      '给对话打书签：把「这一轮值得回头看」的备注（和你希望留存的摘录）记进 MEM/bookmarks/，在设置页「书签」里按时间列出。' +
      'list 列、add 加（note 或 excerpt 至少给一个）、remove 删。书签不进系统提示。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: { type: 'string', enum: ['list', 'add', 'remove'], description: 'list 列表；add 加；remove 删。' },
        note: { type: 'string', description: 'add 的备注（一句话说明这轮为什么值得回看）。' },
        excerpt: { type: 'string', description: 'add 的摘录（想留存的原话，最多 2000 字）。' },
        id: { type: 'string', description: 'remove 用的书签 id（list 会给出）。' },
        cwd: { type: 'string', description: '显式指定工作目录（缺省取会话工作目录）。' },
      },
      required: ['action'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: true,
        properties: {
          ok: { type: 'boolean' },
          message: { type: 'string' },
          error: { type: 'string' },
          id: { type: 'string' },
          count: { type: 'number' },
        },
      },
    },
    execute: async (args, exec) => {
      const cwd = typeof args?.cwd === 'string' && args.cwd.trim() !== '' ? args.cwd : exec?.agent?.session?.header?.cwd
      return runBookmarkAction(config, cwd, args?.action, { ...args, sessionId: exec?.agent?.session?.id ?? '' })
    },
  }
}

/**
 * 构造 dcanvas 工具定义（只存节点与连线，不做自动布局）。
 * @param {object} config - 配置。
 * @returns {object} 工具定义。
 */
export function canvasTool(config) {
  return {
    name: 'dcanvas',
    description:
      '记忆画板：把想法/关系画成节点与连线，落 MEM/canvas/boards.json，设置页「画板」里按坐标渲染成图。' +
      'list 列、get 看一块、upsert 新建或整块替换（给 title + nodes[{id,text,x,y,kind}] + edges[{from,to,label}]）、remove 删。不做自动布局。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: { type: 'string', enum: ['list', 'get', 'upsert', 'remove'], description: 'list 列表；get 看一块；upsert 写；remove 删。' },
        id: { type: 'string', description: '画板 id（upsert 时不传=新建）。' },
        title: { type: 'string', description: '画板标题。' },
        nodes: {
          type: 'array',
          description: '节点（最多 200 个）：{ id, text, x, y, kind }。',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              id: { type: 'string' },
              text: { type: 'string' },
              x: { type: 'number' },
              y: { type: 'number' },
              kind: { type: 'string' },
            },
            required: ['id', 'text'],
          },
        },
        edges: {
          type: 'array',
          description: '连线（最多 400 条）：{ from, to, label }，两端必须是已有节点 id。',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              from: { type: 'string' },
              to: { type: 'string' },
              label: { type: 'string' },
            },
            required: ['from', 'to'],
          },
        },
        cwd: { type: 'string', description: '显式指定工作目录（缺省取会话工作目录）。' },
      },
      required: ['action'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: true,
        properties: {
          ok: { type: 'boolean' },
          message: { type: 'string' },
          error: { type: 'string' },
          id: { type: 'string' },
          count: { type: 'number' },
          nodes: { type: 'number' },
          edges: { type: 'number' },
        },
      },
    },
    execute: async (args, exec) => {
      const cwd = typeof args?.cwd === 'string' && args.cwd.trim() !== '' ? args.cwd : exec?.agent?.session?.header?.cwd
      return runCanvasAction(config, cwd, args?.action, args ?? {})
    },
  }
}
