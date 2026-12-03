/**
 * dsh-memory-evolve2 — 路径层：唯一的「文件放哪 / 注不注入」判定处。
 *
 * 硬规则：
 *   1. 工作区路径一律 resolve(会话 cwd, workspaceDir)，零绝对路径字面量；
 *   2. 文件名只从 layout.js 的 TRACKS 取，这里不出现第二个真名；
 *   3. 注入与否由轨定义决定（full / name / none），单文件可用配置覆盖。
 * @module dsh-memory-evolve2/paths
 */
import { existsSync, readdirSync, statSync } from 'node:fs'
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { readText } from './entries.js'
import { resolveFormat } from './format.js'
import { CAPS, FORMATS, TRACKS, archiveNameOf, trackName } from './layout.js'

/** 位置分类：决定默认是否注入。 */
export const AREA = {
  GLOBAL_ROOT: 'global-root',
  GLOBAL_ARCHIVE: 'global-archive',
  WORKSPACE_ROOT: 'workspace-root',
  WORKSPACE_ARCHIVE: 'workspace-archive',
  WORKSPACE_DAILY: 'workspace-daily',
}

/** 轨全集（规范名）。 */
export const TRACK_NAMES = Object.keys(TRACKS)

/** 日期文件名 YYYY-MM-DD.md */
const DAY_FILE_RE = /^\d{4}-\d{2}-\d{2}\.md$/

/** 工作区记忆根（绝对路径）。 */
export function workspaceRoot(config, cwd) {
  if (typeof cwd !== 'string' || cwd === '') return undefined
  return resolve(cwd, config.workspaceDir)
}

/** 全局层根（绝对路径，配置已解析）。 */
export function globalRoot(config) {
  return config.globalDir
}

/** 反斜杠转正斜杠。 */
export function toPosix(path) {
  return String(path).split(sep).join('/')
}

/** 今日日期戳 YYYY-MM-DD。 */
export function todayStamp(now = new Date()) {
  const mm = String(now.getMonth() + 1).padStart(2, '0')
  const dd = String(now.getDate()).padStart(2, '0')
  return String(now.getFullYear()) + '-' + mm + '-' + dd
}

/** 规则键：工作区相对 cwd；全局层以 global_mem/ 开头。 */
export function ruleKeyOf(config, file, cwd) {
  const abs = resolve(String(file))
  const g = globalRoot(config)
  if (abs === g || abs.startsWith(g + sep)) return 'global_mem/' + toPosix(relative(g, abs))
  const base = cwd === undefined ? process.cwd() : resolve(cwd)
  return toPosix(relative(base, abs))
}

/** 判定一个文件属于哪个位置分类。 */
export function areaOf(config, file, cwd) {
  const abs = resolve(String(file))
  const g = globalRoot(config)
  const ws = workspaceRoot(config, cwd)
  if (abs === g || abs.startsWith(g + sep)) {
    return toPosix(relative(g, abs)).startsWith('archive/') ? AREA.GLOBAL_ARCHIVE : AREA.GLOBAL_ROOT
  }
  if (ws === undefined) return AREA.WORKSPACE_ROOT
  const rel = toPosix(relative(ws, abs))
  if (rel.startsWith('archive/')) return AREA.WORKSPACE_ARCHIVE
  if (rel.startsWith('daily/')) return AREA.WORKSPACE_DAILY
  return AREA.WORKSPACE_ROOT
}

/** 位置默认是否注入全文。 */
export function defaultInjectable(area) {
  return area === AREA.GLOBAL_ROOT || area === AREA.WORKSPACE_ROOT
}

/**
 * 段标题：让人一眼看出这段来自哪个文件。
 * @param {object} config - 配置。
 * @param {string} file - 绝对路径。
 * @param {string} [cwd] - 会话工作目录。
 * @returns {{rel: string, title: string}}
 */
export function describeFile(config, file, cwd) {
  const rel = ruleKeyOf(config, file, cwd)
  const lower = rel.toLowerCase()
  for (const [name, def] of Object.entries(TRACKS)) {
    if (def.file === '') continue
    const prefix = def.dir === 'global' ? 'global_mem/' : toPosix(config.workspaceDir) + '/'
    const expected = (prefix + (def.sub === '' ? '' : def.sub + '/') + def.file).toLowerCase()
    if (lower === expected) return { rel, title: def.title }
    if (def.inject === 'full' && lower === (prefix + 'archive/' + archiveNameOf(def.file)).toLowerCase()) {
      continue
    }
  }
  return { rel, title: TITLES[lower] ?? basename(rel).replace(/\.md$/i, '') }
}

/**
 * 不在轨表里、但值得给人一个好名字的文件（键是归一化后的相对路径）。
 * 待办清单与日志是 dtodo 写的，文件名对人不友好，面板里要能一眼认出。
 */
const TITLES = {
  'mem/archive/todo.md': '待办清单（本项目）',
  'global_mem/todo-life.md': '待办清单（生活）',
  'global_mem/todo-work.md': '待办清单（工作）',
}

/**
 * 一条轨的落点。
 * @param {object} config - 配置。
 * @param {object} spec - { target, cwd?, date? }
 * @returns {object} 落点与元数据。
 */
export function trackLocation(config, spec = {}) {
  const name = trackName(spec.target)
  if (name === undefined) {
    throw coded('E_TRACK_INVALID', 'dsh-memory-evolve2: 无效的记忆轨 "' + String(spec.target) + '"（可用：' + TRACK_NAMES.join(' / ') + '）')
  }
  const def = TRACKS[name]
  const isGlobal = def.dir === 'global'
  const root = isGlobal ? globalRoot(config) : workspaceRoot(config, spec.cwd)
  if (root === undefined) {
    throw coded('E_NO_CWD', 'dsh-memory-evolve2: 无法定位记忆轨 "' + name + '"（需要有效的会话工作目录）')
  }
  let file
  if (name === 'daily') {
    const day = spec.date === undefined || spec.date === null || spec.date === '' ? todayStamp() : String(spec.date)
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw coded('E_DATE_INVALID', 'dsh-memory-evolve2: 日期必须是 YYYY-MM-DD')
    file = join(root, def.sub, day + '.md')
  } else {
    file = def.sub === '' ? join(root, def.file) : join(root, def.sub, def.file)
  }
  const meta = describeFile(config, file, spec.cwd)
  return {
    track: name,
    file,
    rel: meta.rel,
    title: meta.title,
    area: areaOf(config, file, spec.cwd),
    scope: isGlobal ? 'global' : 'workspace',
    format: def.format,
    stamp: def.stamp,
    inject: def.inject,
  }
}

/**
 * 一条轨的归档文件落点。
 * @param {object} config - 配置。
 * @param {object} spec - { target, cwd? }
 * @returns {object} 归档落点与元数据。
 */
export function archiveLocation(config, spec = {}) {
  const name = trackName(spec.target)
  if (name === undefined) throw coded('E_TRACK_INVALID', 'dsh-memory-evolve2: 无效的记忆轨')
  if (name === 'daily') {
    throw coded('E_TRACK_NOT_ARCHIVABLE', 'dsh-memory-evolve2: 记忆轨 "' + name + '" 本身就是归档，不支持再归档')
  }
  const def = TRACKS[name]
  const isGlobal = def.dir === 'global'
  const root = isGlobal ? globalRoot(config) : workspaceRoot(config, spec.cwd)
  if (root === undefined) throw coded('E_NO_CWD', 'dsh-memory-evolve2: 归档需要有效的会话工作目录')
  const file = join(root, 'archive', archiveNameOf(def.file))
  const meta = describeFile(config, file, spec.cwd)
  return {
    track: name,
    file,
    rel: meta.rel,
    title: meta.title + '归档',
    area: isGlobal ? AREA.GLOBAL_ARCHIVE : AREA.WORKSPACE_ARCHIVE,
    scope: isGlobal ? 'global' : 'workspace',
    format: def.format,
    stamp: def.stamp,
    inject: 'none',
  }
}

/**
 * 规则键还原成磁盘上的真实路径（大小写不敏感逐级匹配，拿回真实文件名）。
 * @param {object} config - 配置。
 * @param {string} key - 已小写的规则键。
 * @param {string} cwd - 会话工作目录。
 * @returns {string[]} 候选绝对路径。
 */
export function resolveRuleKey(config, key, cwd) {
  const isGlobal = key.startsWith('global_mem/')
  const root = isGlobal ? globalRoot(config) : cwd === undefined ? undefined : resolve(cwd)
  if (root === undefined) return []
  const parts = (isGlobal ? key.slice('global_mem/'.length) : key).split('/').filter(Boolean)
  let current = root
  for (const part of parts) {
    let names
    try {
      names = readdirSync(current)
    } catch {
      return []
    }
    const hit = names.find((name) => name.toLowerCase() === part)
    if (hit === undefined) return []
    current = join(current, hit)
  }
  return current.toLowerCase().endsWith('.md') ? [current] : []
}

/**
 * 读出注入集合与告警。
 *
 * injected：根下的 .md（全文注入）；archive：archive/ 下的 .md（只注入名字）；
 * daily/ 不进任何一栏。数量上限只告警不丢文件。
 * @param {object} config - 配置。
 * @param {string} [cwd] - 会话工作目录。
 * @returns {{injected: Array<object>, archive: Array<object>, problems: Array<object>}}
 */
export function scanMemory(config, cwd) {
  const rules = config.injectionRules ?? {}
  const problems = []
  const seen = new Set()
  const build = (file, area, fallbackFormat) => {
    const key = resolve(file).toLowerCase()
    if (seen.has(key)) return undefined
    let text = ''
    try {
      text = readText(file)
    } catch {
      text = ''
    }
    const resolved = resolveFormat(text, fallbackFormat)
    const meta = describeFile(config, file, cwd)
    const rule = rules[ruleKeyOf(config, file, cwd).toLowerCase()]
    const inject = rule === undefined ? (area === AREA.GLOBAL_ROOT || area === AREA.WORKSPACE_ROOT ? 'full' : 'name') : rule === true ? 'full' : 'none'
    seen.add(key)
    return { file: resolve(file), rel: meta.rel, title: meta.title, area, format: resolved.format, stamp: resolved.stamp, declared: resolved.declared, inject, source: rule === undefined ? 'default' : 'rule' }
  }

  const injected = []
  const archive = []
  const collect = (dir, area) => {
    for (const name of listMarkdown(dir)) {
      const row = build(join(dir, name), area, undefined)
      if (row === undefined) continue
      if (row.inject === 'full') injected.push(row)
      else if (row.inject === 'name') archive.push(row)
    }
  }

  const g = globalRoot(config)
  collect(g, AREA.GLOBAL_ROOT)
  collect(join(g, 'archive'), AREA.GLOBAL_ARCHIVE)
  const ws = workspaceRoot(config, cwd)
  if (ws !== undefined) {
    collect(ws, AREA.WORKSPACE_ROOT)
    collect(join(ws, 'archive'), AREA.WORKSPACE_ARCHIVE)
  }

  // 规则强制打开的文件
  for (const [key, value] of Object.entries(rules)) {
    if (value !== true) continue
    for (const file of resolveRuleKey(config, key, cwd)) {
      if (!existsSync(file)) continue
      const row = build(file, areaOf(config, file, cwd), undefined)
      if (row !== undefined && row.inject === 'full' && !injected.includes(row)) injected.push(row)
    }
  }

  // 上限按层合计算：注入 / 归档各一条额度，不分区
  const buckets = [
    { name: 'injected', rows: injected },
    { name: 'archive', rows: archive },
  ]
  for (const bucket of buckets) {
    if (bucket.rows.length > CAPS[bucket.name]) {
      problems.push({
        kind: 'cap',
        bucket: bucket.name,
        count: bucket.rows.length,
        cap: CAPS[bucket.name],
        message: '记忆文件数量超过上限：' + bucketLabel(bucket.name) + ' ' + bucket.rows.length + ' 个（上限 ' + CAPS[bucket.name] + '）——请合并或删减',
      })
    }
  }
  return { injected: orderForInjection(injected, config), archive: archive.sort(byRel), problems }
}

function bucketLabel(name) {
  const table = {
    injected: '注入全文的记忆文件（本项目 + 全局）',
    archive: '归档记忆文件（本项目 + 全局）',
  }
  return table[name] ?? name
}

function byRel(a, b) {
  return a.rel.toLowerCase() < b.rel.toLowerCase() ? -1 : a.rel.toLowerCase() > b.rel.toLowerCase() ? 1 : 0
}

/**
 * 注入顺序：全局记忆 → 全局用户 → 其余全局 → 本项目固定五轨 → 其余本项目。
 */
function orderForInjection(rows, config) {
  const wsPrefix = toPosix(config.workspaceDir).toLowerCase() + '/'
  const rank = (row) => {
    const lower = row.rel.toLowerCase()
    if (row.area === AREA.GLOBAL_ROOT) {
      if (lower === 'global_mem/memory.md') return [0, '']
      if (lower === 'global_mem/user.md') return [1, '']
      return [2, lower]
    }
    const fixed = ['priorities.md', 'scenario.md', 'motivation.md', 'todo.md', 'key_note.md']
    const name = lower.startsWith(wsPrefix) ? lower.slice(wsPrefix.length) : lower
    const at = fixed.indexOf(name)
    if (at >= 0) return [3, String(at).padStart(2, '0')]
    return [4, lower]
  }
  return [...rows].sort((a, b) => {
    const ra = rank(a)
    const rb = rank(b)
    if (ra[0] !== rb[0]) return ra[0] - rb[0]
    return ra[1] < rb[1] ? -1 : ra[1] > rb[1] ? 1 : 0
  })
}

/** 列出目录下一层的 .md 文件名（跳过隐藏文件、非文件、非 .md）。 */
export function listMarkdown(dir) {
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return []
  }
  return entries
    .filter((entry) => entry.isFile() && !entry.name.startsWith('.') && /\.md$/i.test(entry.name))
    .map((entry) => entry.name)
    .sort()
}

/** 列出 daily/ 下的日期文件（升序）。 */
export function listDailyFiles(dir) {
  let names
  try {
    names = readdirSync(dir)
  } catch {
    return []
  }
  return names.filter((name) => DAY_FILE_RE.test(name)).sort()
}

/** 目录是否存在且为目录。 */
export function isDirectory(path) {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

/** 文件是否存在且为文件。 */
export function isFile(path) {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}

/** 是否为绝对路径（测试断言用）。 */
export function isAbsolutePath(path) {
  return isAbsolute(String(path))
}

/** 带机器可读码的错误。 */
export function coded(code, message) {
  const error = new Error(message)
  error.code = code
  return error
}
