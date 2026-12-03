/**
 * dsh-memory-evolve2 — 建议投递（dadvisor）。
 *
 * 两件事分开：**排队**（谁都能做，落 MEM/advisor/queue.json）与**投递**（要宿主 agents 服务，
 * 而且默认关闭——投递 = 真往当前会话里塞一条 user 消息，会打断模型思路）。
 *
 * 去重靠 id（正文的 sha1 前 8 位）：同一条建议永远只投一次，投过的 id 记进 seen.json。
 * 投递必须留痕：投了什么、投给哪个会话、什么时候。
 * @module dsh-memory-evolve2/advisor
 */
import { createHash } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { atomicWrite, coded, readText, withLock } from './entries.js'
import { sendToSession } from './session.js'

/** 工具名。 */
export const ADVISOR_TOOL = 'dadvisor'

/** 队列上限（超出丢最老的已投递项，再不行就拒绝新条）。 */
const MAX_ITEMS = 200

/** 建议目录。 */
export function advisorDir(config, cwd) {
  return join(cwd, 'MEM', 'advisor')
}

/** 建议队列文件。 */
export function advisorFile(config, cwd) {
  return join(advisorDir(config, cwd), 'queue.json')
}

/** 已投递名单。 */
export function seenFile(config, cwd) {
  return join(advisorDir(config, cwd), 'seen.json')
}

/**
 * 正文 → 建议 id（稳定：同一句话永远同一个 id）。
 * @param {string} text - 正文。
 * @returns {string} 8 位十六进制。
 */
export function suggestionId(text) {
  return createHash('sha1').update(String(text).trim()).digest('hex').slice(0, 8)
}

/** 读 JSON（坏文件返回兜底值，不炸）。 */
function readJson(file, fallback) {
  const text = readText(file)
  if (text.trim() === '') return fallback
  try {
    const parsed = JSON.parse(text)
    return parsed === null || typeof parsed !== 'object' ? fallback : parsed
  } catch {
    return fallback
  }
}

/**
 * 读队列。
 * @param {object} config - 已解析配置。
 * @param {string} cwd - 工作区。
 * @returns {Array<object>} 条目（新的在前）。
 */
export function listSuggestions(config, cwd) {
  const body = readJson(advisorFile(config, cwd), { items: [] })
  const items = Array.isArray(body.items) ? body.items : []
  return items.filter((row) => row !== null && typeof row === 'object').map((row) => ({
    id: String(row.id ?? ''),
    at: String(row.at ?? ''),
    text: String(row.text ?? ''),
    why: String(row.why ?? ''),
    delivered: row.delivered === true,
    deliveredAt: String(row.deliveredAt ?? ''),
    sessionId: String(row.sessionId ?? ''),
  }))
}

/** 写队列（加锁 + 原子写）。 */
function writeItems(config, cwd, items) {
  const dir = advisorDir(config, cwd)
  mkdirSync(dir, { recursive: true })
  withLock(dir, () => {
    atomicWrite(advisorFile(config, cwd), JSON.stringify({ items }, null, 2) + '\n', { createDirs: config.createDirs })
  })
  return items.length
}

/**
 * 入队一条建议（同正文不重复）。
 * @param {object} config - 已解析配置。
 * @param {string} cwd - 工作区。
 * @param {{text?: string, why?: string}} input - 建议。
 * @returns {object} 结果。
 */
export function pushSuggestion(config, cwd, input = {}) {
  const text = String(input.text ?? '').trim()
  if (text === '') throw coded('E_EMPTY_SUGGESTION', 'dsh-memory-evolve2: 建议正文不能为空')
  const id = suggestionId(text)
  const items = listSuggestions(config, cwd)
  const hit = items.find((row) => row.id === id)
  if (hit !== undefined) {
    return { ok: true, duplicate: true, id, total: items.length, message: '已有同样的建议（' + id + '，' + (hit.delivered ? '已投递过' : '还没投') + '），未重复入队' }
  }
  if (items.length >= MAX_ITEMS) return { ok: false, error: 'E_TOO_MANY', message: '建议队列已满（' + MAX_ITEMS + ' 条），先 drop 掉一些' }
  const row = { id, at: new Date().toISOString(), text, why: String(input.why ?? '').trim(), delivered: false, deliveredAt: '', sessionId: '' }
  const total = writeItems(config, cwd, [row, ...items])
  return { ok: true, id, total, message: '已入队（' + id + '），队列 ' + total + ' 条' }
}

/**
 * 删一条（按 id）。
 * @param {object} config - 已解析配置。
 * @param {string} cwd - 工作区。
 * @param {string} id - 建议 id。
 * @returns {object} 结果。
 */
export function dropSuggestion(config, cwd, id) {
  const wanted = String(id ?? '').trim().toLowerCase()
  const items = listSuggestions(config, cwd)
  const next = items.filter((row) => row.id !== wanted)
  if (next.length === items.length) return { ok: false, error: 'E_NO_SUGGESTION', message: '没有这条建议：' + wanted }
  writeItems(config, cwd, next)
  return { ok: true, total: next.length, message: '已删除 ' + wanted + '（剩 ' + next.length + ' 条）' }
}

/**
 * 投递一条建议到当前会话（默认关闭；投过的永不再投）。
 * @param {object} ctx - cordis 上下文。
 * @param {object} config - 已解析配置。
 * @param {string} cwd - 工作区。
 * @param {{id?: string, selfId: string, text?: string}} input - 参数。
 * @returns {Promise<object>} 结果。
 */
export async function deliverSuggestion(ctx, config, cwd, input = {}) {
  if (config?.allowAdvisorDeliver !== true) {
    return { ok: false, message: '投递默认关着（投递 = 真往会话里塞一条 user 消息，会打断模型思路）。要开：cordis.patch.yml 里本插件加 allowAdvisorDeliver: true 并重启。' }
  }
  const selfId = String(input.selfId ?? '').trim()
  if (selfId === '') return { ok: false, message: '不知道当前会话 id，投不进去（工具要在会话里调）' }
  const items = listSuggestions(config, cwd)
  const id = String(input.id ?? '').trim()
  let row
  if (id !== '') row = items.find((item) => item.id === id.toLowerCase())
  if (row === undefined) row = items.find((item) => !item.delivered)
  if (row === undefined) return { ok: false, message: '没有待投的建议' }
  if (row.delivered) return { ok: false, message: '这条建议已经投过了（' + row.deliveredAt + '，会话 ' + row.sessionId + '），不重复投' }
  const note = '[建议 ' + row.id + '] ' + row.text + (row.why === '' ? '' : '\n（为什么：' + row.why + '）')
  const sent = await sendToSession(ctx, { sessionId: selfId, text: note })
  if (sent.ok !== true) return { ok: false, message: sent.message }
  const next = items.map((item) => (item.id === row.id ? { ...item, delivered: true, deliveredAt: new Date().toISOString(), sessionId: selfId } : item))
  writeItems(config, cwd, next)
  const seen = readJson(seenFile(config, cwd), { ids: [] })
  const ids = Array.isArray(seen.ids) ? seen.ids.slice() : []
  if (!ids.includes(row.id)) ids.push(row.id)
  atomicWrite(seenFile(config, cwd), JSON.stringify({ ids, updatedAt: new Date().toISOString() }, null, 2) + '\n', { createDirs: config.createDirs })
  return { ok: true, id: row.id, message: '已投递 ' + row.id + ' 到当前会话（共投过 ' + ids.length + ' 条）' }
}

/**
 * 动作分派（工具与面板共用）。
 * @param {object} ctx - cordis 上下文。
 * @param {object} config - 已解析配置。
 * @param {string} cwd - 工作区。
 * @param {'push'|'list'|'drop'|'deliver'} action - 动作。
 * @param {object} input - 参数。
 * @returns {Promise<object>} 结果。
 */
export async function runAdvisorAction(ctx, config, cwd, action, input = {}) {
  try {
    if (action === 'list' || action === undefined || action === '') {
      const items = listSuggestions(config, cwd)
      const pending = items.filter((row) => !row.delivered)
      return {
        ok: true,
        items,
        pending: pending.length,
        total: items.length,
        message: items.length === 0 ? '还没有建议' : items.length + ' 条建议，' + pending.length + ' 条没投' + (pending.length === 0 ? '' : '\n' + pending.map((row) => '- ' + row.id + '：' + row.text).join('\n')),
      }
    }
    if (action === 'push') return pushSuggestion(config, cwd, input)
    if (action === 'drop') return dropSuggestion(config, cwd, input.id)
    if (action === 'deliver') return await deliverSuggestion(ctx, config, cwd, input)
    return { ok: false, message: '未知动作 "' + String(action) + '"（可用 push/list/drop/deliver）' }
  } catch (error) {
    return { ok: false, error: error?.code ?? 'E_ADVISOR', message: error instanceof Error ? error.message : String(error) }
  }
}

/**
 * 构造 dadvisor 工具。
 * @param {object} ctx - cordis 上下文（agents 可选）。
 * @param {object} config - 已解析配置。
 * @returns {object} 工具定义。
 */
export function advisorTool(ctx, config) {
  return {
    name: ADVISOR_TOOL,
    description: '建议投递：把一条建议排进队列（push/list/drop），或把它投进当前会话（deliver，默认关闭、同一条只投一次、投过有记录）。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ['push', 'list', 'drop', 'deliver'], description: 'push 入队｜list 看队列｜drop 删一条｜deliver 投进当前会话（默认关闭）' },
        text: { type: 'string', description: 'push 的建议正文。' },
        why: { type: 'string', description: 'push 的理由（一句话，投递时会一起给模型看）。' },
        id: { type: 'string', description: 'drop / deliver 指定的建议 id。' },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: true,
        properties: {
          ok: { type: 'boolean' },
          message: { type: 'string' },
          id: { type: 'string' },
          total: { type: 'number' },
          pending: { type: 'number' },
          duplicate: { type: 'boolean' },
          items: { type: 'array', items: { type: 'object', additionalProperties: true, properties: { id: { type: 'string' }, text: { type: 'string' }, why: { type: 'string' }, delivered: { type: 'boolean' }, at: { type: 'string' }, deliveredAt: { type: 'string' }, sessionId: { type: 'string' } } } },
        },
      },
    },
    execute: async (args, exec) => {
      const session = exec?.agent?.session
      const cwd = String(session?.header?.cwd ?? process.cwd())
      return runAdvisorAction(ctx, config, cwd, args?.action, { ...(args ?? {}), selfId: String(session?.id ?? '') })
    },
  }
}
