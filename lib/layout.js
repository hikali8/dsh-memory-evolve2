/**
 * dsh-memory-evolve2 — 记忆文件布局（唯一的事实来源）。
 *
 * 一次会话只认这张表：文件放哪、写法是什么、要不要盖时间戳、
 * 是注入全文还是只注入名字、每类文件最多几个。别处不许再写死文件名。
 * @module dsh-memory-evolve2/layout
 */

/** 书写方式（format）。注入时按这三档明示给模型。 */
export const FORMAT = {
  /** 时间戳列表：每条以 [YYYY-MM-DD] 或 [YYYY-MM-DD HH:MM] 开头，条目之间用 § 分隔。 */
  TIMESTAMP: 'timestamp',
  /** 有序列表：每条是一个 1. 2. 3. 顶格列表项。 */
  ORDERED: 'ordered',
  /** 无序列表：每条是一个 - 顶格列表项。 */
  UNORDERED: 'unordered',
}

/** 全部写法。 */
export const FORMATS = [FORMAT.TIMESTAMP, FORMAT.ORDERED, FORMAT.UNORDERED]

/** 注入时用的英文写法名（他指定的措辞）。 */
export const FORMAT_LABEL = {
  timestamp: 'Timestamp list',
  ordered: 'Ordered list',
  unordered: 'Unordered list',
}

/**
 * 数量上限（按层合计，超出只告警、不丢文件）。
 * 归档的额度比注入大：每个注入文件都可能有一个 *-archive.md 版本落在归档里。
 */
export const CAPS = {
  /** 注入全文的文件合计上限（本项目 + 全局）。 */
  injected: 8,
  /** 归档文件合计上限（本项目 + 全局，含各注入文件的归档版本）。 */
  archive: 13,
}

/**
 * 记忆轨定义。
 * dir: workspace = 会话 cwd 下 MEM/；global = <DSH_HOME>/memory/global_mem/。
 * sub: 子目录（'' 表示根）。
 * inject: 'full' 全文注入；'name' 只把名字与读取方式注入；'none' 不注入。
 */
export const TRACKS = {
  priorities: { dir: 'workspace', sub: '', file: 'PRIORITIES.md', format: FORMAT.ORDERED, stamp: 'off', inject: 'full', title: '优先级与规则' },
  scenario: { dir: 'workspace', sub: '', file: 'SCENARIO.md', format: FORMAT.TIMESTAMP, stamp: 'date', inject: 'full', title: '偏好与背景' },
  motivation: { dir: 'workspace', sub: '', file: 'MOTIVATION.md', format: FORMAT.TIMESTAMP, stamp: 'date', inject: 'full', title: '动机与目标' },
  todo: { dir: 'workspace', sub: '', file: 'TODO.md', format: FORMAT.TIMESTAMP, stamp: 'date', inject: 'full', title: '待办' },
  key: { dir: 'workspace', sub: '', file: 'KEY_NOTE.md', format: FORMAT.TIMESTAMP, stamp: 'date', inject: 'full', title: '项目关键记忆' },
  user: { dir: 'workspace', sub: 'archive', file: 'USER_PROFILE.md', format: FORMAT.TIMESTAMP, stamp: 'date', inject: 'name', title: '用户档案（归档）' },
  criterion: { dir: 'workspace', sub: 'archive', file: 'CRITERION.md', format: FORMAT.TIMESTAMP, stamp: 'date', inject: 'name', title: '关键判据（归档）' },
  daily: { dir: 'workspace', sub: 'archive/daily', file: '', format: FORMAT.TIMESTAMP, stamp: 'time', inject: 'none', title: '每日日志（归档）' },
  memory: { dir: 'global', sub: '', file: 'MEMORY.md', format: FORMAT.TIMESTAMP, stamp: 'date', inject: 'full', title: '全局记忆' },
  globalUser: { dir: 'global', sub: '', file: 'USER.md', format: FORMAT.TIMESTAMP, stamp: 'date', inject: 'full', title: '全局用户档案' },
}

/** 轨名别名（旧的 target 名继续认）。 */
const ALIASES = { key_note: 'key', keynote: 'key', keyNote: 'key', usr: 'user', globaluser: 'globalUser' }

/** 归档文件命名：KEY_NOTE.md -> KEY_NOTE-archive.md。 */
export function archiveNameOf(fileName) {
  return String(fileName).replace(/\.md$/i, '') + '-archive.md'
}

/**
 * 轨名归一化。
 * @param {string} name - 原始轨名。
 * @returns {string|undefined} 规范轨名。
 */
export function trackName(name) {
  const raw = String(name === undefined || name === null ? '' : name).trim()
  if (raw === '') return undefined
  if (TRACKS[raw] !== undefined) return raw
  const lower = raw.toLowerCase()
  for (const key of Object.keys(TRACKS)) {
    if (key.toLowerCase() === lower) return key
  }
  return ALIASES[raw] ?? ALIASES[lower]
}

/** 轨是否写入前要用户确认（只有注入全文的轨需要）。 */
export function needsConfirm(trackNameValue) {
  const def = TRACKS[trackNameValue]
  return def !== undefined && def.inject === 'full'
}
