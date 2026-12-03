/**
 * dsh-memory-evolve2 — 记忆同步（设置页「同步」内页）。
 *
 * 只做 git：MEM/ 在工作区里，工作区是 git 仓库就能提交/推送，不是就如实说不能。
 * 不做合并策略、不做多机冲突解决——那属于后续设计（见 docs/设计-P5-P6.md）。
 * @module dsh-memory-evolve2/sync
 */
import { execFile } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { workspaceRoot } from './paths.js'
import { applySyncDoc, buildSyncDoc, planSyncDoc } from './syncdoc.js'

const run = promisify(execFile)

/** git 子进程超时（毫秒）。 */
const TIMEOUT = 15000

/**
 * 在某个目录里跑一条 git。
 * @param {string} cwd - 目录。
 * @param {string[]} args - git 参数。
 * @returns {Promise<{ok: boolean, out: string, err: string}>} 结果（永不抛错）。
 */
async function git(cwd, args) {
  try {
    const { stdout, stderr } = await run('git', args, { cwd, timeout: TIMEOUT, windowsHide: true })
    return { ok: true, out: String(stdout).trim(), err: String(stderr).trim() }
  } catch (error) {
    const out = typeof error?.stdout === 'string' ? error.stdout.trim() : ''
    const err = typeof error?.stderr === 'string' && error.stderr.trim() !== '' ? error.stderr.trim() : error instanceof Error ? error.message : String(error)
    return { ok: false, out, err }
  }
}

/** 记忆目录相对工作区的路径（git 的 pathspec 一律用它）。 */
const MEM_PATHSPEC = 'MEM'

/**
 * 读同步状态。
 * @param {object} config - 已解析配置。
 * @param {string} cwd - 会话工作目录。
 * @returns {Promise<object>} 状态。
 */
export async function syncStatus(config, cwd) {
  if (workspaceRoot(config, cwd) === undefined) {
    return { ok: false, isRepo: false, message: '没有有效的工作目录，读不到同步状态' }
  }
  const inside = await git(cwd, ['rev-parse', '--is-inside-work-tree'])
  if (!inside.ok || inside.out !== 'true') {
    return { ok: true, isRepo: false, cwd, message: '本工作区不是 git 仓库，记忆没法用 git 同步（先 git init 或换个仓库里的工作区）' }
  }
  const spec = MEM_PATHSPEC
  const branch = await git(cwd, ['rev-parse', '--abbrev-ref', 'HEAD'])
  const changes = await git(cwd, ['status', '--porcelain', '--', spec])
  const remote = await git(cwd, ['remote', '-v'])
  const ahead = await git(cwd, ['rev-list', '--count', '@{u}..HEAD', '--', spec])
  const behind = await git(cwd, ['rev-list', '--count', 'HEAD..@{u}', '--', spec])
  const last = await git(cwd, ['log', '-1', '--format=%h %ad %s', '--date=short', '--', spec])
  const files = changes.out === '' ? [] : changes.out.split(/\r?\n/).map((line) => ({ code: line.slice(0, 2).trim(), path: line.slice(3) }))
  const remotes = []
  for (const line of remote.out === '' ? [] : remote.out.split(/\r?\n/)) {
    const parts = line.split(/\s+/)
    if (parts.length >= 3 && parts[1] === '(fetch)') remotes.push({ name: parts[0], url: parts[2] })
  }
  const upstream = ahead.ok && behind.ok
  return {
    ok: true,
    isRepo: true,
    cwd,
    branch: branch.ok ? branch.out : '',
    upstream,
    ahead: ahead.ok ? Number(ahead.out) || 0 : null,
    behind: behind.ok ? Number(behind.out) || 0 : null,
    remotes,
    files,
    lastCommit: last.ok ? last.out : '',
    message:
      '分支 ' + (branch.ok ? branch.out : '?') + '｜MEM 改动 ' + files.length + ' 个' +
      (upstream ? '｜领先 ' + (Number(ahead.out) || 0) + ' / 落后 ' + (Number(behind.out) || 0) : '｜没有上游分支（先 git push -u）') +
      (remotes.length === 0 ? '｜没有远端' : '｜远端 ' + remotes.map((row) => row.name).join(',')) +
      (last.ok && last.out !== '' ? '｜最后一次提交 ' + last.out : ''),
  }
}

/**
 * 提交并（可选）推送记忆目录的改动。
 * @param {object} config - 已解析配置。
 * @param {string} cwd - 会话工作目录。
 * @param {{message?: string, push?: boolean}} [input] - 提交说明与是否推送。
 * @returns {Promise<object>} 结果。
 */
export async function syncCommit(config, cwd, input = {}) {
  const status = await syncStatus(config, cwd)
  if (!status.isRepo) return { ok: false, message: status.message }
  if (status.files.length === 0) return { ok: true, committed: 0, pushed: false, message: 'MEM 没有改动，不用提交' }
  const spec = MEM_PATHSPEC
  const added = await git(cwd, ['add', '--', spec])
  if (!added.ok) return { ok: false, message: 'git add 失败：' + added.err }
  const message = String(input.message ?? '').trim() === '' ? '记忆更新 ' + new Date().toISOString().slice(0, 10) : String(input.message).trim()
  const committed = await git(cwd, ['commit', '-m', message, '--', spec])
  if (!committed.ok) return { ok: false, message: 'git commit 失败：' + committed.err }
  let pushed = false
  let pushMessage = ''
  if (input.push === true) {
    const result = await git(cwd, ['push'])
    pushed = result.ok
    pushMessage = result.ok ? '已推送' : '推送失败：' + result.err
  }
  return {
    ok: true,
    committed: status.files.length,
    pushed,
    message: '已提交 ' + status.files.length + ' 个文件（' + message + '）' + (input.push === true ? '｜' + pushMessage : ''),
  }
}

/** 导出文件落点：<cwd>/临时/记忆同步/（中间产物一律进临时区）。 */
function exportPath(cwd, host, now = new Date()) {
  const stamp = now.toISOString().replace(/[:.]/g, '-').slice(0, 19)
  const safeHost = String(host ?? '').replace(/[^\w.-]+/g, '_') || 'local'
  return join(cwd, '临时', '记忆同步', safeHost + '-' + stamp + '.json')
}

/**
 * 导出一份记忆文档（按条目 id 组织，可带到别的机器合并）。
 * @param {object} config - 已解析配置。
 * @param {string} cwd - 工作区。
 * @param {{host?: string, write?: boolean}} [input] - 机器名与是否落盘。
 * @returns {Promise<object>} 结果（含 doc 与文件路径）。
 */
export async function syncExport(config, cwd, input = {}) {
  const doc = buildSyncDoc(config, cwd, { host: input.host ?? '' })
  if (doc.count === 0) return { ok: false, doc, message: '没有可导出的记忆条目' }
  let file = ''
  if (input.write !== false) {
    try {
      file = exportPath(cwd, input.host)
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, JSON.stringify(doc, null, 2) + '\n', 'utf8')
    } catch (error) {
      return { ok: false, doc, message: '导出文件写不进去：' + (error instanceof Error ? error.message : String(error)) }
    }
  }
  return { ok: true, doc, path: file, message: doc.message + (file === '' ? '' : '｜已写到 ' + file) }
}

/**
 * 把一份文档按条目 id 并进本地记忆。
 * @param {object} config - 已解析配置。
 * @param {string} cwd - 工作区。
 * @param {{doc?: object, path?: string, dryRun?: boolean}} [input] - 文档、文件路径或预演。
 * @returns {Promise<object>} 结果。
 */
export async function syncMerge(config, cwd, input = {}) {
  let doc = input.doc
  if (doc === undefined || doc === null) {
    if (typeof input.path !== 'string' || input.path.trim() === '') return { ok: false, message: '要么给 doc（文档本体），要么给 path（导出文件路径）' }
    try {
      const text = readFileSync(input.path, 'utf8')
      doc = JSON.parse(text)
    } catch (error) {
      return { ok: false, message: '读不到导出文件：' + (error instanceof Error ? error.message : String(error)) }
    }
  }
  if (doc === null || typeof doc !== 'object' || !Array.isArray(doc.files)) return { ok: false, message: '这不是一份记忆同步文档（缺 files 数组）' }
  const backupRoot = join(cwd, '临时', '记忆备份')
  return applySyncDoc(config, cwd, doc, { backupRoot, dryRun: input.dryRun === true })
}

/**
 * 统一的动作分派（HTTP 与面板共用）。
 * @param {object} config - 已解析配置。
 * @param {string} cwd - 会话工作目录。
 * @param {string} action - status|commit
 * @param {object} [input] - 参数。
 * @returns {Promise<object>} 结果。
 */
export async function runSyncAction(config, cwd, action, input = {}) {
  try {
    if (action === 'status' || action === undefined || action === '') return await syncStatus(config, cwd)
    if (action === 'commit') return await syncCommit(config, cwd, input)
    if (action === 'export') return await syncExport(config, cwd, input)
    if (action === 'merge') return await syncMerge(config, cwd, input)
    if (action === 'plan') return planSyncDoc(config, cwd, input.doc ?? { files: [] })
    return { ok: false, message: '未知动作 "' + String(action) + '"（可用 status/commit/export/merge/plan）' }
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) }
  }
}
