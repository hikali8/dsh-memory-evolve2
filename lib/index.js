/**
 * dsh-memory-evolve2 — 插件入口（宿主半）。
 *
 * 三件事：注册 memory:snapshot 系统提示段、注册 memory 工具、注册记忆面板的 HTTP 路由。
 * @module dsh-memory-evolve2
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ArchiveStore } from './archive.js'
import { dshHome, resolveConfig } from './config.js'
import { renderSnapshot } from './snapshot.js'
import { MemoryStore } from './store.js'
import { bookmarkTool, canvasTool } from './bookmark.js'
import { modelsTool } from './models.js'
import { channelSendTool, notifyTool } from './notify.js'
import { advisorTool } from './advisor.js'
import { broadcastTool, sessionTool } from './session.js'
import { skillTool } from './skill.js'
import { todoTool } from './todo.js'
import { memorySuggestTool, memoryTool } from './tool.js'
import { applyWeb } from './web.js'

/** Cordis 插件名。 */
export const name = 'dsh-memory-evolve2'

/** 需要的服务。 */
export const inject = ['tools', 'systemPrompt', 'webServer']

export { DEFAULTS, dshHome, machineDir, resolveConfig } from './config.js'
export { ArchiveStore } from './archive.js'
export { MemoryStore } from './store.js'
export { renderSnapshot, sanitizeSnapshot } from './snapshot.js'
export { archiveEntry, restoreEntry } from './archive.js'
export { scanMemory, trackLocation, archiveLocation, workspaceRoot, globalRoot } from './paths.js'
export { FORMAT, FORMATS, TRACKS, CAPS } from './layout.js'
export { confirmPending, discardPending, listPending } from './pending.js'

/**
 * 记录最近见过的工作目录：系统提示渲染与工具调用各自带 cwd，
 * 面板路由没有会话上下文，靠这张表认出「当前是哪个工作区」。
 *
 * 面板可能在本次进程的第一轮之前就被打开（那时表还是空的），所以初始值不能是
 * process.cwd()——那是 dsh 的安装目录，会让面板显示四个空分组。初始值取：
 *   1) <DSH_HOME>/memory/last-workspace.txt（每次 note 落盘）
 *   2) ~/.dsh/sessions 下最近改动的那个工作区目录（名字由工作区路径编码而来）
 *   3) process.cwd()
 * @param {object} config - 已解析配置。
 * @returns {{note: Function, current: Function, seed: string}}
 */
function createCwdIndex(config) {
  const marker = join(config.machineDir, 'last-workspace.txt')
  const seed = readMarker(marker) ?? newestWorkspaceFromSessions() ?? process.cwd()
  let last = seed
  return {
    seed,
    note(cwd) {
      if (typeof cwd !== 'string' || cwd.trim() === '') return
      last = cwd
      try {
        mkdirSync(config.machineDir, { recursive: true })
        writeFileSync(marker, cwd + '\n', 'utf8')
      } catch {
        /* 写不进去就只在内存里记住 */
      }
    },
    current() {
      return last
    },
    /** 会话 id → 该会话自己的工区；面板请求不带会话上下文，靠这一层还原。 */
    workspaceOfSession(sessionId) {
      return workspaceOfSession(sessionId)
    },
  }
}

/**
 * 由会话 id 反查它落在哪个工作区：~/.dsh/sessions/<编码后的工作区>/<会话 id>/。
 * 面板路由没有会话上下文，客户端把会话 id 放进请求，这里把它翻成路径。
 * @param {string} sessionId - 会话 id（UUID）。
 * @returns {string|undefined} 工作区绝对路径；找不到返回 undefined，调用方退回上一次见到的 cwd。
 */
export function workspaceOfSession(sessionId) {
  const id = String(sessionId ?? '').trim()
  if (id === '' || id.includes('/') || id.includes('\\') || id.includes('..')) return undefined
  try {
    const root = join(dshHome(), 'sessions')
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || !entry.name.startsWith('--')) continue
      if (!existsSync(join(root, entry.name, id))) continue
      return decodeWorkspaceDir(entry.name)
    }
  } catch {
    /* 读不到就退回上一次见到的 cwd */
  }
  return undefined
}

/** 读上次的工作区标记。 */
function readMarker(file) {
  try {
    const text = readFileSync(file, 'utf8').trim()
    return text === '' ? undefined : text
  } catch {
    return undefined
  }
}

/**
 * 从 ~/.dsh/sessions 下最近改动的工作区目录反推工作区路径。
 * 目录名形如 --D-~4F60~8981~8BB0~4F4F~6211--（- 是分隔符，~XXXX 是 UTF-16 码元）。
 * @returns {string|undefined} 工作区绝对路径。
 */
export function newestWorkspaceFromSessions() {
  try {
    const dir = join(dshHome(), 'sessions')
    let best
    let bestTime = -1
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory() || !entry.name.startsWith('--')) continue
      const at = statSync(join(dir, entry.name)).mtimeMs
      if (at > bestTime) {
        bestTime = at
        best = entry.name
      }
    }
    if (best === undefined) return undefined
    return decodeWorkspaceDir(best)
  } catch {
    return undefined
  }
}

/**
 * 把 ~/.dsh/sessions 的工作区目录名还原成路径。
 * @param {string} name - 形如 --D-~4F60~8981~8BB0~4F4F~6211-- 的目录名。
 * @returns {string} 工作区绝对路径。
 */
export function decodeWorkspaceDir(name) {
  const body = String(name).replace(/^--/, '').replace(/--$/, '')
  const decoded = body.replace(/~([0-9a-fA-F]{4})/g, (_all, hex) => String.fromCharCode(parseInt(hex, 16)))
  return decoded.replace(/^([A-Za-z])-/, '$1:/').split('-').join('/')
}

/**
 * 装配插件。
 * @param {object} ctx - cordis 上下文。
 * @param {object} [rawConfig] - cordis 配置。
 */
export function apply(ctx, rawConfig = {}) {
  const config = resolveConfig(rawConfig)
  const store = new MemoryStore(config)
  const archive = new ArchiveStore(config)
  const cwdIndex = createCwdIndex(config)

  if (config.injectMemory) {
    ctx.effect(() => {
      try {
        return ctx.systemPrompt.context({
          name: 'memory:snapshot',
          order: config.snapshotOrder,
          text: (context) => {
            const agent = context?.agent
            const cwd = agent?.session?.header?.cwd
            cwdIndex.note(cwd)
            return renderSnapshot({ config, cwd, sessionId: agent?.session?.id })
          },
        })
      } catch (error) {
        if (error instanceof Error && error.message.includes('already registered')) {
          console.warn('[memory-evolve2] memory:snapshot 已注册，跳过重复注册')
          return () => {}
        }
        throw error
      }
    }, 'dsh-memory-evolve2: memory snapshot')
  }

  // 宿主硬要求：声明了 output 就必须带 render，否则注册直接抛
  // 「tool "x" must declare output { schema, render, presentationMeta? }」，一个工具抛错整个插件变异常。
  const withRender = (output) => {
    if (output === undefined || output === null || typeof output.render === 'function') return output
    return { ...output, render: (_args, value) => [{ type: 'text', text: String(value?.message ?? value?.error ?? '') }] }
  }

  // 每个工具调用都顺手记住工作区（面板路由没有会话上下文，靠这张表认工作区）。
  // 复制一份再包，别改动传进来的定义：effect 重跑会重复包装。
  const withCwd = (tool) => ({
    ...tool,
    output: withRender(tool.output),
    execute: async (args, exec) => {
      cwdIndex.note(exec?.agent?.session?.header?.cwd)
      return tool.execute(args, exec)
    },
  })
  // 热重载（cordis-plugin-hmr）会在旧实例释放前把新实例 apply 一遍：同名工具再注册会抛
  // "already registered"，一个工具抛错就整个插件变「异常」。这里逐个兜住，缺一个也不致命。
  const register = (tool, label) =>
    ctx.effect(() => {
      try {
        return ctx.tools.register(withCwd(tool))
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        if (message.includes('already registered')) {
          console.warn('[memory-evolve2] ' + label + ' 已经注册过（热重载），跳过这一次')
          return () => {}
        }
        throw error
      }
    }, 'dsh-memory-evolve2: ' + label)

  register(memoryTool(ctx, config, store, archive), 'memory tool')
  register(memorySuggestTool(config, store), 'memory_suggest tool')
  register(todoTool(config), 'dtodo tool')
  register(skillTool(config), 'skill_manage tool')
  register(notifyTool(config, ctx), 'de_notify tool')
  register(channelSendTool(config, ctx), 'de_channel_send tool')
  register(modelsTool(ctx), 'de_models tool')
  register(bookmarkTool(config), 'dbookmark tool')
  register(canvasTool(config), 'dcanvas tool')
  register(sessionTool(ctx, config), 'de_session tool')
  register(broadcastTool(ctx, config), 'dbroadcast tool')
  register(advisorTool(ctx, config), 'dadvisor tool')

  try {
    applyWeb(ctx, config, { store, archive, cwdIndex })
  } catch (error) {
    console.error('[memory-evolve2] web 路由注册失败：', error)
  }
}
