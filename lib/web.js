/**
 * dsh-memory-evolve2 — 宿主 HTTP 路由（记忆面板与设置页的数据来源）。
 *
 * 一条 prefix 路由 /memory-evolve2/ 分派全部请求：树、读文件、存文件、
 * 待确认队列、写法扫描、以及本地 KaTeX。零 token、只读写记忆目录内的 .md。
 * @module dsh-memory-evolve2/web
 */
import { readFileSync } from 'node:fs'
import { statSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readText } from './entries.js'
import { CAPS, FORMAT_LABEL } from './layout.js'
import { globalRoot, listMarkdown, scanMemory, toPosix, workspaceRoot } from './paths.js'
import { confirmPending, discardPending, listPending } from './pending.js'
import { listBoards, runBookmarkAction, runCanvasAction } from './bookmark.js'
import { readModels } from './models.js'
import { findAttachment, listNotifications, runNotifyAction } from './notify.js'
import { runSkillAction } from './skill.js'
import { normalizeFile, writeRawFile } from './store.js'
import { layeredLayout } from './coi.js'
import { runAdvisorAction } from './advisor.js'
import { runBroadcastAction, runSessionAction } from './session.js'
import { runSyncAction } from './sync.js'
import { listTodos, runTodoAction } from './todo.js'

/**
 * 路由前缀。**不带结尾斜杠**：宿主按 pathname === prefix 或 startswith(prefix + '/')
 * 匹配，写成 '/xxx/' 会让 startswith('/xxx//') 永远为假，整组路由 404。
 */
export const WEB_PREFIX = '/memory-evolve2'

/** 插件自身目录（vendor/katex.min.js 在这里）。 */
const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..')

/** 允许浏览的分组（inject 只用于面板显示这一档的注入状态）。 */
const GROUPS = [
  { id: 'workspace', label: '本地记忆', where: 'workspace', sub: '', inject: 'full' },
  { id: 'workspace-archive', label: '本地记忆-归档', where: 'workspace', sub: 'archive', inject: 'name' },
  // 日志一天一个文件，堆进树里没法翻 → 由 treePayload.daily 单独给，面板里是独立一栏。
  { id: 'global', label: '全局记忆', where: 'global', sub: '', inject: 'full' },
  { id: 'global-archive', label: '全局记忆-归档', where: 'global', sub: 'archive', inject: 'name' },
]

/**
 * 日志目录里的文件名对人没意义：2026-12-04.md → 日志 2026-12-04。
 * @param {string} name - 文件名。
 * @returns {string} 显示名。
 */
function friendlyName(name) {
  const log = /^(\d{4}-\d{2}-\d{2})\.md$/i.exec(name)
  if (log !== null) return '日志 ' + log[1]
  const todo = /^(\d{4}-\d{2}-\d{2})\.todo\.md$/i.exec(name)
  if (todo !== null) return '待办 ' + todo[1]
  return name.replace(/\.md$/i, '')
}

/**
 * 注册前缀路由。
 * @param {object} ctx - cordis 上下文（已注入 webServer）。
 * @param {object} config - 已解析配置。
 * @param {object} deps - { store, cwdIndex }
 */
export function applyWeb(ctx, config, deps) {
  const scope = { ...deps, llmCtx: ctx }
  const handler = (req, res) => {
    handle(req, res, config, scope).catch((error) => {
      sendJson(res, 500, { ok: false, error: error instanceof Error ? error.message : String(error) })
    })
  }
  const register = () => ctx.webServer.register({ kind: 'prefix', path: WEB_PREFIX, handler })
  // 宿主对同一个 (kind, path) 的重复注册会抛 duplicate：热重载时新实例可能抢在
  // 旧实例释放之前 apply，一次抛错就会让整组路由消失到下次重启。等一拍再挂一次。
  let dispose
  const attempt = () => {
    try {
      dispose = register()
      return true
    } catch (error) {
      if (error instanceof Error && error.message.includes('duplicate')) return false
      throw error
    }
  }
  if (!attempt()) {
    const timer = setTimeout(() => {
      try {
        dispose = register()
      } catch (error) {
        console.error('[memory-evolve2] 路由重挂失败（可能有别的插件占着同一个前缀）：', error)
      }
    }, 500)
    if (typeof timer.unref === 'function') timer.unref()
  }
  ctx.effect(() => () => {
    if (typeof dispose === 'function') dispose()
  }, 'dsh-memory-evolve2: web routes')
}

/** 把请求分派到具体动作。 */
async function handle(req, res, config, deps) {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1')
  const path = url.pathname
  const at = (sub) => WEB_PREFIX + '/' + sub
  if (path === at('katex.js')) return sendKatex(res)
  if (path === at('api/tree')) return sendJson(res, 200, treePayload(config, deps, url))
  if (path === at('api/settings')) return sendJson(res, 200, settingsPayload(config, deps, url))
  if (path === at('api/file')) {
    if (req.method === 'POST') {
      const body = await readBody(req)
      return sendJson(res, 200, saveFile(config, deps, body))
    }
    return sendJson(res, 200, readFilePayload(config, deps, url))
  }
  if (path === at('api/todo')) {
    if (req.method === 'POST') {
      const body = await readBody(req)
      return sendJson(res, 200, runTodoAction(config, cwdOf(config, deps, body), body?.action, body ?? {}))
    }
    return sendJson(res, 200, todoPayload(config, deps, url))
  }
  if (path === at('api/skills')) {
    if (req.method === 'POST') {
      const body = await readBody(req)
      return sendJson(res, 200, runSkillAction(config, cwdOf(config, deps, body), body?.action, body ?? {}))
    }
    return sendJson(res, 200, skillsPayload(config, deps, url))
  }
  if (path === at('api/notify/file')) return sendAttachment(res, config, deps, url)
  if (path === at('api/notify')) {
    if (req.method === 'POST') {
      const body = await readBody(req)
      return sendJson(res, 200, runNotifyAction(config, cwdOf(config, deps, body), body?.action, body ?? {}))
    }
    return sendJson(res, 200, notifyPayload(config, deps, url))
  }
  if (path === at('api/bookmarks')) {
    if (req.method === 'POST') {
      const body = await readBody(req)
      return sendJson(res, 200, runBookmarkAction(config, cwdOf(config, deps, body), body?.action, body ?? {}))
    }
    return sendJson(res, 200, bookmarksPayload(config, deps, url))
  }
  if (path === at('api/canvas')) {
    if (req.method === 'POST') {
      const body = await readBody(req)
      return sendJson(res, 200, runCanvasAction(config, cwdOf(config, deps, body), body?.action, body ?? {}))
    }
    return sendJson(res, 200, canvasPayload(config, deps, url))
  }
  if (path === at('api/models')) return sendJson(res, 200, await readModels(deps.llmCtx, { provider: url.searchParams.get('provider') ?? '' }))
  if (path === at('api/sync')) {
    if (req.method === 'POST') {
      const body = await readBody(req)
      return sendJson(res, 200, await runSyncAction(config, cwdOf(config, deps, body), body?.action ?? 'status', body ?? {}))
    }
    return sendJson(res, 200, await runSyncAction(config, cwdOf(config, deps, url), 'status', { cwd: url.searchParams.get('cwd') ?? undefined }))
  }
  if (path === at('api/file/normalize')) {
    const body = await readBody(req)
    const target = guardPath(config, deps, body?.path ?? '', body)
    if (target.error !== undefined) return sendJson(res, 200, { ok: false, error: target.error })
    return sendJson(res, 200, normalizeFile(config, target.file, join(target.cwd, '临时', '记忆备份')))
  }
  if (path === at('api/session')) {
    if (req.method === 'POST') {
      const body = await readBody(req)
      const cwd = cwdOf(config, deps, body)
      return sendJson(res, 200, await runSessionAction(config, deps.llmCtx, cwd, body?.action ?? 'list', { ...body, cwd: body?.cwd ?? cwd }))
    }
    const cwd = cwdOf(config, deps, url)
    return sendJson(res, 200, await runSessionAction(config, deps.llmCtx, cwd, 'list', { includeCross: url.searchParams.get('all') === '1' }))
  }
  if (path === at('api/broadcast')) {
    if (req.method === 'POST') {
      const body = await readBody(req)
      return sendJson(res, 200, await runBroadcastAction(config, deps.llmCtx, cwdOf(config, deps, body), body?.action ?? 'sessions', body ?? {}))
    }
    return sendJson(res, 200, await runBroadcastAction(config, deps.llmCtx, cwdOf(config, deps, url), 'sessions', {}))
  }
  if (path === at('api/advisor')) {
    if (req.method === 'POST') {
      const body = await readBody(req)
      return sendJson(res, 200, await runAdvisorAction(deps.llmCtx, config, cwdOf(config, deps, body), body?.action, body ?? {}))
    }
    return sendJson(res, 200, await runAdvisorAction(deps.llmCtx, config, cwdOf(config, deps, url), 'list', {}))
  }
  if (path === at('api/pending')) return sendJson(res, 200, pendingPayload(config, deps, url))
  if (path === at('api/pending/confirm')) {
    const body = await readBody(req)
    return sendJson(res, 200, confirmPending(config, cwdOf(config, deps, body), body.edits, { backupRoot: join(cwdOf(config, deps, body), '临时', '记忆备份') }))
  }
  if (path === at('api/pending/discard')) {
    const body = await readBody(req)
    return sendJson(res, 200, discardPending(config, cwdOf(config, deps, body)))
  }
  return sendJson(res, 404, { ok: false, error: 'unknown route ' + path })
}

/** 从 URL 或 POST body 里取一个字符串参数（两条通道统一）。 */
function paramOf(source, name) {
  if (source instanceof URL) return source.searchParams.get(name) ?? undefined
  const value = source?.[name]
  return typeof value === 'string' ? value : undefined
}

/**
 * 由请求决定用哪个工作区。优先级：显式 cwd > 会话 id 反查 > 上一次见到的 cwd。
 * 会话 id 那条是「面板跟着会话走」的关键：槽位把当前会话 id 交给面板，面板每
 * 次请求都带上它，否则面板只能靠 cwdIndex.current() 猜，切换工区不会跟着变。
 */
function cwdOf(config, deps, source) {
  const explicit = paramOf(source, 'cwd')
  if (typeof explicit === 'string' && explicit.trim() !== '') return explicit
  const session = paramOf(source, 'session')
  if (typeof session === 'string' && session.trim() !== '') {
    const bySession = deps.cwdIndex.workspaceOfSession(session)
    if (bySession !== undefined) return bySession
  }
  return deps.cwdIndex.current()
}

/** 树：分组、文件、写法、上限告警、待确认数量。 */
function treePayload(config, deps, url) {
  const cwd = cwdOf(config, deps, url)
  const scan = scanMemory(config, cwd)
  const formatOf = new Map()
  for (const row of scan.injected.concat(scan.archive)) formatOf.set(row.file.toLowerCase(), row)
  const groups = GROUPS.map((group) => {
    const root = group.where === 'global' ? globalRoot(config) : workspaceRoot(config, cwd)
    if (root === undefined) return { id: group.id, label: group.label, files: [] }
    const dir = group.sub === '' ? root : join(root, group.sub)
    const files = listMarkdown(dir).map((name) => {
      const file = join(dir, name)
      const key = resolve(file).toLowerCase()
      const known = formatOf.get(key)
      let size = 0
      let mtime = 0
      try {
        const info = statSync(file)
        size = info.size
        mtime = info.mtimeMs
      } catch {
        /* 读不到就给 0 */
      }
      return {
        path: file,
        name,
        rel: known?.rel ?? toPosix(file.slice(root.length + 1)),
        format: known?.format ?? 'timestamp',
        stamp: known?.stamp ?? 'date',
        inject: known?.inject ?? group.inject,
        title: known?.title ?? friendlyName(name),
        size,
        mtime,
      }
    })
    return { id: group.id, label: group.label, dir, files }
  })
  const pending = listPending(config, cwd)
  return {
    ok: true,
    cwd,
    groups,
    daily: dailyPayload(config, cwd),
    pending: pending.count,
    pendingItems: pending.items,
    problems: scan.problems.map((row) => row.message),
  }
}

/**
 * 日志清单（MEM/archive/daily）：单独给一栏用，绝不混进文件树。
 * @param {object} config - 配置。
 * @param {string} cwd - 工作区。
 * @returns {{dir: string, files: Array<object>}} 目录与文件（按日期升序）。
 */
function dailyPayload(config, cwd) {
  const root = workspaceRoot(config, cwd)
  if (root === undefined) return { dir: '', files: [] }
  const dir = join(root, 'archive', 'daily')
  const files = listMarkdown(dir).map((name) => {
    const full = join(dir, name)
    const stamp = /^(\d{4}-\d{2}-\d{2})/.exec(name)
    let size = 0
    let mtime = 0
    try {
      const info = statSync(full)
      size = info.size
      mtime = info.mtimeMs
    } catch {
      /* 读不到就给 0 */
    }
    return {
      path: full,
      name,
      rel: 'archive/daily/' + name,
      title: friendlyName(name),
      date: stamp === null ? name.replace(/\.md$/i, '') : stamp[1],
      kind: /\.todo\.md$/i.test(name) ? 'todo' : 'log',
      size,
      mtime,
    }
  })
  return { dir, files }
}

/** 设置页：注入集合、写法、上限。 */
function settingsPayload(config, deps, url) {
  const cwd = cwdOf(config, deps, url)
  const scan = scanMemory(config, cwd)
  return {
    ok: true,
    cwd,
    caps: CAPS,
    counts: {
      injected: scan.injected.length,
      archive: scan.archive.length,
    },
    files: scan.injected.map((row) => ({ rel: row.rel, title: row.title, format: row.format, label: FORMAT_LABEL[row.format], inject: 'full', area: row.area }))
      .concat(scan.archive.map((row) => ({ rel: row.rel, title: row.title, format: row.format, label: FORMAT_LABEL[row.format], inject: 'name', area: row.area }))),
    problems: scan.problems.map((row) => row.message),
  }
}

/** 读一个文件。 */
function readFilePayload(config, deps, url) {
  const target = guardPath(config, deps, url.searchParams.get('path') ?? '', url)
  if (target.error !== undefined) return { ok: false, error: target.error }
  const text = readText(target.file)
  return { ok: true, path: target.file, rel: target.rel, text }
}

/** 存一个文件（备份 + 体检 + 原子写）。 */
function saveFile(config, deps, body) {
  const target = guardPath(config, deps, body?.path ?? '', body)
  if (target.error !== undefined) return { ok: false, error: target.error }
  const result = writeRawFile(config, target.file, String(body.text ?? ''), join(target.cwd, '临时', '记忆备份'))
  return { ok: true, path: target.file, rel: target.rel, backup: result.backup, issues: result.issues, message: result.message }
}

/** 待办清单（GUI 用：四轨一起给，含已完成）。 */
function todoPayload(config, deps, url) {
  const cwd = cwdOf(config, deps, url)
  // 面板要的是条目本身；runTodoAction 的 list 只回「给人看的摘要」（tracks + message），
  // 拿它的结果会让左边有计数、右边永远「暂无条目」。所以这里直接取 listTodos。
  let result
  try {
    result = listTodos(config, cwd, {
      track: url.searchParams.get('track') ?? '',
      date: url.searchParams.get('date') ?? '',
      all: url.searchParams.get('all') === '1',
      limit: 0,
    })
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error), cwd }
  }
  const tracks = Array.isArray(result.tracks) ? result.tracks : []
  // 面板要分「已过期 / 未完成 / 已完成」三组：过期由后端算（它的钟才是钟）。
  const items = Array.isArray(result.items) ? result.items : []
  return {
    ok: true,
    date: result.date,
    cwd,
    tracks,
    items,
    total: items.length,
    pending: tracks.reduce((sum, row) => sum + row.pending, 0),
    overdue: items.filter((row) => row.overdue === true).length,
  }
}

/** 技能与待批建议（设置页「技能」内页）。 */
function skillsPayload(config, deps, url) {
  const cwd = cwdOf(config, deps, url)
  return { ...runSkillAction(config, cwd, 'list', {}), cwd }
}

/** 书签（设置页「书签」内页）。 */
function bookmarksPayload(config, deps, url) {
  const cwd = cwdOf(config, deps, url)
  return { ...runBookmarkAction(config, cwd, 'list', {}), cwd }
}

/** 画板（设置页「画板」内页：面板要节点坐标，所以整块给）。 */
function canvasPayload(config, deps, url) {
  const cwd = cwdOf(config, deps, url)
  // 每块板都附一份「简版全景」的分层坐标（P6-2）：面板可以在按坐标画与按层画之间切。
  const boards = listBoards(config, cwd).map((board) => ({ ...board, tree: layeredLayout(board) }))
  return { ok: true, cwd, boards }
}

/** 通知附件（图片直接显示、其它给下载链接）。 */
function sendAttachment(res, config, deps, url) {
  const cwd = cwdOf(config, deps, url)
  const found = findAttachment(config, cwd, url.searchParams.get('id') ?? '', url.searchParams.get('att') ?? '')
  if (found === undefined) return sendJson(res, 404, { ok: false, error: '附件不存在' })
  const bytes = readFileSync(found.path)
  res.writeHead(200, { 'content-type': found.mime, 'content-length': bytes.length, 'cache-control': 'private, max-age=3600' })
  res.end(bytes)
}

/** 站内通知（设置页「通知」内页）。 */
function notifyPayload(config, deps, url) {
  const cwd = cwdOf(config, deps, url)
  const result = runNotifyAction(config, cwd, 'list', {})
  return { ...result, cwd }
}

/** 待确认队列。 */
function pendingPayload(config, deps, url) {
  const cwd = cwdOf(config, deps, url)
  const pending = listPending(config, cwd)
  return {
    ok: true,
    count: pending.count,
    items: pending.items,
    groups: pending.groups.map((group) => ({
      id: group.id,
      file: group.file,
      rel: group.rel,
      title: group.title,
      format: group.format,
      scope: group.scope,
      count: group.items.length,
      text: group.items.join('\n§\n'),
    })),
  }
}

/** 只允许读写记忆目录内的 .md。 */
function guardPath(config, deps, raw, source) {
  const cwd = cwdOf(config, deps, source)
  if (typeof raw !== 'string' || raw.trim() === '') return { error: 'path 为空' }
  const file = resolve(raw)
  if (!/\.md$/i.test(file)) return { error: '只允许 .md 文件' }
  const roots = [workspaceRoot(config, cwd), globalRoot(config)].filter((root) => root !== undefined)
  const inside = roots.some((root) => file === root || file.startsWith(root + sep))
  if (!inside) return { error: '路径不在记忆目录内：' + file }
  const rel = roots.map((root) => (file.startsWith(root + sep) ? file.slice(root.length + 1) : undefined)).find((value) => value !== undefined)
  return { file, cwd, rel: rel ?? file }
}

/** 本地 KaTeX（前端全局已有字体与样式，只需要这一份库）。 */
function sendKatex(res) {
  try {
    const text = readFileSync(join(ROOT, 'vendor', 'katex.min.js'))
    res.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8', 'cache-control': 'public, max-age=86400' })
    res.end(text)
  } catch {
    res.writeHead(404, { 'cache-control': 'no-store' })
    res.end('katex not vendored')
  }
}

/** 读请求体（JSON）。 */
function readBody(req) {
  return new Promise((resolveBody) => {
    const chunks = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8')
      if (text.trim() === '') return resolveBody({})
      try {
        resolveBody(JSON.parse(text))
      } catch {
        resolveBody({})
      }
    })
    req.on('error', () => resolveBody({}))
  })
}

/** 统一 JSON 响应。 */
function sendJson(res, status, payload) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(payload))
}
