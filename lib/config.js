/**
 * dsh-memory-evolve2 — 配置解析（唯一入口，未知键直接报错，防止拼错静默失效）。
 * 零运行时依赖。
 * @module dsh-memory-evolve2/config
 */
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'

/** 全部可配置项及其默认值。 */
export const DEFAULTS = {
  /** 记忆工具名。接管原名 memory（原插件已禁用）。 */
  toolName: 'memory',
  /** 工作区记忆根：相对会话 cwd 解析，**不许写成绝对路径**。 */
  workspaceDir: 'MEM',
  /** 全局层根；null → <DSH_HOME>/memory/global_mem。 */
  globalDir: null,
  /** 注入总开关。 */
  injectMemory: true,
  /** 系统提示段顺序。 */
  snapshotOrder: 500,
  /** 单文件注入覆盖：{ 'MEM/KEY.md': false, 'global_mem/archive/OLD.md': true }。 */
  injectionRules: {},
  /** 是否注入会话 ID 段。 */
  injectSessionId: true,
  /** 写入时是否盖 [YYYY-MM-DD] 时间前缀。 */
  entryDatePrefix: true,
  /**
   * 写入前要不要用户确认：injected＝只拦注入全文的轨（默认）；
   * all＝全部拦；off＝全部直接落盘。
   */
  confirmBeforeWrite: 'injected',
  /** 首次写入时是否自动建目录。 */
  createDirs: true,
  /**
   * 渐进披露：注入时每条记忆最多留几个字（0=不截断，原样注入）。
   * 开了以后条目尾部用省略号收口，并多一行静态提示告诉模型怎么取全文。
   */
  snapshotEntryChars: 0,
  /**
   * 摘要注入：'off'（默认，全文注入）｜'summary'（每条只给 [mem-id] + 首行，要全文用 memory expand）。
   * 与 snapshotEntryChars 的区别是它给 id、并直接砍到首行——条目很多时体积小一个量级。
   */
  keyProgressiveDisclosure: 'off',
  /**
   * 允许 de_session create 真开新会话：默认 false（会真开一个会话、真花 token，
   * 且新会话会出现在宿主的会话列表里——这种副作用必须由用户显式打开）。
   */
  allowSessionCreate: false,
  /** 允许 dadvisor deliver 把建议投进当前会话：默认 false（投递会打断模型思路）。 */
  allowAdvisorDeliver: false,
}

/** DSH 主目录：DSH_HOME 优先，否则 ~/.dsh。**不要硬编码任何机器路径。** */
export function dshHome() {
  const env = process.env.DSH_HOME
  return env !== undefined && String(env).trim() !== '' ? String(env) : join(homedir(), '.dsh')
}

/** 机器级数据根：<DSH_HOME>/memory（v1 只在其下建 global_mem/）。 */
export function machineDir(home = dshHome()) {
  return join(home, 'memory')
}

/**
 * 解析并校验原始配置。
 * @param {object} [raw] - cordis 配置对象。
 * @returns {object} 已解析的配置（含派生的 machineDir / globalDir 绝对路径）。
 */
export function resolveConfig(raw = {}) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('dsh-memory-evolve2: 配置必须是对象')
  }
  const config = { ...DEFAULTS }
  for (const [key, value] of Object.entries(raw)) {
    if (value === undefined) continue
    if (!(key in DEFAULTS)) throw new Error('dsh-memory-evolve2: 未知配置项 "' + key + '"')
    config[key] = value
  }
  if (typeof config.toolName !== 'string' || config.toolName.trim() === '') {
    throw new Error('dsh-memory-evolve2: toolName 必须是非空字符串')
  }
  if (typeof config.workspaceDir !== 'string' || config.workspaceDir.trim() === '') {
    throw new Error('dsh-memory-evolve2: workspaceDir 必须是非空字符串')
  }
  if (isAbsolute(config.workspaceDir)) {
    throw new Error('dsh-memory-evolve2: workspaceDir 必须是相对路径（相对会话 cwd 解析），不能是绝对路径')
  }
  for (const key of ['injectMemory', 'injectSessionId', 'entryDatePrefix', 'createDirs', 'allowSessionCreate', 'allowAdvisorDeliver']) {
    if (typeof config[key] !== 'boolean') throw new Error('dsh-memory-evolve2: ' + key + ' 必须是布尔值')
  }
  if (!['injected', 'all', 'off'].includes(config.confirmBeforeWrite)) {
    throw new Error('dsh-memory-evolve2: confirmBeforeWrite 只能是 injected / all / off')
  }
  if (!Number.isInteger(config.snapshotOrder)) {
    throw new Error('dsh-memory-evolve2: snapshotOrder 必须是整数')
  }
  if (!['off', 'summary'].includes(config.keyProgressiveDisclosure)) {
    throw new Error('dsh-memory-evolve2: keyProgressiveDisclosure 只能是 off / summary')
  }
  if (config.globalDir !== null && (typeof config.globalDir !== 'string' || config.globalDir.trim() === '')) {
    throw new Error('dsh-memory-evolve2: globalDir 必须是 null 或非空字符串')
  }
  if (config.injectionRules === null || typeof config.injectionRules !== 'object' || Array.isArray(config.injectionRules)) {
    throw new Error('dsh-memory-evolve2: injectionRules 必须是对象（路径 → 布尔）')
  }
  const rules = {}
  for (const [key, value] of Object.entries(config.injectionRules)) {
    if (typeof value !== 'boolean') {
      throw new Error('dsh-memory-evolve2: injectionRules["' + key + '"] 必须是布尔值')
    }
    const normalized = normalizeRuleKey(key)
    if (normalized === '') throw new Error('dsh-memory-evolve2: injectionRules 含空键')
    rules[normalized] = value
  }
  config.injectionRules = rules

  const home = dshHome()
  config.machineDir = machineDir(home)
  config.globalDir = config.globalDir === null ? join(config.machineDir, 'global_mem') : resolve(config.globalDir)
  return config
}

/**
 * 规则键归一化：反斜杠转正斜杠、去首尾空白、去前导 ./、小写。
 * 工作区文件用「相对 cwd 的路径」（如 MEM/KEY.md），全局文件用「global_mem/ 开头的路径」。
 * @param {string} key - 原始键。
 * @returns {string} 归一化后的键。
 */
export function normalizeRuleKey(key) {
  return String(key)
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/\/+$/, '')
    .toLowerCase()
}
