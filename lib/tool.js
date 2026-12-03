/**
 * dsh-memory-evolve2 — memory 工具。
 * @module dsh-memory-evolve2/tool
 */
import { archiveEntry, restoreEntry } from './archive.js'
import { TRACKS, trackName } from './layout.js'
import { scanMemory } from './paths.js'
import { enqueue, listPending } from './pending.js'

/** 工具参数里出现的动作。 */
const ACTIONS = ['add', 'list', 'replace', 'remove', 'archive', 'restore', 'expand', 'files']

/** 记忆轨枚举（写进 schema，模型看得见）。 */
const TRACK_ENUM = Object.keys(TRACKS)

/** 批量写入允许的轨（只有流水轨）。 */
const BATCH_TRACKS = ['daily']

/**
 * 构造 memory 工具定义。
 * @param {object} ctx - cordis 上下文。
 * @param {object} config - 已解析配置。
 * @param {object} store - 主轨存储。
 * @param {object} archive - 归档存储。
 * @returns {object} 工具定义。
 */
export function memoryTool(ctx, config, store, archive) {
  return {
    name: config.toolName,
    description:
      '读写分层记忆。记忆随工作区走：本项目在 <cwd>/MEM/（PRIORITIES.md / SCENARIO.md / MOTIVATION.md / TODO.md / KEY_NOTE.md 注入；archive/ 下的 USER_PROFILE.md、CRITERION.md 只注入名字；日志按天进 archive/daily/；daily/ 不注入），' +
      '全局层在 <DSH_HOME>/memory/global_mem/（MEMORY.md、USER.md 注入）。往注入全文的文件里 add 会先进待确认队列，用户确认后才落盘。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: {
          type: 'string',
          enum: ACTIONS,
          description: 'add 追加；list 查询；replace 整条替换；remove 删除；archive 移入归档；restore 从归档移回；expand 取整条全文；files 列当前注入与归档文件及其写法。',
        },
        target: {
          type: 'string',
          enum: TRACK_ENUM,
          description: 'key=项目关键记忆 KEY_NOTE.md；priorities=优先级与规则；scenario=偏好与背景；motivation=动机与目标；todo=待办；user=用户档案（归档）；criterion=关键判据（归档）；daily=每日日志（归档，按天一个文件）；memory=全局记忆；globalUser=全局用户档案。',
        },
        content: { type: 'string', description: 'add/replace 的条目正文（不要自带时间戳）。' },
        entries: {
          type: 'array',
          description: '批量追加（仅 daily）：每项 { target, content }。',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              target: { type: 'string', enum: BATCH_TRACKS },
              content: { type: 'string' },
            },
            required: ['target', 'content'],
          },
        },
        match: { type: 'string', description: 'replace/remove/archive/restore/expand 用来唯一指认一条的片段（须唯一命中）。' },
        filter: { type: 'string', description: 'list 的关键词过滤（大小写不敏感的子串）。' },
        since: { type: 'string', description: 'list 的起始日期 YYYY-MM-DD（daily 支持跨天）。' },
        until: { type: 'string', description: 'list 的结束日期 YYYY-MM-DD。' },
        limit: { type: 'number', description: 'list 返回条数上限。' },
        recent: { type: 'boolean', description: 'list 按最新在前排序。' },
        archived: { type: 'boolean', description: 'list 时改查归档文件。' },
        date: { type: 'string', description: 'daily 轨的日期 YYYY-MM-DD（默认今天）。' },
      },
      required: ['action'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean' },
          message: { type: 'string' },
          target: { type: 'string' },
          rel: { type: 'string' },
          count: { type: 'number' },
          total: { type: 'number' },
          duplicate: { type: 'boolean' },
          partial: { type: 'boolean' },
          queued: { type: 'boolean' },
          pending: { type: 'number' },
          format: { type: 'string' },
          entries: { type: 'array', items: { type: 'string' } },
        },
        required: ['ok', 'message'],
      },
      render: (_args, value) => [{ type: 'text', text: renderResult(value) }],
    },
    async execute(args, exec) {
      const cwd = exec?.agent?.session?.header?.cwd
      const spec = { target: args.target, cwd, date: args.date }
      try {
        return pick(await run(args, spec, cwd))
      } catch (error) {
        return pick({
          ok: false,
          target: args.target,
          message: (error.code ? '[' + error.code + '] ' : '') + (error.message ?? String(error)),
        })
      }
    },
  }

  async function run(args, spec, cwd) {
    const action = args.action
    if (action === 'add') return runAdd(args, spec, cwd)
    if (action === 'list') return runList(args, spec)
    if (action === 'files') return runFiles(cwd)
    if (action === 'replace') return { target: spec.target, ...store.replace(spec, args.match, args.content) }
    if (action === 'remove') return { target: spec.target, ...store.remove(spec, args.match) }
    if (action === 'archive') return { target: spec.target, ...archiveEntry(store, archive, spec, args.match) }
    if (action === 'restore') return { target: spec.target, ...restoreEntry(store, archive, spec, args.match) }
    if (action === 'expand') {
      const peeked = store.peek(spec, args.match)
      return { ok: true, target: spec.target, rel: peeked.rel, count: 1, format: peeked.format, entries: [peeked.entry], message: '整条原文（' + peeked.rel + '）' }
    }
    return { ok: false, target: spec.target, message: '[E_ACTION_INVALID] 未知动作 "' + String(action) + '"' }
  }

  function runAdd(args, spec, cwd) {
    if (Array.isArray(args.entries) && args.entries.length > 0) {
      const parts = []
      for (const item of args.entries) {
        const track = trackName(item?.target)
        if (track === undefined || !BATCH_TRACKS.includes(track)) {
          parts.push(String(item?.target) + '=不支持（批量只允许 daily）')
          continue
        }
        try {
          const result = store.add({ ...spec, target: track }, item?.content)
          parts.push(track + '=' + (result.duplicate ? '重复未写' : '已写 ' + result.count + ' 条'))
        } catch (error) {
          parts.push(track + '=失败 ' + (error.code ?? '') + ' ' + (error.message ?? ''))
        }
      }
      const ok = parts.every((part) => !part.includes('失败') && !part.includes('不支持'))
      return { ok, target: 'daily', message: '批量写入 ' + parts.length + ' 项：' + parts.join('；') }
    }
    const track = trackName(args.target)
    if (track === undefined) {
      return { ok: false, message: '[E_TRACK_INVALID] 无效的记忆轨 "' + String(args.target) + '"（可用：' + TRACK_ENUM.join(' / ') + '）' }
    }
    const loc = store.locate({ ...spec, target: track })
    if (shouldConfirm(loc)) {
      const result = enqueue(config, cwd, loc, [args.content])
      return {
        ok: true,
        queued: true,
        pending: result.pending,
        target: track,
        rel: loc.rel,
        format: loc.format,
        message: '已加入待确认队列（' + loc.rel + '，' + result.pending + ' 个文件待确认）。用户在记忆面板点「确认」后才落盘；未确认前不注入。',
      }
    }
    const result = store.add({ ...spec, target: track }, args.content)
    return { ...result, target: track, format: loc.format }
  }

  function shouldConfirm(loc) {
    const mode = config.confirmBeforeWrite
    if (mode === 'off') return false
    if (mode === 'all') return true
    return loc.inject === 'full'
  }

  function runList(args, spec) {
    const track = trackName(args.target)
    const loc = store.locate({ ...spec, target: track })
    if (args.archived === true) {
      const rows = archive.entriesOf({ ...spec, target: track })
      const filtered = filterRows(rows.map((text) => ({ date: null, text })), args)
      const archiveLoc = archive.locate({ ...spec, target: track })
      return {
        ok: true,
        target: track,
        rel: archiveLoc.rel,
        count: filtered.length,
        entries: filtered.map(formatRow),
        message: '归档 ' + archiveLoc.rel + ' 命中 ' + filtered.length + ' 条（共 ' + rows.length + ' 条）',
      }
    }
    const rows = filterRows(store.list({ ...spec, target: track }, { since: args.since, until: args.until }), args)
    return {
      ok: true,
      target: track,
      rel: loc.rel,
      count: rows.length,
      format: loc.format,
      entries: rows.map(formatRow),
      message: loc.rel + ' 命中 ' + rows.length + ' 条',
    }
  }

  function runFiles(cwd) {
    const scan = scanMemory(config, cwd)
    const lines = []
    lines.push('注入全文：')
    for (const row of scan.injected) lines.push('  ' + row.rel + '（' + row.format + '，' + row.title + '）')
    if (scan.archive.length > 0) {
      lines.push('只注入名字（归档）：')
      for (const row of scan.archive) lines.push('  ' + row.rel + '（' + row.format + '，' + row.title + '）')
    }
    const pendingInfo = listPending(config, cwd)
    if (pendingInfo.count > 0) lines.push('待确认：' + pendingInfo.count + ' 个文件 / ' + pendingInfo.items + ' 条（未落盘、未注入）')
    for (const row of scan.problems) lines.push('告警：' + row.message)
    return {
      ok: true,
      count: scan.injected.length,
      message: '当前记忆文件（' + scan.injected.length + ' 个注入 / ' + scan.archive.length + ' 个归档）',
      entries: lines,
    }
  }
}

/**
 * 构造 memory_suggest 工具定义：只入队、不落盘。
 *
 * 与 memory add 的区别只有一点：add 对「只注入名字」的归档轨会直接写文件，
 * suggest 一律进待确认队列——用在「先让人过目」的场合（agent 自荐记忆）。
 * @param {object} config - 已解析配置。
 * @param {object} store - 主轨存储。
 * @returns {object} 工具定义。
 */
export function memorySuggestTool(config, store) {
  return {
    name: 'memory_suggest',
    description:
      '把想写进记忆的内容放进待确认队列，等用户在记忆面板点「确认」才落盘。' +
      '目标文件是注入全文还是一份归档，一律先入队——适合 agent 自荐记忆、或写入前需要用户过目的内容。' +
      '内容不要自带时间戳（落盘时按目标文件的写法盖戳）。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        target: { type: 'string', enum: TRACK_ENUM, description: '要写进哪条记忆轨（与 memory 的 target 相同）。' },
        content: { type: 'string', description: '建议写入的条目正文。' },
        reason: { type: 'string', description: '为什么值得记下来（给用户在确认区看，不落盘）。' },
        cwd: { type: 'string', description: '显式指定工作目录（缺省取会话工作目录）。' },
      },
      required: ['target', 'content'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean' },
          message: { type: 'string' },
          target: { type: 'string' },
          rel: { type: 'string' },
          queued: { type: 'boolean' },
          pending: { type: 'number' },
        },
        required: ['ok', 'message'],
      },
    },
    execute: async (args, exec) => {
      const cwd = typeof args?.cwd === 'string' && args.cwd.trim() !== '' ? args.cwd : exec?.agent?.session?.header?.cwd
      const track = trackName(args?.target)
      if (track === undefined) {
        return { ok: false, message: '[E_TRACK_INVALID] 无效的记忆轨 "' + String(args?.target) + '"（可用：' + TRACK_ENUM.join(' / ') + '）' }
      }
      try {
        const loc = store.locate({ target: track, cwd })
        const result = enqueue(config, cwd, loc, [args?.content])
        const reason = String(args?.reason ?? '').trim()
        return {
          ok: true,
          queued: true,
          pending: result.pending,
          target: track,
          rel: loc.rel,
          message: '已放进待确认队列（' + loc.rel + '，共 ' + result.pending + ' 个文件待确认）' + (reason === '' ? '' : '：' + reason) + '。用户在记忆面板点「确认」后才落盘。',
        }
      } catch (error) {
        return { ok: false, message: (error.code ? '[' + error.code + '] ' : '') + (error.message ?? String(error)) }
      }
    },
  }
}

/**
 * 只回传 output.schema 里声明过的键（schema 是 additionalProperties: false）。
 * @param {object} value - 原始结果。
 * @returns {object} 可回传的结果。
 */
const RESULT_KEYS = ['ok', 'message', 'target', 'rel', 'count', 'total', 'duplicate', 'partial', 'queued', 'pending', 'format', 'entries']

function pick(value) {
  const out = {}
  for (const key of RESULT_KEYS) {
    if (value !== null && value !== undefined && value[key] !== undefined) out[key] = value[key]
  }
  if (out.ok === undefined) out.ok = false
  if (out.message === undefined) out.message = ''
  return out
}

function filterRows(rows, args) {
  let out = rows
  if (args.filter !== undefined && String(args.filter).trim() !== '') {
    const needle = String(args.filter).toLowerCase()
    out = out.filter((row) => String(row.text).toLowerCase().includes(needle))
  }
  if (args.recent === true) out = [...out].reverse()
  if (Number.isInteger(args.limit) && args.limit > 0) out = out.slice(0, args.limit)
  return out
}

function formatRow(row) {
  return row.date === null || row.date === undefined ? String(row.text) : '[' + row.date + '] ' + String(row.text)
}

function renderResult(value) {
  const lines = [String(value?.message ?? '')]
  if (Array.isArray(value?.entries) && value.entries.length > 0) {
    for (const entry of value.entries) lines.push('- ' + String(entry).replace(/\n/g, '\n  '))
  }
  return lines.join('\n')
}
