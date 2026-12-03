/**
 * dsh-memory-evolve2 — 待办（dtodo）。
 *
 * 四轨，位置与原插件同构、坐标换成 evolve2 的两层根：
 *   life    → <全局根>/TODO-life.md              全局
 *   work    → <全局根>/TODO-work.md              全局
 *   project → <工作区>/MEM/archive/TODO.md        本项目
 *   daily   → <工作区>/MEM/archive/daily/<日期>.todo.md  本项目、按天
 *
 * 条目写法照时间戳：首行 `[时间] [id: x] [status: pending] [due: y] [cat: z]`，
 * 正文从第二行起，条目之间用单独一行 § 分隔。首行声明行不进渲染。
 * 四条轨都不在记忆注入轨里——待办是「要用时去查」的东西，不进系统提示。
 * @module dsh-memory-evolve2/todo
 */
import { dirname, join } from 'node:path'
import { atomicWrite, coded, formatDate, formatTime, readText, withLock } from './entries.js'
import { globalRoot, workspaceRoot } from './paths.js'

/** 待办轨定义。file 为空表示按天一个文件。 */
export const TODO_TRACKS = {
  life: { dir: 'global', sub: '', file: 'TODO-life.md', title: '生活待办（全局）' },
  work: { dir: 'global', sub: '', file: 'TODO-work.md', title: '工作待办（全局）' },
  project: { dir: 'workspace', sub: 'archive', file: 'TODO.md', title: '本项目待办' },
  daily: { dir: 'workspace', sub: 'archive/daily', file: '', title: '当天待办' },
}

/** 条目状态。 */
export const TODO_STATUSES = ['pending', 'done']

/** 四象限：q1 重要且紧急 / q2 重要不紧急 / q3 紧急不重要 / q4 都不。 */
export const QUADRANTS = ['q1', 'q2', 'q3', 'q4']

/** 象限的中文名（面板与工具消息共用）。 */
export const QUADRANT_LABEL = { q1: '重要且紧急', q2: '重要不紧急', q3: '紧急不重要', q4: '都不紧急' }

/** 文件首部声明行（解析时剥掉，不参与条目）。 */
const HEADER = '<!-- dsh-memory-format: timestamp; stamp: dateTime -->'

/** 条目分隔符（单独一行 §）。 */
const DELIM = '\n§\n'

/** 轨名归一化。 */
export function todoTrack(name) {
  const raw = String(name === undefined || name === null ? '' : name).trim().toLowerCase()
  if (raw === '') return 'project'
  if (TODO_TRACKS[raw] !== undefined) return raw
  if (raw === 'todo' || raw === 'local' || raw === 'todos') return 'project'
  return undefined
}

/** 日期参数归一化：给了就用，没给就是今天。 */
export function todoDate(date) {
  const text = typeof date === 'string' ? date.trim() : ''
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : formatDate()
}

/**
 * 一条轨的落点。
 * @param {object} config - 配置。
 * @param {string} track - 轨名。
 * @param {string} [cwd] - 工作目录。
 * @param {string} [date] - daily 轨的日期。
 * @returns {string} 绝对路径。
 */
export function todoFile(config, track, cwd, date) {
  const def = TODO_TRACKS[track]
  if (def === undefined) throw coded('E_TODO_TRACK', 'dsh-memory-evolve2: 无效的待办轨 "' + String(track) + '"')
  const root = def.dir === 'global' ? globalRoot(config) : workspaceRoot(config, cwd)
  if (root === undefined) throw coded('E_NO_CWD', 'dsh-memory-evolve2: 待办需要有效的会话工作目录')
  if (def.file === '') return join(root, def.sub, todoDate(date) + '.todo.md')
  return def.sub === '' ? join(root, def.file) : join(root, def.sub, def.file)
}

/** 剥首部声明行。 */
function stripHeader(text) {
  return String(text === undefined || text === null ? '' : text).replace(/^\uFEFF/, '').replace(/^<!--[\s\S]*?-->\s*/, '')
}

/** 解析首行标签。 */
const tagRe = () => /\[(id|status|quadrant|due|cat)\s*:\s*([^\]]*)\]/g

const QUAD_TAG_RE = /\[(q[1-4])\]/i

/** 只认 q1..q4，别的一律当没分类。 */
function normalizeQuadrant(value) {
  const text = String(value === undefined || value === null ? '' : value).trim().toLowerCase()
  return QUADRANTS.includes(text) ? text : ''
}

/**
 * 从 add/update 的参数里定象限：直接给 quadrant 优先，否则用 important/urgent 两个布尔。
 * @param {object} [input] - 工具/HTTP 参数。
 * @returns {string} q1..q4 或空串。
 */
export function resolveQuadrant(input = {}) {
  const direct = normalizeQuadrant(input.quadrant)
  if (direct !== '') return direct
  if (input.important === undefined && input.urgent === undefined) return ''
  const important = input.important === true
  const urgent = input.urgent === true
  if (important && urgent) return 'q1'
  if (important) return 'q2'
  if (urgent) return 'q3'
  return 'q4'
}

function parseHead(head) {
  const item = { at: '', id: '', status: 'pending', quadrant: '', due: '', cat: '' }
  let rest = head.trim()
  const stamp = /^\[([^\]]+)\]\s*/.exec(rest)
  if (stamp !== null) {
    item.at = stamp[1].trim()
    rest = rest.slice(stamp[0].length)
  }
  const tags = tagRe()
  let found
  while ((found = tags.exec(rest)) !== null) {
    const value = found[2].trim()
    if (found[1] === 'id') item.id = value
    else if (found[1] === 'status') item.status = value === 'done' ? 'done' : 'pending'
    else if (found[1] === 'quadrant') item.quadrant = normalizeQuadrant(value)
    else if (found[1] === 'due') item.due = value
    else item.cat = value
  }
  if (item.quadrant === '') {
    const quad = QUAD_TAG_RE.exec(rest)
    if (quad !== null) item.quadrant = normalizeQuadrant(quad[1])
  }
  return { item, headRest: rest.replace(tagRe(), '').replace(/\[q[1-4]\]/gi, '').trim() }
}

/**
 * 解析一份待办文件。
 * @param {string} text - 文件原文。
 * @returns {object[]} 条目数组。
 */
export function parseTodoText(text) {
  const body = stripHeader(text)
  const chunks = []
  let current = []
  for (const line of body.split(/\r?\n/)) {
    if (line.trim() === '§') {
      chunks.push(current)
      current = []
      continue
    }
    current.push(line)
  }
  chunks.push(current)
  const items = []
  for (const lines of chunks) {
    const chunk = lines.join('\n').trim()
    if (chunk === '') continue
    const parts = chunk.split(/\r?\n/)
    const parsed = parseHead(parts[0])
    const content = [parsed.headRest].concat(parts.slice(1)).join('\n').trim()
    if (content === '') continue
    items.push({ ...parsed.item, content })
  }
  return items
}

/** 一条待办序列化成文本。 */
export function serializeTodoItem(item) {
  const parts = ['[' + item.at + ']', '[id: ' + item.id + ']', '[status: ' + (item.status === 'done' ? 'done' : 'pending') + ']']
  if (item.quadrant !== undefined && item.quadrant !== '') parts.push('[' + item.quadrant + ']')
  if (item.due !== '') parts.push('[due: ' + item.due + ']')
  if (item.cat !== '') parts.push('[cat: ' + item.cat + ']')
  return parts.join(' ') + '\n' + String(item.content).trim()
}

/** 整份文件序列化。 */
export function composeTodoFile(items) {
  if (items.length === 0) return HEADER + '\n'
  return HEADER + '\n\n' + items.map((item) => serializeTodoItem(item)).join(DELIM) + '\n'
}

/** 生成一个文件内唯一的短 id。 */
function makeId(items, seed) {
  const taken = new Set(items.map((item) => item.id))
  let n = 0
  for (;;) {
    let hash = 7
    const text = String(seed) + '#' + n
    for (let index = 0; index < text.length; index += 1) hash = (hash * 31 + text.charCodeAt(index)) >>> 0
    const id = hash.toString(36).slice(-4).padStart(4, '0')
    if (!taken.has(id)) return id
    n += 1
  }
}

/** 读一条轨的全部条目。 */
export function readTodos(config, track, cwd, date) {
  const file = todoFile(config, track, cwd, date)
  return { track, file, items: parseTodoText(readText(file)) }
}

/** 在锁内改一份待办文件。 */
function mutate(config, track, cwd, date, fn) {
  const file = todoFile(config, track, cwd, date)
  return withLock(dirname(file), () => {
    const items = parseTodoText(readText(file))
    const result = fn(items, file)
    atomicWrite(file, composeTodoFile(result.items))
    return { file, track, ...result }
  })
}

/** 到期日比较：有 due 的在前，然后按 due 升序，其余按时间升序。 */
const QUAD_RANK = { q1: 1, q2: 2, q3: 3, q4: 4, '': 5 }

function compareItems(a, b) {
  if (a.status !== b.status) return a.status === 'pending' ? -1 : 1
  const aDue = a.due === '' ? '9999-99-99' : a.due
  const bDue = b.due === '' ? '9999-99-99' : b.due
  if (aDue !== bDue) return aDue < bDue ? -1 : 1
  const aRank = QUAD_RANK[a.quadrant ?? ''] ?? 5
  const bRank = QUAD_RANK[b.quadrant ?? ''] ?? 5
  if (aRank !== bRank) return aRank - bRank
  return a.at < b.at ? -1 : a.at > b.at ? 1 : 0
}

/**
 * 列出待办。
 * @param {object} config - 配置。
 * @param {string} cwd - 工作目录。
 * @param {{track?: string, date?: string, all?: boolean, limit?: number}} [options] - 查询参数。
 * @returns {object} { date, tracks, items }
 */
export function listTodos(config, cwd, options = {}) {
  const date = todoDate(options.date)
  const wanted = options.track === undefined || options.track === '' ? Object.keys(TODO_TRACKS) : [todoTrack(options.track)].filter((name) => name !== undefined)
  const items = []
  const tracks = []
  for (const track of wanted) {
    let read
    try {
      read = readTodos(config, track, cwd, date)
    } catch {
      tracks.push({ id: track, title: TODO_TRACKS[track].title, pending: 0, total: 0 })
      continue
    }
    const pending = read.items.filter((item) => item.status === 'pending').length
    tracks.push({ id: track, title: TODO_TRACKS[track].title, pending, total: read.items.length, file: read.file })
    const wantedQuad = normalizeQuadrant(options.quadrant)
    for (const item of read.items) {
      if (options.all !== true && item.status !== 'pending') continue
      if (wantedQuad !== '' && item.quadrant !== wantedQuad) continue
      const today = formatDate()
      const overdue = item.status === 'pending' && item.due !== '' && item.due < today
      items.push({ ...item, track, overdue, today })
    }
  }
  items.sort(compareItems)
  const limit = typeof options.limit === 'number' && options.limit > 0 ? options.limit : 0
  return { date, tracks, items: limit > 0 ? items.slice(0, limit) : items }
}

/** 加一条。 */
export function addTodo(config, cwd, input = {}) {
  const track = todoTrack(input.track)
  if (track === undefined) return { ok: false, error: '无效的待办轨：' + String(input.track) }
  const content = String(input.content === undefined || input.content === null ? '' : input.content).trim()
  if (content === '') return { ok: false, error: 'content 不能为空' }
  const date = todoDate(input.date)
  const at = formatDate() + ' ' + formatTime()
  let created
  mutate(config, track, cwd, date, (items) => {
    const id = makeId(items, content + at)
    created = { at, id, status: 'pending', quadrant: resolveQuadrant(input), due: String(input.due ?? '').trim(), cat: String(input.cat ?? '').trim(), content }
    return { items: items.concat([created]), id }
  })
  return { ok: true, track, id: created.id, item: created, message: '已加入 ' + TODO_TRACKS[track].title + '：' + content }
}

/** 找一个条目所在的轨（按 id 跨四轨找）。 */
function locate(config, cwd, input) {
  const wanted = input.track === undefined || input.track === '' ? Object.keys(TODO_TRACKS) : [todoTrack(input.track)].filter((name) => name !== undefined)
  const id = String(input.id ?? '').trim()
  for (const track of wanted) {
    const read = readTodos(config, track, cwd, input.date)
    if (read.items.some((item) => item.id === id)) return { track, id }
  }
  return undefined
}

/** 勾选完成 / 取消完成。 */
export function setTodoStatus(config, cwd, input = {}) {
  const found = locate(config, cwd, input)
  if (found === undefined) return { ok: false, error: '找不到待办 id：' + String(input.id) }
  const status = input.status === 'done' ? 'done' : 'pending'
  const result = mutate(config, found.track, cwd, input.date, (items) => ({
    items: items.map((item) => (item.id === found.id ? { ...item, status } : item)),
    id: found.id,
  }))
  return { ok: true, track: result.track, id: found.id, status, message: status === 'done' ? '已完成' : '已恢复为未完成' }
}

/** 改内容 / 到期 / 分类。 */
export function updateTodo(config, cwd, input = {}) {
  const found = locate(config, cwd, input)
  if (found === undefined) return { ok: false, error: '找不到待办 id：' + String(input.id) }
  const patch = {}
  if (typeof input.content === 'string' && input.content.trim() !== '') patch.content = input.content.trim()
  if (typeof input.due === 'string') patch.due = input.due.trim()
  if (typeof input.cat === 'string') patch.cat = input.cat.trim()
  if (input.quadrant !== undefined || input.important !== undefined || input.urgent !== undefined) patch.quadrant = resolveQuadrant(input)
  if (Object.keys(patch).length === 0) return { ok: false, error: '没有要改的字段（content/quadrant/due/cat）' }
  const result = mutate(config, found.track, cwd, input.date, (items) => ({
    items: items.map((item) => (item.id === found.id ? { ...item, ...patch } : item)),
    id: found.id,
  }))
  return { ok: true, track: result.track, id: found.id, message: '已更新 ' + found.id }
}

/** 删一条。 */
export function removeTodo(config, cwd, input = {}) {
  const found = locate(config, cwd, input)
  if (found === undefined) return { ok: false, error: '找不到待办 id：' + String(input.id) }
  mutate(config, found.track, cwd, input.date, (items) => ({
    items: items.filter((item) => item.id !== found.id),
    id: found.id,
  }))
  return { ok: true, track: found.track, id: found.id, message: '已删除 ' + found.id }
}

/** 清掉一条轨里所有已完成的。 */
export function clearDone(config, cwd, input = {}) {
  const tracks = input.track === undefined || input.track === '' ? Object.keys(TODO_TRACKS) : [todoTrack(input.track)].filter((name) => name !== undefined)
  let removed = 0
  for (const track of tracks) {
    mutate(config, track, cwd, input.date, (items) => {
      const kept = items.filter((item) => item.status !== 'done')
      removed += items.length - kept.length
      return { items: kept }
    })
  }
  return { ok: true, removed, message: '清掉 ' + removed + ' 条已完成' }
}

/** 统一的动作分派（工具与 HTTP 共用）。 */
export function runTodoAction(config, cwd, action, input = {}) {
  try {
    if (action === 'list') {
      const result = listTodos(config, cwd, { track: input.track, date: input.date, all: input.all === true, quadrant: input.quadrant, limit: typeof input.limit === 'number' ? input.limit : 0 })
      const lines = result.items.map((item) => '- [' + item.id + '] ' + item.track + (item.quadrant === '' ? '' : '｜' + item.quadrant + ' ' + QUADRANT_LABEL[item.quadrant]) + '｜' + item.content + (item.due === '' ? '' : '（due ' + item.due + '）') + (item.cat === '' ? '' : ' #' + item.cat))
      const pending = result.tracks.reduce((sum, row) => sum + row.pending, 0)
      return {
        ok: true,
        date: result.date,
        tracks: result.tracks,
        total: result.items.length,
        pending,
        message: '待办：未完成 ' + pending + ' 条（' + result.date + '）' + (lines.length === 0 ? '，暂无条目' : '\n' + lines.join('\n')),
      }
    }
    if (action === 'add') return addTodo(config, cwd, input)
    if (action === 'done') return setTodoStatus(config, cwd, { ...input, status: 'done' })
    if (action === 'undo') return setTodoStatus(config, cwd, { ...input, status: 'pending' })
    if (action === 'update') return updateTodo(config, cwd, input)
    if (action === 'remove') return removeTodo(config, cwd, input)
    if (action === 'clear') return clearDone(config, cwd, input)
    return { ok: false, error: '未知动作 "' + String(action) + '"（可用 list/add/done/undo/update/remove/clear）' }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

/**
 * 构造 dtodo 工具定义。
 * @param {object} config - 已解析配置。
 * @returns {object} 工具定义。
 */
export function todoTool(config) {
  return {
    name: 'dtodo',
    description:
      '待办清单。四轨：life/work 全局，project/daily 跟工作区（daily 按天一个文件）。清单不进系统提示，要用就调 list。' +
      '四象限 q1 重要且紧急 / q2 重要不紧急 / q3 紧急不重要 / q4 都不（可选，用来排优先级）。' +
      '默认只列未完成、到期在前、同到期按象限、最多 8 条；要看全部传 all=true，要看别的日子传 date=YYYY-MM-DD。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: { type: 'string', enum: ['list', 'add', 'done', 'undo', 'update', 'remove', 'clear'], description: 'list 查询；add 新增；done 完成；undo 退回未完成；update 改内容/到期/分类；remove 删除；clear 清掉已完成的。' },
        track: { type: 'string', enum: Object.keys(TODO_TRACKS), description: 'life/work 全局；project=本项目；daily=当天（缺省 project）。' },
        content: { type: 'string', description: 'add/update 的正文（不要自带时间戳）。' },
        quadrant: { type: 'string', enum: ['q1', 'q2', 'q3', 'q4', 'all'], description: '四象限：q1 重要且紧急 / q2 重要不紧急 / q3 紧急不重要 / q4 都不；add/update 时给象限，list 时当过滤（all=全部）。' },
        important: { type: 'boolean', description: '配合 urgent 用：true=重要（不给 quadrant 时由这两个布尔定象限）。' },
        urgent: { type: 'boolean', description: '配合 important 用：true=紧急。' },
        id: { type: 'string', description: 'done/undo/update/remove 用的短 id（list 会给出）。' },
        due: { type: 'string', description: '到期日 YYYY-MM-DD（可空）。' },
        cat: { type: 'string', description: '分类标签（可空）。' },
        all: { type: 'boolean', description: 'list 时连已完成一起列。' },
        limit: { type: 'number', description: 'list 返回条数上限（缺省 8）。' },
        date: { type: 'string', description: 'daily 轨或查历史用的日期 YYYY-MM-DD（缺省今天）。' },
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
          id: { type: 'string' },
          track: { type: 'string' },
          pending: { type: 'number' },
          date: { type: 'string' },
        },
      },
    },
    execute: async (args, exec) => {
      const cwd = typeof args?.cwd === 'string' && args.cwd.trim() !== '' ? args.cwd : exec?.agent?.session?.header?.cwd
      const input = { ...args }
      if (args?.action === 'list' && typeof args?.limit !== 'number') input.limit = 8
      return runTodoAction(config, cwd, args?.action, input)
    },
  }
}
