/**
 * dsh-memory-evolve2 — 注入快照渲染。
 *
 * 注入集合 = paths.scanMemory 的结果（布局表 + 配置可逐文件覆盖）：
 *   根下 .md 全文注入；archive/ 下的只注入「名字 + 读取方式」；daily/ 不注入。
 * 文件数量与总长度都不设上限；空文件整段不输出。
 * @module dsh-memory-evolve2/snapshot
 */
import { parseEntries, readText, stripMeta } from './entries.js'
import { idOf } from './entryid.js'
import { resolveFormat } from './format.js'
import { FORMAT_LABEL } from './layout.js'
import { scanMemory } from './paths.js'

/** 摘要模式里每条留多少字（一行之内，够认出是哪条）。 */
const SUMMARY_CHARS = 60

/** 固定用法段标题。 */
const USAGE_HEAD = '## 记忆 memory-evolve2（memory 工具）'

/** 固定用法段：静态文案，不随数据变化（否则每轮都会掉前缀缓存）。 */
const USAGE_LINES = [
  '- 注入：本项目 MEM/ 根下与全局 global_mem/ 根下的 .md 全文注入；MEM/archive/ 下的只注入名字，要用时按下面的路径读；MEM/archive/daily/ 不注入。',
  '- 写法：每个记忆文件首部有 <!-- dsh-memory-format: … --> 声明行（该行不进注入）。写条目时照该文件的写法写——timestamp 不许写成列表，ordered 不许写成段。',
  '- 轨名：priorities=PRIORITIES.md｜scenario=SCENARIO.md｜motivation=MOTIVATION.md｜todo=TODO.md｜key=KEY_NOTE.md｜user=MEM/archive/USER_PROFILE.md｜criterion=MEM/archive/CRITERION.md｜daily=MEM/archive/daily/<日期>.md｜memory=global_mem/MEMORY.md｜globalUser=global_mem/USER.md。',
  '- 确认：往「注入全文」的文件（priorities/scenario/motivation/todo/key/memory/globalUser）里 add，会先进待确认队列，用户在面板点确认才落盘（工具会回 queued=true）；归档轨（user/criterion/daily）直接落盘。',
  '- 读取：需要时用 memory 工具读 target=daily（日志已按天归档在 MEM/archive/daily/），不要凭猜测回答；本项目注入轨已在上面，无需读取。',
  '- 每轮收尾分两步（不要把完整回复和写入工具调用放进同一条消息——带工具调用的消息结束不了 turn）：① 本条只发写入调用（不写正文）；② 下一条输出完整回复（无工具调用）。',
  '  1. 写入：用 memory 工具一次调用（action=add，target=daily）写 1 条本回合进展；出现长期有效的项目事实时另写一条 target=key（进队列，等用户确认）。',
  '- 待办（dtodo）：待办清单不进注入，要用就调 dtodo list（默认未完成、到期在前、最多 8 条）；收尾时看一眼，有到期或逾期的未完成项就在回复末尾提一句，不要主动展开全部清单。',
  '- 归档：action=archive + match 把主轨条目移进 archive/（key → KEY_NOTE-archive.md）；action=restore + match 移回；action=list + archived=true 查归档；action=files 列当前注入与归档文件。',
  '- 内容不要自带时间/日期前缀（程序按文件写法自动盖戳）。',
]

/**
 * 渲染注入文本。
 * @param {{config: object, cwd?: string, sessionId?: string}} input - 配置与会话上下文。
 * @returns {string} 注入文本。
 */
export function renderSnapshot(input = {}) {
  const { config, cwd, sessionId } = input
  const parts = []
  if (config.injectSessionId !== false && typeof sessionId === 'string' && sessionId !== '') {
    parts.push('## 你的会话 ID（用它与各模块消息里的 session id 比对判断是谁；回复时也可把此 ID 告知对方）\n- 你的会话 ID：' + sessionId)
  }

  const scan = scanMemory(config, cwd)

  // 写法明示：按写法分组列出文件名，这是注入时唯一告诉模型「怎么写」的地方。
  const byFormat = new Map()
  for (const row of scan.injected) {
    const list = byFormat.get(row.format) ?? []
    list.push(row.rel)
    byFormat.set(row.format, list)
  }
  if (byFormat.size > 0) {
    const lines = []
    for (const format of ['timestamp', 'ordered', 'unordered']) {
      const list = byFormat.get(format)
      if (list === undefined || list.length === 0) continue
      lines.push('- ' + FORMAT_LABEL[format] + ': ' + list.join(', '))
    }
    parts.push('## 记忆文件写法（写条目时照此写，别混）\n' + lines.join('\n'))
  }

  if (scan.archive.length > 0) {
    parts.push(
      '## 归档记忆（默认不注入全文，需要时用 memory 工具按轨名读）\n' +
        scan.archive.map((row) => '- ' + row.rel + '（' + row.title + '，' + FORMAT_LABEL[row.format] + '）').join('\n'),
    )
  }

  if (scan.problems.length > 0) {
    parts.push('## 记忆目录告警\n' + scan.problems.map((row) => '- ' + row.message).join('\n'))
  }

  // 渐进披露两档：
  //   summary  = 每条只给「[mem-id] + 首行」（体积最小，靠 id 取全文）
  //   entryChars>0 = 每条留前 N 字 + 省略号
  // 提示行都是静态的，不掉前缀缓存。
  const entryChars = Number.isInteger(config.snapshotEntryChars) && config.snapshotEntryChars > 0 ? config.snapshotEntryChars : 0
  const summary = config.keyProgressiveDisclosure === 'summary'
  for (const row of scan.injected) {
    const text = readText(row.file)
    const resolved = resolveFormat(text, row.format, row.stamp)
    const entries = parseEntries(resolved.body, resolved.format).filter((entry) => stripMeta(entry).length > 0)
    if (entries.length === 0) continue
    const lines = entries.map((entry) => {
      const plain = stripMeta(entry)
      if (summary) {
        const first = plain.split('\n')[0]
        const cut = first.length > SUMMARY_CHARS ? first.slice(0, SUMMARY_CHARS) + '……' : first
        return '- [mem-' + (idOf(entry) ?? '????????') + '] ' + cut
      }
      return '- ' + (entryChars > 0 && plain.length > entryChars ? plain.slice(0, entryChars) + '……' : plain)
    })
    parts.push('## ' + row.title + '（' + row.rel + '）\n' + lines.join('\n'))
  }
  if (summary) {
    parts.push('## 摘要注入\n- 上面每条记忆只有 id 与首行。要全文：memory 工具 action=expand + match=（能唯一指认那条的片段，或直接给 [mem-id] 里的 id）。')
  } else if (entryChars > 0) {
    parts.push('## 渐进披露\n- 上面每条记忆只留了前 ' + entryChars + ' 个字（尾部是省略号）。要看全文用 memory 工具：action=expand + match=（能唯一指认那条的片段）。')
  }

  parts.push(USAGE_HEAD + '\n' + USAGE_LINES.join('\n'))
  return sanitizeSnapshot(parts.join('\n\n'))
}

/**
 * 净化：把连续左花括号折成一个。
 * 宿主段渲染器把 {{name}} 当模板变量解析，未注册变量会直接 throw。
 * @param {string} text - 原始文本。
 * @returns {string} 净化后的文本。
 */
export function sanitizeSnapshot(text) {
  return String(text === undefined || text === null ? '' : text).replace(/\{+/g, '{')
}
