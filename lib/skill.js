/**
 * dsh-memory-evolve2 — 技能管理（skill_manage）与技能建议队列（SUGGESTIONS.jsonl）。
 *
 * 技能写进 <cwd>/.dsh/skills/<名字>/SKILL.md：宿主 dsh-skill-filesystem 把这个
 * 目录当项目根（source=project-dsh），写入即被下一次技能发现读到，技能随工作区走。
 * 建议队列是「agent 自荐、用户批准」的中间态：先落 MEM/SUGGESTIONS.jsonl，
 * 面板里点批准才真的写技能文件——和注入记忆的确认队列同一套道理。
 * @module dsh-memory-evolve2/skill
 */
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { atomicWrite, coded, readText, withLock } from './entries.js'
import { workspaceRoot } from './paths.js'

/** 技能名语法（与宿主 dsh-skill 的 kebab-case 约定一致）。 */
const NAME_RE = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/

/** 单个技能正文上限（字节）。 */
const MAX_BYTES = 64 * 1024

/** 建议记录的状态。 */
export const SUGGESTION_STATUS = ['pending', 'approved', 'rejected']

/**
 * 项目技能目录（宿主按 <项目根>/.dsh/skills 发现技能）。
 * @param {string} cwd - 会话工作目录。
 * @returns {string} 绝对路径。
 */
export function skillRoot(cwd) {
  if (typeof cwd !== 'string' || cwd.trim() === '') throw coded('E_NO_CWD', 'dsh-memory-evolve2: 需要有效的会话工作目录')
  return join(cwd, '.dsh', 'skills')
}

/**
 * 建议队列文件（MEM/SUGGESTIONS.jsonl；.jsonl 不会被当成记忆文件扫到）。
 * @param {object} config - 已解析配置。
 * @param {string} cwd - 会话工作目录。
 * @returns {string} 绝对路径。
 */
export function suggestionsFile(config, cwd) {
  const root = workspaceRoot(config, cwd)
  if (root === undefined) throw coded('E_NO_CWD', 'dsh-memory-evolve2: 无法定位建议队列（需要有效的会话工作目录）')
  return join(root, 'SUGGESTIONS.jsonl')
}

/**
 * 校验技能名。
 * @param {string} name - 候选名。
 * @returns {boolean} 是否合法。
 */
export function isSkillName(name) {
  return typeof name === 'string' && name.length <= 64 && NAME_RE.test(name)
}

/**
 * 解析 SKILL.md：首部 --- 之间的 name/description，其余是正文。
 * @param {string} text - 文件全文。
 * @returns {{name: string, description: string, body: string}|undefined} 解析失败返回 undefined。
 */
export function parseSkill(text) {
  const raw = String(text === undefined || text === null ? '' : text)
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(raw)
  if (match === null) return undefined
  const meta = {}
  for (const line of match[1].split(/\r?\n/)) {
    const at = line.indexOf(':')
    if (at <= 0) continue
    meta[line.slice(0, at).trim()] = line.slice(at + 1).trim()
  }
  if (!isSkillName(meta.name)) return undefined
  return { name: meta.name, description: meta.description ?? '', body: raw.slice(match[0].length).replace(/^\s+/, '') }
}

/**
 * 拼一个 SKILL.md。
 * @param {{name: string, description: string, body: string}} spec - 技能。
 * @returns {string} 文件全文。
 */
export function composeSkill(spec) {
  const description = String(spec.description ?? '').trim()
  const body = String(spec.body ?? '').replace(/^\s+/, '').replace(/\s+$/, '')
  return '---\nname: ' + spec.name + '\ndescription: ' + description + '\n---\n\n' + body + '\n'
}

/** 一个技能的文件路径。 */
function skillFile(cwd, name) {
  return join(skillRoot(cwd), name, 'SKILL.md')
}

/**
 * 列技能目录下的技能。
 * @param {string} cwd - 会话工作目录。
 * @returns {Array<{name: string, description: string, bytes: number, updatedAt: number, path: string}>} 技能列表。
 */
export function listSkills(cwd) {
  const root = skillRoot(cwd)
  let entries
  try {
    entries = readdirSync(root, { withFileTypes: true })
  } catch {
    return []
  }
  const rows = []
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const file = join(root, entry.name, 'SKILL.md')
    let text
    try {
      text = readText(file)
    } catch {
      continue
    }
    if (text.trim() === '') continue
    const parsed = parseSkill(text)
    let bytes = 0
    let updatedAt = 0
    try {
      const info = statSync(file)
      bytes = info.size
      updatedAt = info.mtimeMs
    } catch {
      /* 读不到就给 0 */
    }
    rows.push({
      name: entry.name,
      description: parsed === undefined ? '' : parsed.description,
      bytes,
      updatedAt,
      path: file,
    })
  }
  rows.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  return rows
}

/**
 * 读一个技能。
 * @param {string} cwd - 会话工作目录。
 * @param {string} name - 技能名。
 * @returns {{name: string, description: string, body: string, text: string, path: string}} 技能。
 */
export function readSkill(cwd, name) {
  if (!isSkillName(name)) throw coded('E_SKILL_NAME', '技能名不合法（kebab-case）：' + String(name))
  const file = skillFile(cwd, name)
  if (!existsSync(file)) throw coded('E_SKILL_MISSING', '技能不存在：' + name)
  const text = readText(file)
  const parsed = parseSkill(text)
  return { name, description: parsed === undefined ? '' : parsed.description, body: parsed === undefined ? text : parsed.body, text, path: file }
}

/**
 * 写一个技能（不存在则新建，存在则覆盖）。
 * @param {string} cwd - 会话工作目录。
 * @param {{name: string, description: string, body: string}} spec - 技能。
 * @returns {{ok: boolean, created: boolean, path: string, message: string}} 结果。
 */
export function writeSkill(cwd, spec) {
  const name = String(spec.name ?? '').trim()
  if (!isSkillName(name)) throw coded('E_SKILL_NAME', '技能名不合法（kebab-case）：' + name)
  const description = String(spec.description ?? '').trim()
  if (description === '') throw coded('E_EMPTY_DESCRIPTION', '技能描述不能为空（发现目录靠它路由）')
  const body = String(spec.body ?? '').trim()
  if (body === '') throw coded('E_EMPTY_BODY', '技能正文不能为空')
  const text = composeSkill({ name, description, body })
  if (Buffer.byteLength(text, 'utf8') > MAX_BYTES) {
    throw coded('E_SKILL_TOO_LARGE', '技能太大：' + Buffer.byteLength(text, 'utf8') + ' 字节，上限 ' + MAX_BYTES)
  }
  const file = skillFile(cwd, name)
  const created = !existsSync(file)
  mkdirSync(dirname(file), { recursive: true })
  withLock(dirname(file), () => atomicWrite(file, text, { createDirs: true }))
  return { ok: true, created, path: file, message: (created ? '已创建技能 ' : '已更新技能 ') + name }
}

/**
 * 删一个技能。
 * @param {string} cwd - 会话工作目录。
 * @param {string} name - 技能名。
 * @returns {{ok: boolean, message: string}} 结果。
 */
export function deleteSkill(cwd, name) {
  if (!isSkillName(name)) throw coded('E_SKILL_NAME', '技能名不合法（kebab-case）：' + String(name))
  const dir = join(skillRoot(cwd), name)
  if (!existsSync(dir)) throw coded('E_SKILL_MISSING', '技能不存在：' + name)
  rmSync(dir, { recursive: true, force: true })
  return { ok: true, message: '已删除技能 ' + name }
}

/**
 * 读建议队列（逐行 JSON，坏行跳过）。
 * @param {object} config - 已解析配置。
 * @param {string} cwd - 会话工作目录。
 * @returns {Array<object>} 建议记录。
 */
export function listSuggestions(config, cwd) {
  const text = readText(suggestionsFile(config, cwd))
  const rows = []
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (trimmed === '') continue
    try {
      const row = JSON.parse(trimmed)
      if (row !== null && typeof row === 'object' && typeof row.id === 'string') rows.push(row)
    } catch {
      /* 坏行跳过 */
    }
  }
  return rows
}

/** 整体重写建议队列。 */
function writeSuggestions(config, cwd, rows) {
  const file = suggestionsFile(config, cwd)
  const text = rows.map((row) => JSON.stringify(row)).join('\n') + (rows.length === 0 ? '' : '\n')
  withLock(dirname(file), () => atomicWrite(file, text, { createDirs: true }))
}

/** 新的建议 id。 */
function suggestId(rows) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const id = 's' + Math.random().toString(36).slice(2, 6)
    if (!rows.some((row) => row.id === id)) return id
  }
  return 's' + Date.now().toString(36)
}

/**
 * 记一条技能建议（不写技能文件）。
 * @param {object} config - 已解析配置。
 * @param {string} cwd - 会话工作目录。
 * @param {{name: string, description: string, body: string, reason?: string}} spec - 建议内容。
 * @returns {{ok: boolean, id: string, pending: number, message: string}} 结果。
 */
export function suggestSkill(config, cwd, spec) {
  const name = String(spec.name ?? '').trim()
  if (!isSkillName(name)) throw coded('E_SKILL_NAME', '技能名不合法（kebab-case）：' + name)
  if (String(spec.description ?? '').trim() === '') throw coded('E_EMPTY_DESCRIPTION', '技能描述不能为空')
  if (String(spec.body ?? '').trim() === '') throw coded('E_EMPTY_BODY', '技能正文不能为空')
  const rows = listSuggestions(config, cwd)
  if (rows.some((row) => row.status === 'pending' && row.name === name)) {
    throw coded('E_DUPLICATE', '已经有一条同名待批建议：' + name)
  }
  const id = suggestId(rows)
  const record = {
    id,
    at: new Date().toISOString(),
    kind: 'skill',
    name,
    description: String(spec.description).trim(),
    body: String(spec.body).trim(),
    reason: String(spec.reason ?? '').trim(),
    status: 'pending',
  }
  rows.push(record)
  writeSuggestions(config, cwd, rows)
  return { ok: true, id, pending: rows.filter((row) => row.status === 'pending').length, message: '已建议技能 ' + name + '（待用户批准，未写文件）' }
}

/**
 * 批准或拒绝一条建议：批准会真的写技能文件。
 * @param {object} config - 已解析配置。
 * @param {string} cwd - 会话工作目录。
 * @param {string} id - 建议 id。
 * @param {boolean} approve - true=批准写入；false=拒绝。
 * @returns {{ok: boolean, message: string}} 结果。
 */
export function decideSuggestion(config, cwd, id, approve) {
  const rows = listSuggestions(config, cwd)
  const row = rows.find((item) => item.id === id)
  if (row === undefined) throw coded('E_SUGGEST_MISSING', '建议不存在：' + String(id))
  if (row.status !== 'pending') throw coded('E_SUGGEST_DONE', '建议已经处理过：' + row.status)
  if (approve !== true) {
    row.status = 'rejected'
    row.decidedAt = new Date().toISOString()
    writeSuggestions(config, cwd, rows)
    return { ok: true, message: '已拒绝建议 ' + row.name }
  }
  const written = writeSkill(cwd, { name: row.name, description: row.description, body: row.body })
  row.status = 'approved'
  row.decidedAt = new Date().toISOString()
  writeSuggestions(config, cwd, rows)
  return { ok: true, message: written.message + '（建议 ' + row.id + ' 已批准）' }
}

/**
 * 统一的动作分派（工具与 HTTP 共用）。
 * @param {object} config - 已解析配置。
 * @param {string} cwd - 会话工作目录。
 * @param {string} action - 动作。
 * @param {object} [input] - 参数。
 * @returns {object} 结果。
 */
export function runSkillAction(config, cwd, action, input = {}) {
  try {
    if (action === 'list') {
      const rows = listSkills(cwd)
      const pending = listSuggestions(config, cwd).filter((row) => row.status === 'pending')
      const lines = rows.map((row) => '- ' + row.name + '：' + (row.description === '' ? '（无描述）' : row.description))
      return {
        ok: true,
        count: rows.length,
        pending: pending.length,
        skills: rows,
        suggestions: pending,
        message:
          '技能 ' + rows.length + ' 个（' + skillRoot(cwd) + '）' +
          (pending.length === 0 ? '，没有待批建议' : '，待批建议 ' + pending.length + ' 条') +
          (lines.length === 0 ? '\n（还没有技能，可用 create 新建）' : '\n' + lines.join('\n')),
      }
    }
    if (action === 'read') {
      const skill = readSkill(cwd, input.name)
      return { ok: true, name: skill.name, path: skill.path, count: 1, text: skill.text, message: '已读技能 ' + skill.name }
    }
    if (action === 'create' || action === 'update') {
      return { ...writeSkill(cwd, input), name: String(input.name ?? '').trim() }
    }
    if (action === 'delete') return deleteSkill(cwd, input.name)
    if (action === 'suggest') return suggestSkill(config, cwd, input)
    if (action === 'suggestions') {
      const rows = listSuggestions(config, cwd)
      const pending = rows.filter((row) => row.status === 'pending')
      const lines = pending.map((row) => '- ' + row.id + '｜' + row.name + '：' + row.description + (row.reason === '' ? '' : '（理由：' + row.reason + '）'))
      return {
        ok: true,
        count: rows.length,
        pending: pending.length,
        suggestions: rows,
        message: '建议 ' + rows.length + ' 条（待批 ' + pending.length + '）' + (lines.length === 0 ? '' : '\n' + lines.join('\n')),
      }
    }
    if (action === 'approve') return decideSuggestion(config, cwd, input.id, true)
    if (action === 'reject') return decideSuggestion(config, cwd, input.id, false)
    return { ok: false, error: '未知动作 "' + String(action) + '"（可用 list/read/create/update/delete/suggest/suggestions/approve/reject）' }
  } catch (error) {
    return { ok: false, error: (error.code === undefined ? '' : '[' + error.code + '] ') + (error instanceof Error ? error.message : String(error)) }
  }
}

/**
 * 构造 skill_manage 工具定义。
 * @param {object} config - 已解析配置。
 * @returns {object} 工具定义。
 */
export function skillTool(config) {
  return {
    name: 'skill_manage',
    description:
      '管理本项目的技能（<cwd>/.dsh/skills/<名字>/SKILL.md，工具描述与用法写进 frontmatter 的 description 和正文）。' +
      'list 列已有技能与待批建议；read 读一个；create/update 写；delete 删。' +
      'suggest 把「你想新建的技能」记进 MEM/SUGGESTIONS.jsonl 等用户批准（不直接写文件）；approve/reject 处理建议。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: { type: 'string', enum: ['list', 'read', 'create', 'update', 'delete', 'suggest', 'suggestions', 'approve', 'reject'], description: 'list 列表；read 读；create/update 写；delete 删；suggest 存建议；suggestions 列建议；approve/reject 处理建议。' },
        name: { type: 'string', description: '技能名（kebab-case，如 pdf-tools）。' },
        description: { type: 'string', description: '一句话说明这个技能什么时候用（发现目录靠它路由）。' },
        body: { type: 'string', description: '技能正文（Markdown，不含 frontmatter）。' },
        reason: { type: 'string', description: 'suggest 时写给用户看的理由（为什么值得加这个技能）。' },
        id: { type: 'string', description: 'approve/reject 用的建议 id（suggestions 会给出）。' },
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
          name: { type: 'string' },
          count: { type: 'number' },
          pending: { type: 'number' },
        },
      },
    },
    execute: async (args, exec) => {
      const cwd = typeof args?.cwd === 'string' && args.cwd.trim() !== '' ? args.cwd : exec?.agent?.session?.header?.cwd
      return runSkillAction(config, cwd, args?.action, args ?? {})
    },
  }
}
