/**
 * dsh-memory-evolve2 — 渠道通知（de_notify）与直发（de_channel_send）。
 *
 * 两个渠道来源：
 *   1) web —— 本插件自实现：正文落 <MEM>/notifications/notifications.json，
 *      附件落 <MEM>/notifications/attachments/，面板「通知」内页读它、标记已读；
 *      重启不丢，随工作区走。
 *   2) 外部 IM（飞书/QQ/微信/企微）—— 读 globalThis.__dshChannelNotify 注册表，
 *      渠道插件 apply 时登记；没装就如实报错，绝不假装成功。附件只实现了 web 渠道。
 * @module dsh-memory-evolve2/notify
 */
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, extname, join, resolve } from 'node:path'
import { atomicWrite, coded, readText, withLock } from './entries.js'
import { workspaceRoot } from './paths.js'

/** 外部渠道注册表键名（与宿主渠道插件的约定一致）。 */
const CHANNEL_REGISTRY_KEY = '__dshChannelNotify'

/** 保留上限：条数与天数。 */
const MAX_ITEMS = 500
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000

/** 附件上限：单个字节数与每条的个数。 */
const MAX_ATTACH_BYTES = 20 * 1024 * 1024
const MAX_ATTACH_COUNT = 10

/** 通知的语义：notify=通知（带「这是通知」的意思），direct=直发。 */
export const SEMANTIC = ['notify', 'direct']

/** 常见后缀的 MIME（认不出来就当二进制流）。 */
const MIME = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.zip': 'application/zip',
}

/**
 * 通知落盘文件。
 * @param {object} config - 已解析配置。
 * @param {string} cwd - 会话工作目录。
 * @returns {string} 绝对路径。
 */
export function notificationsFile(config, cwd) {
  return join(notificationsRoot(config, cwd), 'notifications.json')
}

/** 通知目录（正文 + 附件都在它下面）。 */
function notificationsRoot(config, cwd) {
  const root = workspaceRoot(config, cwd)
  if (root === undefined) throw coded('E_NO_CWD', 'dsh-memory-evolve2: 无法定位通知存储（需要有效的会话工作目录）')
  return join(root, 'notifications')
}

/**
 * 附件目录。
 * @param {object} config - 已解析配置。
 * @param {string} cwd - 会话工作目录。
 * @returns {string} 绝对路径。
 */
export function attachmentDir(config, cwd) {
  return join(notificationsRoot(config, cwd), 'attachments')
}

/** 读全部通知（坏文件当空）。 */
function readAll(config, cwd) {
  const text = readText(notificationsFile(config, cwd))
  if (text.trim() === '') return []
  try {
    const parsed = JSON.parse(text)
    if (Array.isArray(parsed)) return parsed
    if (parsed !== null && typeof parsed === 'object' && Array.isArray(parsed.items)) return parsed.items
    return []
  } catch {
    return []
  }
}

/** 写全部通知（先按保留策略裁剪，被裁掉的附件连带删掉）。 */
function writeAll(config, cwd, rows) {
  const now = Date.now()
  const fresh = rows.filter((row) => typeof row.createdAt === 'number' && now - row.createdAt <= MAX_AGE_MS)
  const dropped = rows.filter((row) => !fresh.includes(row))
  const kept = fresh.slice(-MAX_ITEMS)
  for (const row of dropped.concat(fresh.slice(0, Math.max(0, fresh.length - MAX_ITEMS)))) dropFiles(config, cwd, row)
  const file = notificationsFile(config, cwd)
  withLock(dirname(file), () => atomicWrite(file, JSON.stringify({ items: kept }, null, 2) + '\n', { createDirs: true }))
  return kept
}

/** 删掉一条通知的附件文件（尽力而为）。 */
function dropFiles(config, cwd, row) {
  for (const att of Array.isArray(row?.attachments) ? row.attachments : []) {
    try {
      rmSync(join(attachmentDir(config, cwd), att.file), { force: true })
    } catch {
      /* 文件早没了就算了 */
    }
  }
}

/**
 * 列通知。
 * @param {object} config - 已解析配置。
 * @param {string} cwd - 会话工作目录。
 * @param {{unreadOnly?: boolean, limit?: number}} [options] - 过滤。
 * @returns {{items: Array<object>, total: number, unread: number}} 通知与计数。
 */
export function listNotifications(config, cwd, options = {}) {
  const all = readAll(config, cwd)
  const unread = all.filter((row) => row.read !== true).length
  let rows = options.unreadOnly === true ? all.filter((row) => row.read !== true) : all
  rows = [...rows].reverse()
  if (Number.isInteger(options.limit) && options.limit > 0) rows = rows.slice(0, options.limit)
  return { items: rows, total: all.length, unread }
}

/** 主题缺省取正文首行。 */
function subjectOf(content, subject) {
  const explicit = String(subject ?? '').trim()
  if (explicit !== '') return explicit
  const first = String(content ?? '').split(/\r?\n/).find((line) => line.trim() !== '')
  return (first ?? '').trim().slice(0, 80)
}

/** 文件名洗干净（不带目录、不带控制字符、限长）。 */
function safeName(name, fallback) {
  const base = basename(String(name ?? '').trim()) || fallback
  const cleaned = base.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 80)
  return cleaned === '' ? fallback : cleaned
}

/** 图片媒体类型 → 扩展名。 */
const MEDIA_EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' }

/**
 * 从本会话里取最近一张图（sessionImage 附件来源）。
 *
 * 两跳：agents 服务拿到会话 → 会话消息里找出 image block 的 attachment ref →
 * attachments 服务用 imageHostPath(ref) 给出宿主上的真实路径。任何一跳缺了就返回 undefined，
 * 由调用方如实报错（不编造一张空图）。
 * @param {object} ctx - cordis 上下文。
 * @param {string} sessionId - 取哪张图属于哪个会话（通常是调用方自己）。
 * @param {{index?: number}} [options] - index=0 或不给取最后一张，1 取倒数第二张。
 * @returns {{bytes: Buffer, name: string, mime: string, path: string}|undefined} 图。
 */
export function resolveSessionImage(ctx, sessionId, options = {}) {
  let agents
  let store
  try {
    agents = ctx?.get?.('agents')
    store = ctx?.get?.('attachments')
  } catch {
    return undefined
  }
  if (agents === undefined || store === undefined) return undefined
  if (typeof store.imageHostPath !== 'function' || typeof agents.get !== 'function') return undefined
  const agent = agents.get(String(sessionId ?? ''))
  if (agent === undefined || agent === null) return undefined
  const messages = typeof agent.session?.deriveMessages === 'function' ? agent.session.deriveMessages() : []
  const refs = []
  for (const message of Array.isArray(messages) ? messages : []) {
    for (const block of Array.isArray(message?.content) ? message.content : []) {
      if (block?.type === 'image' && block.attachment !== undefined) refs.push(block.attachment)
    }
  }
  if (refs.length === 0) return undefined
  const back = Number.isInteger(options?.index) && options.index > 0 ? options.index : 0
  const ref = refs[refs.length - 1 - back]
  if (ref === undefined) return undefined
  let host
  try {
    host = store.imageHostPath(ref)
  } catch {
    return undefined
  }
  if (typeof host !== 'string' || host === '') return undefined
  try {
    const bytes = readFileSync(host)
    const mime = String(ref.mediaType ?? 'image/png')
    return { bytes, name: 'session-' + String(ref.attachmentId ?? '').slice(-6) + '.' + (MEDIA_EXT[mime] ?? 'png'), mime, path: host }
  } catch {
    return undefined
  }
}

/** 新的附件 id。 */
function attachmentId() {
  return 'a' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
}

/**
 * 把工具传进来的附件收成本地文件。
 *
 * 四种来源：path=本地文件、url=远程地址、base64=内联内容、sessionImage=本会话最近一张图
 * （sessionImage 要靠宿主的 agents + attachments 服务把图取出来，取不到就如实报错）。
 * 原插件的 attachmentId 来源没有做：宿主 readImage 要一整份 ref（id+mediaType+bytes+宽高），
 * 单给一个 id 拼不出来，硬拼只会得到一个假的 ref。
 * @param {object} config - 已解析配置。
 * @param {string} cwd - 会话工作目录。
 * @param {Array<object>} rows - [{ path | url | base64 | sessionImage, fileName, caption, index }]
 * @param {{resolveSessionImage?: Function}} [options] - sessionImage 来源的解析器（宿主能力，缺了就报错）。
 * @returns {Promise<{saved: Array<object>, errors: string[]}>} 落盘结果。
 */
export async function collectAttachments(config, cwd, rows, options = {}) {
  const list = Array.isArray(rows) ? rows : []
  const saved = []
  const errors = []
  if (list.length === 0) return { saved, errors }
  if (list.length > MAX_ATTACH_COUNT) {
    errors.push('附件最多 ' + MAX_ATTACH_COUNT + ' 个，收到 ' + list.length + ' 个，多出来的没有发送')
  }
  const dir = attachmentDir(config, cwd)
  for (const row of list.slice(0, MAX_ATTACH_COUNT)) {
    let bytes
    let name = safeName(row?.fileName, '')
    try {
      if (typeof row?.path === 'string' && row.path.trim() !== '') {
        const file = resolve(row.path)
        if (!existsSync(file)) throw new Error('文件不存在：' + row.path)
        bytes = readFileSync(file)
        if (name === '') name = safeName(file, 'file')
      } else if (typeof row?.url === 'string' && row.url.trim() !== '') {
        const res = await fetch(row.url)
        if (!res.ok) throw new Error('下载失败 HTTP ' + res.status + '：' + row.url)
        bytes = Buffer.from(await res.arrayBuffer())
        if (name === '') name = safeName(decodeURIComponent(new URL(row.url).pathname.split('/').pop() ?? ''), 'download')
      } else if (typeof row?.base64 === 'string' && row.base64.trim() !== '') {
        const raw = row.base64.replace(/^data:[^;]+;base64,/, '')
        bytes = Buffer.from(raw, 'base64')
        if (name === '') throw new Error('base64 来源必须给 fileName')
      } else if (row?.sessionImage === true) {
        if (typeof options.resolveSessionImage !== 'function') {
          throw new Error('sessionImage 来源要宿主的 agents+attachments 服务，这个宿主没给出这两样')
        }
        const found = await options.resolveSessionImage({ index: row?.index })
        if (found === undefined || found === null) throw new Error('本会话里没有找到图片')
        bytes = found.bytes
        if (name === '') name = safeName(found.name, 'session-image.png')
      } else {
        throw new Error('附件要指定 path / url / base64 / sessionImage 之一')
      }
      if (bytes.length === 0) throw new Error('附件是空的：' + name)
      if (bytes.length > MAX_ATTACH_BYTES) {
        throw new Error('附件太大（' + bytes.length + ' 字节，上限 ' + MAX_ATTACH_BYTES + '）：' + name)
      }
      const id = attachmentId()
      const file = id + '-' + name
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, file), bytes)
      saved.push({
        id,
        file,
        name,
        mime: MIME[extname(name).toLowerCase()] ?? 'application/octet-stream',
        bytes: bytes.length,
        caption: String(row?.caption ?? '').trim(),
      })
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error))
    }
  }
  return { saved, errors }
}

/**
 * 落一条 web 通知。
 * @param {object} config - 已解析配置。
 * @param {string} cwd - 会话工作目录。
 * @param {{semantic: string, subject?: string, content: string, sender?: string, attachments?: Array<object>}} rec - 通知。
 * @returns {{ok: boolean, id: string}} 结果。
 */
export function pushNotification(config, cwd, rec) {
  const content = String(rec.content ?? '').trim()
  const attachments = Array.isArray(rec.attachments) ? rec.attachments : []
  if (content === '' && attachments.length === 0) throw coded('E_EMPTY_CONTENT', '通知正文和附件不能同时为空')
  const rows = readAll(config, cwd)
  const id = 'n' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5)
  rows.push({
    id,
    sender: String(rec.sender ?? ''),
    semantic: SEMANTIC.includes(rec.semantic) ? rec.semantic : 'notify',
    subject: subjectOf(content === '' ? attachments[0]?.name : content, rec.subject),
    content,
    attachments,
    createdAt: Date.now(),
    read: false,
  })
  writeAll(config, cwd, rows)
  return { ok: true, id }
}

/**
 * 找出某条通知的某个附件文件（面板取图/下载用）。
 * @param {object} config - 已解析配置。
 * @param {string} cwd - 会话工作目录。
 * @param {string} notifyId - 通知 id。
 * @param {string} attId - 附件 id。
 * @returns {{path: string, mime: string, name: string}|undefined} 命中就返回。
 */
export function findAttachment(config, cwd, notifyId, attId) {
  const row = readAll(config, cwd).find((item) => item.id === notifyId)
  const att = (Array.isArray(row?.attachments) ? row.attachments : []).find((item) => item.id === attId)
  if (att === undefined) return undefined
  const file = join(attachmentDir(config, cwd), att.file)
  if (!existsSync(file)) return undefined
  return { path: file, mime: att.mime ?? 'application/octet-stream', name: att.name ?? att.file }
}

/**
 * 标记已读 / 删除。
 * @param {object} config - 已解析配置。
 * @param {string} cwd - 会话工作目录。
 * @param {string} action - list|read|read-all|remove|clear
 * @param {object} [input] - { id }
 * @returns {{ok: boolean, message: string}} 结果。
 */
export function runNotifyAction(config, cwd, action, input = {}) {
  try {
    if (action === 'list') {
      const result = listNotifications(config, cwd, { limit: 50 })
      const lines = result.items.slice(0, 10).map((row) => '- ' + new Date(row.createdAt).toLocaleString() + '｜' + (row.read === true ? '已读' : '未读') + '｜' + row.subject + (row.sender === '' ? '' : '（来自 ' + row.sender + '）'))
      return { ok: true, total: result.total, unread: result.unread, items: result.items, message: '通知 ' + result.total + ' 条（未读 ' + result.unread + '）' + (lines.length === 0 ? '' : '\n' + lines.join('\n')) }
    }
    const rows = readAll(config, cwd)
    if (action === 'read-all') {
      for (const row of rows) row.read = true
      writeAll(config, cwd, rows)
      return { ok: true, message: '已把 ' + rows.length + ' 条通知标为已读' }
    }
    if (action === 'clear') {
      for (const row of rows) dropFiles(config, cwd, row)
      writeAll(config, cwd, [])
      return { ok: true, message: '已清空 ' + rows.length + ' 条通知（附件一起删了）' }
    }
    const id = String(input.id ?? '')
    const row = rows.find((item) => item.id === id)
    if (row === undefined) throw coded('E_NOTIFY_MISSING', '通知不存在：' + id)
    if (action === 'read') {
      row.read = true
      writeAll(config, cwd, rows)
      return { ok: true, message: '已标记已读：' + row.subject }
    }
    if (action === 'remove') {
      dropFiles(config, cwd, row)
      writeAll(config, cwd, rows.filter((item) => item.id !== id))
      return { ok: true, message: '已删除通知：' + row.subject }
    }
    return { ok: false, error: '未知动作 "' + String(action) + '"（可用 list/read/read-all/remove/clear）' }
  } catch (error) {
    return { ok: false, error: (error.code === undefined ? '' : '[' + error.code + '] ') + (error instanceof Error ? error.message : String(error)) }
  }
}

/** 当前挂上的外部渠道（渠道插件登记；没有就是空对象）。 */
export function channelNames() {
  const registry = globalThis[CHANNEL_REGISTRY_KEY]
  if (registry === null || typeof registry !== 'object') return []
  return Object.keys(registry)
}

/** 解析发送目标：缺省该渠道最近交互的对话，或显式 "kind:id"。 */
function resolveTarget(entry, target) {
  if (!target || target === 'recent') {
    try {
      return typeof entry.recentChat === 'function' ? entry.recentChat() : null
    } catch {
      return null
    }
  }
  const at = String(target).indexOf(':')
  if (at <= 0) return null
  return { kind: String(target).slice(0, at), id: String(target).slice(at + 1) }
}

/**
 * 发送内核：逐渠道收集结果，永不抛错。
 * @param {object} config - 已解析配置。
 * @param {string} cwd - 会话工作目录。
 * @param {{channels?: string, subject?: string, content?: string, target?: string, semantic: string, sender?: string, attachments?: Array<object>}} args - 参数。
 * @returns {{ok: boolean, results: Array<object>, message: string}} 逐渠道回执。
 */
export async function sendThrough(config, cwd, args, options = {}) {
  const content = String(args.content ?? '').trim()
  const wantedAttachments = Array.isArray(args.attachments) ? args.attachments : []
  if (content === '' && wantedAttachments.length === 0) {
    return { ok: false, results: [{ channel: String(args.channels ?? 'web'), ok: false, error: '正文和附件不能同时为空', messageId: '', target: '' }], message: '正文和附件不能同时为空' }
  }
  const external = channelNames()
  const all = ['web'].concat(external)
  const wanted = args.channels === undefined || args.channels === '' || args.channels === 'web' ? ['web'] : args.channels === 'all' ? all : [String(args.channels)]
  const results = []
  let collected
  const needFiles = wanted.includes('web') && wantedAttachments.length > 0
  if (needFiles) {
    collected = await collectAttachments(config, cwd, wantedAttachments, options)
    for (const error of collected.errors) results.push({ channel: 'web', ok: false, error, messageId: '', target: 'web' })
  }
  for (const channel of wanted) {
    if (channel === 'web') {
      if (collected !== undefined && collected.errors.length > 0 && collected.saved.length === 0) continue
      try {
        const added = pushNotification(config, cwd, { semantic: args.semantic, subject: args.subject, content, sender: args.sender, attachments: collected === undefined ? [] : collected.saved })
        results.push({ channel: 'web', ok: added.ok, error: '', messageId: added.id, target: 'web' })
      } catch (error) {
        results.push({ channel: 'web', ok: false, error: error instanceof Error ? error.message : String(error), messageId: '', target: 'web' })
      }
      continue
    }
    const registry = globalThis[CHANNEL_REGISTRY_KEY]
    const entry = registry !== null && typeof registry === 'object' ? registry[channel] : undefined
    if (entry === undefined) {
      results.push({ channel, ok: false, error: '渠道未注册：对应插件未安装，或版本不含通知钩子（当前可用：web' + (external.length === 0 ? '' : '、' + external.join('、')) + '）', messageId: '', target: '' })
      continue
    }
    if (wantedAttachments.length > 0) {
      results.push({ channel, ok: false, error: '外部渠道暂不支持附件（本插件只实现了 web 渠道的附件）', messageId: '', target: '' })
      continue
    }
    const target = resolveTarget(entry, args.target)
    if (target === null) {
      results.push({ channel, ok: false, error: '无通知目标：该渠道没有最近交互的对话（可传 target 显式指定，如 p2p:oc_xxx）', messageId: '', target: '' })
      continue
    }
    try {
      const sent = await entry.send(target, content, {})
      results.push({ channel, ok: true, error: '', messageId: String(sent?.messageId ?? ''), target: target.kind + ':' + target.id })
    } catch (error) {
      results.push({ channel, ok: false, error: error instanceof Error ? error.message : String(error), messageId: '', target: target.kind + ':' + target.id })
    }
  }
  const okCount = results.filter((row) => row.ok).length
  const lines = results.map((row) => (row.ok ? '✅ ' + row.channel + '：已发送（目标 ' + row.target + (row.messageId === '' ? '' : '，id ' + row.messageId) + '）' : '❌ ' + row.channel + '：' + row.error))
  return { ok: okCount > 0, results, message: okCount + '/' + results.length + ' 个渠道成功\n' + lines.join('\n') }
}

/** 两个工具共用的定义骨架。 */
function channelTool(config, spec, ctx) {
  return {
    name: spec.name,
    description: spec.description,
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        channels: { type: 'string', description: '渠道：web（本网页站内通知，默认）或已装的外部渠道名（' + (channelNames().length === 0 ? '当前没有装外部渠道' : channelNames().join('/')) + '）；all=web + 全部已注册外部渠道。' },
        subject: { type: 'string', description: '主题（缺省取正文首行）。' },
        content: { type: 'string', description: '正文（带附件时可以只给说明文字）。' },
        attachments: {
          type: 'array',
          description: '附件列表（仅 web 渠道）：每项用 path（本地文件）/ url（远程地址）/ base64（内联内容，需配 fileName）/ sessionImage（本会话最近一张图）之一。单文件 ≤20MB，每条最多 10 个。',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              path: { type: 'string', description: '本地文件绝对路径。' },
              url: { type: 'string', description: '远程地址（自动下载）。' },
              base64: { type: 'string', description: '内联内容（可带 data: 前缀）。' },
              sessionImage: { type: 'boolean', description: 'true = 取本会话最近一张图（要宿主有 agents+attachments 服务）。' },
              index: { type: 'number', description: 'sessionImage 时用：0/不给=最后一张，1=倒数第二张。' },
              fileName: { type: 'string', description: '目标文件名（base64 来源必填；path/url 可省略）。' },
              caption: { type: 'string', description: '这条附件的说明文字。' },
            },
          },
        },
        target: { type: 'string', description: '外部渠道的发送目标（缺省=该渠道最近交互的对话；也可写 p2p:oc_xxx）。' },
        cwd: { type: 'string', description: '显式指定工作目录（缺省取会话工作目录）。' },
      },
      required: spec.required,
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: true,
        properties: {
          ok: { type: 'boolean' },
          message: { type: 'string' },
          results: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: true,
              properties: {
                channel: { type: 'string' },
                ok: { type: 'boolean' },
                error: { type: 'string' },
                messageId: { type: 'string' },
                target: { type: 'string' },
              },
            },
          },
        },
      },
    },
    execute: async (args, exec) => {
      const cwd = typeof args?.cwd === 'string' && args.cwd.trim() !== '' ? args.cwd : exec?.agent?.session?.header?.cwd
      const sessionId = exec?.agent?.session?.id ?? ''
      return sendThrough(
        config,
        cwd,
        { ...args, semantic: spec.semantic, sender: sessionId },
        { resolveSessionImage: (opts) => resolveSessionImage(ctx, sessionId, opts) },
      )
    },
  }
}

/**
 * de_notify：通知语义（带「这是通知」的意思，任务完成/需要用户处理时用）。
 * @param {object} config - 已解析配置。
 * @returns {object} 工具定义。
 */
export function notifyTool(config, ctx) {
  return channelTool(config, {
    name: 'de_notify',
    semantic: 'notify',
    required: ['content'],
    description:
      '渠道通知：把消息主动发给用户（任务完成、需要用户处理时用）。缺省发到本网页的站内通知（web），面板「通知」里能看、能标已读；装了外部 IM 渠道插件也能发过去，没装会如实报错。' +
      '可以带附件（图片/文件，web 渠道）：path / url / base64 / sessionImage（本会话最近一张图）四种来源，面板里图片直接显示、其它给下载链接。' +
      '建议按邮件式组织：📮主题 / 📝简介 / 🕐时间，完整内容写在后面。',
  }, ctx)
}

/**
 * de_channel_send：直发语义（语义=直接把内容发给用户，不带通知标注）。
 * @param {object} config - 已解析配置。
 * @returns {object} 工具定义。
 */
export function channelSendTool(config, ctx) {
  return channelTool(config, {
    name: 'de_channel_send',
    semantic: 'direct',
    required: [],
    description:
      '渠道直发：把文本/图片/文件直接发给用户（语义=直接把内容放到用户眼前，不带「这是通知」的意思）。缺省发到本网页的站内通知（web）；外部 IM 渠道需要对应插件，未装会如实报错。附件仅 web 渠道支持（path/url/base64/sessionImage）。',
  }, ctx)
}
