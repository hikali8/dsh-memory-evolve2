/**
 * dsh-memory-evolve2 — 会话编排（de_session）与广播（dbroadcast）。
 *
 * 两件事共用一套宿主能力：`ctx.get('agents')`（列活着的会话、往里塞一条用户消息）。
 * 本插件 inject 里**没有** agents——缺服务的宿主上整插件会加载失败，所以一律可选读，
 * 读不到就如实报「宿主没这个能力」，不假装成功。
 *
 * 硬边界（不是配置项）：
 *   1) 默认只投给**同一个工作区**的会话；跨工作区必须显式 allowCrossWorkspace=true。
 *   2) 默认不投给自己（self），避免自己给自己塞消息打转。
 *   3) 每一条投放都写审计（jsonl），不注入系统提示。
 * @module dsh-memory-evolve2/session
 */
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'

/** 工具名。 */
export const SESSION_TOOL = 'de_session'
export const BROADCAST_TOOL = 'dbroadcast'

/** 投放方式（对应 Agent 的三个入口）。 */
export const SEND_MODES = ['followup', 'steer', 'inject']

/**
 * 取 agents 服务（读不到返回 undefined，永不抛错）。
 * @param {object} ctx - cordis 上下文。
 * @returns {object|undefined} 服务。
 */
export function agentRegistry(ctx) {
  try {
    const service = typeof ctx?.get === 'function' ? ctx.get('agents') : undefined
    return service === undefined || service === null ? undefined : service
  } catch {
    return undefined
  }
}

/** 一条审计记录的落点。 */
export function auditFile(config, cwd, kind) {
  return join(cwd, 'MEM', kind, kind === 'broadcast' ? 'history.jsonl' : 'created.jsonl')
}

/**
 * 追一条审计（失败不影响主流程）。
 * @param {string} file - jsonl 文件。
 * @param {object} row - 记录。
 */
export function appendAudit(file, row) {
  try {
    mkdirSync(dirname(file), { recursive: true })
    appendFileSync(file, JSON.stringify(row) + '\n', 'utf8')
    return true
  } catch {
    return false
  }
}

/**
 * 会话摘要（面板与工具共用）。
 * @param {object} agent - Agent 实例。
 * @param {{selfId?: string, cwd?: string}} [scope] - 自己的 id 与工作区。
 * @returns {object} 摘要。
 */
export function agentSummary(agent, scope = {}) {
  const header = agent?.session?.header ?? {}
  const id = String(agent?.session?.id ?? header.id ?? '')
  return {
    id,
    status: String(agent?.status ?? 'unknown'),
    cwd: String(header.cwd ?? ''),
    title: String(header.title ?? header.agentPreset ?? ''),
    sameWorkspace: scope.cwd === undefined || scope.cwd === '' ? true : String(header.cwd ?? '') === String(scope.cwd),
    self: scope.selfId !== undefined && String(scope.selfId) === id,
  }
}

/**
 * 列活着的会话。
 * @param {object} ctx - cordis 上下文。
 * @param {{cwd?: string, selfId?: string, includeCross?: boolean}} [scope] - 过滤条件。
 * @returns {{ok: boolean, available: boolean, sessions: Array<object>, message: string}} 结果。
 */
export function listSessions(ctx, scope = {}) {
  const registry = agentRegistry(ctx)
  if (registry === undefined) {
    return { ok: false, available: false, sessions: [], message: '宿主没有 agents 服务（本插件没有 inject 它），拿不到会话列表' }
  }
  let agents = []
  try {
    agents = typeof registry.list === 'function' ? registry.list() : []
  } catch (error) {
    return { ok: false, available: false, sessions: [], message: '列会话失败：' + (error instanceof Error ? error.message : String(error)) }
  }
  const rows = agents.map((agent) => agentSummary(agent, scope))
  const kept = scope.includeCross === true ? rows : rows.filter((row) => row.sameWorkspace)
  return {
    ok: true,
    available: true,
    sessions: kept,
    message: kept.length === 0 ? '没有本工作区的活会话（会话关掉后只剩历史，本工具读不到）' : kept.length + ' 个活会话' + (scope.includeCross === true ? '' : '（只列本工作区）'),
  }
}

/**
 * 造一条用户消息。优先用宿主的 createUserMessage（带正规 id），拿不到就自己拼。
 * @param {string} text - 正文。
 * @returns {Promise<object>} UserMessage。
 */
export async function makeUserMessage(text) {
  const body = String(text)
  try {
    const llm = await import('@deepseek-ai/dsh-llm')
    if (typeof llm?.createUserMessage === 'function') {
      return llm.createUserMessage({ content: [{ type: 'text', text: body }], source: { kind: 'user' } })
    }
  } catch {
    /* 宿主没暴露这个包（比如在源码目录里跑测试）：退回手拼 */
  }
  return { id: randomUUID(), role: 'user', content: [{ type: 'text', text: body }], source: { kind: 'user' } }
}

/**
 * 往一个会话投一条消息。
 * @param {object} ctx - cordis 上下文。
 * @param {{sessionId: string, text: string, mode?: string, selfId?: string, cwd?: string, allowCrossWorkspace?: boolean}} input - 参数。
 * @returns {Promise<object>} 结果。
 */
export async function sendToSession(ctx, input) {
  const registry = agentRegistry(ctx)
  if (registry === undefined) return { ok: false, available: false, message: '宿主没有 agents 服务，投不进去' }
  const id = String(input?.sessionId ?? '').trim()
  const text = String(input?.text ?? '').trim()
  if (id === '') return { ok: false, message: 'sessionId 不能为空' }
  if (text === '') return { ok: false, message: '正文不能为空' }
  if (input?.selfId !== undefined && String(input.selfId) === id) return { ok: false, message: '不给自己投消息（要投给自己就直接说）' }
  let agent
  try {
    agent = typeof registry.get === 'function' ? registry.get(id) : undefined
  } catch {
    agent = undefined
  }
  if (agent === undefined || agent === null) return { ok: false, message: '没有这个活会话：' + id + '（历史会话唤醒不在本工具范围内）' }
  const summary = agentSummary(agent, { cwd: input?.cwd, selfId: input?.selfId })
  if (!summary.sameWorkspace && input?.allowCrossWorkspace !== true) {
    return { ok: false, message: '目标会话在别的工作区（' + summary.cwd + '），默认不跨工作区投放；确需跨区请显式打开 allowCrossWorkspace' }
  }
  const mode = SEND_MODES.includes(String(input?.mode)) ? String(input.mode) : 'followup'
  try {
    const message = await makeUserMessage(text)
    if (mode === 'steer') agent.steer(message)
    else if (mode === 'inject') agent.inject(message)
    else agent.followup(message)
    return { ok: true, sessionId: id, mode, message: '已投给 ' + id.slice(0, 8) + '…（' + mode + '）' }
  } catch (error) {
    return { ok: false, message: '投放失败：' + (error instanceof Error ? error.message : String(error)) }
  }
}

/**
 * 取一个会话最近若干条消息（只取文本块）。
 * @param {object} ctx - cordis 上下文。
 * @param {{sessionId: string, limit?: number}} input - 参数。
 * @returns {object} 结果。
 */
export function tailSession(ctx, input) {
  const registry = agentRegistry(ctx)
  if (registry === undefined) return { ok: false, available: false, items: [], message: '宿主没有 agents 服务，读不到会话内容' }
  let agent
  try {
    agent = registry.get(String(input?.sessionId ?? ''))
  } catch {
    agent = undefined
  }
  if (agent === undefined || agent === null) return { ok: false, items: [], message: '没有这个活会话（历史会话的读取要靠 sessionPersistence，本工具没接）' }
  let messages = []
  try {
    messages = typeof agent.session?.deriveMessages === 'function' ? agent.session.deriveMessages() : []
  } catch (error) {
    return { ok: false, items: [], message: '读消息失败：' + (error instanceof Error ? error.message : String(error)) }
  }
  const limit = Number.isInteger(input?.limit) && input.limit > 0 ? Math.min(input.limit, 50) : 10
  const items = messages
    .filter((row) => row?.role === 'user' || row?.role === 'assistant')
    .slice(-limit)
    .map((row) => ({
      role: String(row.role),
      text: (Array.isArray(row.content) ? row.content : []).filter((block) => block?.type === 'text').map((block) => String(block.text ?? '')).join('\n'),
    }))
  return { ok: true, items, message: '最近 ' + items.length + ' 条' }
}

/**
 * 广播分派。
 * @param {object} config - 已解析配置。
 * @param {object} ctx - cordis 上下文。
 * @param {string} cwd - 工作区。
 * @param {'sessions'|'send'|'history'} action - 动作。
 * @param {object} input - 参数。
 * @returns {Promise<object>} 结果。
 */
export async function runBroadcastAction(config, ctx, cwd, action, input = {}) {
  const scope = { cwd, selfId: input.selfId === undefined ? undefined : String(input.selfId), includeCross: input.includeCross === true }
  if (action === 'sessions' || action === undefined || action === '') return listSessions(ctx, scope)
  if (action === 'history') {
    const file = auditFile(config, cwd, 'broadcast')
    try {
      const rows = readFileSync(file, 'utf8').split('\n').filter((line) => line.trim() !== '').slice(-(input.limit ?? 20))
      return { ok: true, items: rows.map((line) => { try { return JSON.parse(line) } catch { return { raw: line } } }), message: rows.length + ' 条历史' }
    } catch {
      return { ok: true, items: [], message: '还没有广播记录' }
    }
  }
  if (action !== 'send') return { ok: false, message: '未知动作 "' + String(action) + '"（可用 sessions/send/history）' }
  const text = String(input.text ?? '').trim()
  if (text === '') return { ok: false, message: '正文不能为空' }
  const listed = listSessions(ctx, { ...scope, includeCross: true })
  if (!listed.available) return { ok: false, available: false, message: listed.message }
  const wanted = input.targets === 'all' || input.targets === undefined || input.targets === null
    ? listed.sessions.filter((row) => !row.self && (row.sameWorkspace || input.allowCrossWorkspace === true)).map((row) => row.id)
    : (Array.isArray(input.targets) ? input.targets : [input.targets]).map((row) => String(row))
  if (wanted.length === 0) return { ok: false, message: '没有可投递的会话（自己不算）' }
  const results = []
  for (const sessionId of wanted) {
    const one = await sendToSession(ctx, { sessionId, text, mode: input.mode, selfId: input.selfId, cwd, allowCrossWorkspace: input.allowCrossWorkspace === true })
    results.push({ sessionId, ok: one.ok, message: one.message })
  }
  const sent = results.filter((row) => row.ok).length
  appendAudit(auditFile(config, cwd, 'broadcast'), { at: new Date().toISOString(), from: input.selfId ?? '', text, results: results.map((row) => ({ id: row.sessionId, ok: row.ok })) })
  return { ok: sent > 0, sent, failed: results.length - sent, results, message: '投出 ' + sent + ' / ' + results.length + ' 个会话' }
}

/**
 * 会话编排分派。
 * @param {object} config - 已解析配置。
 * @param {object} ctx - cordis 上下文。
 * @param {string} cwd - 工作区。
 * @param {'list'|'send'|'tail'|'create'} action - 动作。
 * @param {object} input - 参数。
 * @returns {Promise<object>} 结果。
 */
export async function runSessionAction(config, ctx, cwd, action, input = {}) {
  if (action === 'list' || action === undefined || action === '') {
    return listSessions(ctx, { cwd, selfId: input.selfId, includeCross: input.includeCross === true })
  }
  if (action === 'send') return sendToSession(ctx, { ...input, cwd })
  if (action === 'tail') return tailSession(ctx, input)
  if (action === 'create') {
    if (config?.allowSessionCreate !== true) {
      return {
        ok: false,
        message:
          '新建会话默认关着（会真开一个会话、真花 token）。要开：在 cordis.patch.yml 的本插件配置里加 allowSessionCreate: true，然后重启 dsh。' +
          '更省事的做法是直接用 DSH 自己的新建会话按钮。',
      }
    }
    const registry = agentRegistry(ctx)
    if (registry === undefined) return { ok: false, available: false, message: '宿主没有 agents 服务，开不了会话' }
    if (typeof registry.create !== 'function') return { ok: false, available: false, message: '宿主的 agents 服务没有 create（这一类宿主只能列/发已有会话）' }
    const target = String(input.cwd ?? cwd ?? '').trim()
    if (target === '') return { ok: false, message: '新建会话必须显式给 cwd' }
    try {
      const handle = await registry.create({
        sessionId: randomUUID(),
        meta: { cwd: target },
        setup: async () => {},
      })
      const id = String(handle?.agent?.session?.id ?? handle?.sessionId ?? '')
      appendAudit(auditFile(config, cwd, 'sessions'), { at: new Date().toISOString(), id, cwd: target, text: String(input.text ?? '') })
      const opened = String(input.text ?? '').trim() === '' ? { ok: true } : await sendToSession(ctx, { sessionId: id, text: String(input.text), cwd, selfId: input.selfId })
      return { ok: true, sessionId: id, message: '已开会话 ' + id.slice(0, 8) + '…' + (opened.ok === true ? '，并投了第一条消息' : '') }
    } catch (error) {
      return { ok: false, message: '开会话失败：' + (error instanceof Error ? error.message : String(error)) }
    }
  }
  return { ok: false, message: '未知动作 "' + String(action) + '"（可用 list/send/tail/create）' }
}
/** 调用方自己（自投要挡掉、工作区边界要比较）。 */
function callerOf(exec) {
  const session = exec?.agent?.session
  return { selfId: String(session?.id ?? ''), cwd: String(session?.header?.cwd ?? '') }
}

/**
 * 构造 de_session 工具（列/发/取/建）。
 * @param {object} ctx - cordis 上下文（agents 服务可选）。
 * @param {object} config - 已解析配置。
 * @param {{cwdOf?: Function}} [hooks] - 面板侧补的工作区读取（工具里用 exec）。
 * @returns {object} 工具定义。
 */
export function sessionTool(ctx, config) {
  return {
    name: SESSION_TOOL,
    description: '会话编排：列活着的会话、往某个会话投一条消息、读它最近几条消息、（默认关闭的）新建会话。往别人会话里塞消息有副作用，默认只限本工作区、不投给自己。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ['list', 'send', 'tail', 'create'], description: 'list 列会话｜send 投消息｜tail 读最近几条｜create 新建（默认关闭）' },
        sessionId: { type: 'string', description: 'send / tail 的目标会话 id。' },
        text: { type: 'string', description: 'send 的正文。' },
        mode: { type: 'string', enum: SEND_MODES, description: 'send 的投放方式：followup（默认，开一轮）｜steer（下一步接管）｜inject（不唤醒）。' },
        limit: { type: 'number', description: 'tail 取几条（默认 10，最多 50）。' },
        cwd: { type: 'string', description: 'create 的工作目录（新建会话必须显式给）。' },
        includeCross: { type: 'boolean', description: 'list 时连别的工作区的会话一起列。' },
        allowCrossWorkspace: { type: 'boolean', description: '真往别的工作区的会话投消息（默认拒绝）。' },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: true,
        properties: {
          ok: { type: 'boolean' },
          message: { type: 'string' },
          sessionId: { type: 'string' },
          sessions: { type: 'array', items: { type: 'object', additionalProperties: true, properties: { id: { type: 'string' }, status: { type: 'string' }, cwd: { type: 'string' }, title: { type: 'string' }, sameWorkspace: { type: 'boolean' }, self: { type: 'boolean' } } } },
          items: { type: 'array', items: { type: 'object', additionalProperties: true, properties: { role: { type: 'string' }, text: { type: 'string' } } } },
        },
      },
    },
    execute: async (args, exec) => {
      const caller = callerOf(exec)
      const input = { ...(args ?? {}), selfId: caller.selfId === '' ? undefined : caller.selfId }
      const result = await runSessionAction(config, ctx, caller.cwd === '' ? undefined : caller.cwd, args?.action, input)
      if (result.ok === true && Array.isArray(result.sessions)) {
        const lines = result.sessions.map((row) => '- ' + row.id + '｜' + row.status + (row.self ? '｜自己' : '') + (row.sameWorkspace ? '' : '｜别的工作区') + (row.title === '' ? '' : '｜' + row.title))
        return { ...result, message: result.message + (lines.length === 0 ? '' : '\n' + lines.join('\n')) }
      }
      if (result.ok === true && Array.isArray(result.items)) {
        const lines = result.items.map((row) => row.role + '：' + row.text.split('\n')[0].slice(0, 120))
        return { ...result, message: result.message + (lines.length === 0 ? '' : '\n' + lines.join('\n')) }
      }
      return result
    },
  }
}

/**
 * 构造 dbroadcast 工具（同一条消息投给一个或多个会话）。
 * @param {object} ctx - cordis 上下文。
 * @param {object} config - 已解析配置。
 * @returns {object} 工具定义。
 */
export function broadcastTool(ctx, config) {
  return {
    name: BROADCAST_TOOL,
    description: '广播：把一条消息投给一个/多个/全部本工作区的会话（等于替你在别的会话输入框里打字）。默认不投给自己、不跨工作区；每次投放写一条审计。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ['sessions', 'send', 'history'], description: 'sessions 列可投的会话｜send 投放｜history 看投放记录' },
        text: { type: 'string', description: 'send 的正文。' },
        targets: { description: "send 的目标：会话 id 数组，或字符串 'all'（本工作区全部，自己除外）。" },
        mode: { type: 'string', enum: SEND_MODES, description: '投放方式：followup（默认）｜steer｜inject。' },
        allowCrossWorkspace: { type: 'boolean', description: '允许投给别的工作区的会话（默认拒绝）。' },
        limit: { type: 'number', description: 'history 取几条（默认 20）。' },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: true,
        properties: {
          ok: { type: 'boolean' },
          message: { type: 'string' },
          sent: { type: 'number' },
          failed: { type: 'number' },
          sessions: { type: 'array', items: { type: 'object', additionalProperties: true, properties: { id: { type: 'string' }, status: { type: 'string' }, cwd: { type: 'string' }, sameWorkspace: { type: 'boolean' }, self: { type: 'boolean' } } } },
          results: { type: 'array', items: { type: 'object', additionalProperties: true, properties: { sessionId: { type: 'string' }, ok: { type: 'boolean' }, message: { type: 'string' } } } },
          items: { type: 'array', items: { type: 'object', additionalProperties: true, properties: {} } },
        },
      },
    },
    execute: async (args, exec) => {
      const caller = callerOf(exec)
      const input = { ...(args ?? {}), selfId: caller.selfId === '' ? undefined : caller.selfId }
      const result = await runBroadcastAction(config, ctx, caller.cwd, args?.action, input)
      if (result.ok === true && Array.isArray(result.sessions)) {
        const lines = result.sessions.map((row) => '- ' + row.id + '｜' + row.status + (row.self ? '｜自己' : '') + (row.sameWorkspace ? '' : '｜别的工作区'))
        return { ...result, message: result.message + (lines.length === 0 ? '' : '\n' + lines.join('\n')) }
      }
      if (Array.isArray(result.results)) {
        const lines = result.results.map((row) => '- ' + (row.ok ? '○' : '×') + ' ' + row.sessionId + '：' + row.message)
        return { ...result, message: result.message + (lines.length === 0 ? '' : '\n' + lines.join('\n')) }
      }
      return result
    },
  }
}
