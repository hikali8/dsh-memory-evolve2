/**
 * 客户端渲染测试：用最小 React 替身把 MemoryPanel 画成元素树，
 * 断言文件行真的出现在 DOM 模型里。补的就是「面板分组出来了但没有文件」这类只在浏览器里才暴露的错。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const CLIENT = fileURLToPath(new URL('../lib/client.js', import.meta.url))

/** 最小 React 替身：createElement + 顺序化 hooks + 同步 effect 循环。 */
function createShim() {
  let slotCursor = 0
  let slots = []
  let dirty = false
  const React = {
    Fragment: Symbol('Fragment'),
    createElement(type, props, ...children) {
      return { type, props: { ...(props ?? {}), children: children.flat(Infinity) } }
    },
    useState(init) {
      const index = slotCursor
      slotCursor += 1
      if (!(index in slots)) slots[index] = init
      return [
        slots[index],
        (next) => {
          slots[index] = typeof next === 'function' ? next(slots[index]) : next
          dirty = true
        },
      ]
    },
    useEffect(fn) {
      effects.push(fn)
    },
    useCallback(fn) {
      return fn
    },
    useRef(init) {
      const index = slotCursor
      slotCursor += 1
      if (!(index in slots)) slots[index] = { current: init }
      return slots[index]
    },
  }
  const effects = []
  return {
    React,
    reset() {
      slotCursor = 0
      effects.length = 0
    },
    takeEffects() {
      const run = effects.splice(0)
      return run
    },
    get dirty() {
      return dirty
    },
    clearDirty() {
      dirty = false
    },
    dropSlots() {
      slots = []
    },
  }
}

const TREE = {
  ok: true,
  cwd: 'D:/work',
  pending: 2,
  pendingItems: 3,
  problems: [],
  groups: [
    {
      id: 'workspace',
      label: '本地记忆',
      files: [
        { path: 'D:/work/MEM/KEY_NOTE.md', name: 'KEY_NOTE.md', rel: 'MEM/KEY_NOTE.md', format: 'timestamp', inject: 'full', title: '项目关键记忆' },
        { path: 'D:/work/MEM/PRIORITIES.md', name: 'PRIORITIES.md', rel: 'MEM/PRIORITIES.md', format: 'ordered', inject: 'full', title: '优先级与规则' },
      ],
    },
    {
      id: 'workspace-archive',
      label: '本地记忆-归档',
      files: [{ path: 'D:/work/MEM/archive/LOG.md', name: 'LOG.md', rel: 'MEM/archive/LOG.md', format: 'timestamp', inject: 'name', title: '项目日志（归档）' }],
    },
  ],
  // 日志不进文件树，单独一块：面板里是「本地记忆-日志」栏
  daily: {
    dir: 'D:/work/MEM/archive/daily',
    files: [
      { path: 'D:/work/MEM/archive/daily/2026-12-03.md', name: '2026-12-03.md', rel: 'archive/daily/2026-12-03.md', title: '日志 2026-12-03', date: '2026-12-03', kind: 'log' },
      { path: 'D:/work/MEM/archive/daily/2026-12-04.md', name: '2026-12-04.md', rel: 'archive/daily/2026-12-04.md', title: '日志 2026-12-04', date: '2026-12-04', kind: 'log' },
    ],
  },
}

/** 日志文件的正文（按路径给不同内容，翻页时能看出换了一天）。 */
const DAILY_TEXT = {
  'D:/work/MEM/archive/daily/2026-12-03.md': '<!-- dsh-memory-format: timestamp; stamp: time -->\n\n[09:00] 三号的日志\n',
  'D:/work/MEM/archive/daily/2026-12-04.md': '<!-- dsh-memory-format: timestamp; stamp: time -->\n\n[10:00] 四号的日志\n',
}

const PENDING = { ok: true, count: 1, items: 2, groups: [{ id: 'g1', file: 'D:/work/MEM/KEY_NOTE.md', rel: 'MEM/KEY_NOTE.md', title: '项目关键记忆', format: 'timestamp', scope: 'workspace', count: 2, text: '甲\n§\n乙' }] }

/** 把元素树拍平成文本，方便断言「某个文件名出现了」。 */
function textOf(node) {
  if (node === null || node === undefined || node === false) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join(' ')
  if (typeof node.type === 'function') return textOf(node.type(node.props))
  return textOf(node.props?.children ?? [])
}

test('客户端：记忆面板把分组里的文件行画出来', async () => {
  const shim = createShim()
  let registered
  globalThis.window = {
    __ModuleLoader__: {
      load({ factory }) {
        const exports = factory((id) => {
          assert.equal(id, 'react')
          return shim.React
        })
        registered = exports
      },
    },
  }
  // 每次调用都重新读入，避免模块级 window 绑定残留
  delete globalThis.__dshMemClientCache
  await import('file://' + CLIENT + '?v=' + Math.random())

  assert.equal(typeof registered.apply, 'function')
  const registeredSlots = []
  const ctx = {
    slots: {
      inject(_name, cb) {
        cb()
        return () => {}
      },
      register(spec, render) {
        registeredSlots.push({ spec, render })
        return () => {}
      },
    },
    effect() {
      return () => {}
    },
  }
  registered.apply(ctx)
  const memoryHub = registeredSlots.find((row) => row.spec.id === 'memory-hub')
  const todoHub = registeredSlots.find((row) => row.spec.id === 'todo-hub')
  const settings = registeredSlots.find((row) => row.spec.id === 'dsh-memory')
  assert.equal(typeof memoryHub.render, 'function')
  assert.equal(typeof todoHub.render, 'function')
  assert.equal(typeof settings.render, 'function')
  assert.equal(memoryHub.spec.label(), '记忆')
  assert.equal(todoHub.spec.label(), '待办')
  assert.equal(settings.spec.label(), 'DSH记忆')
  // 槽位必须把当前会话 id 交给面板，否则面板只能显示上一次见到的工作区
  assert.equal(typeof memoryHub.spec.inject, 'function')
  assert.equal(typeof todoHub.spec.inject, 'function')
  assert.deepEqual(memoryHub.spec.inject('SID-9'), { sessionId: 'SID-9' })
  assert.deepEqual(todoHub.spec.inject('SID-9'), { sessionId: 'SID-9' })
  const component = memoryHub.render

  globalThis.fetch = (url) => {
    if (globalThis.__probe) globalThis.__probe.push(String(url))
    if (String(url).includes('/api/tree')) return Promise.resolve({ json: () => Promise.resolve(TREE) })
    if (String(url).includes('/api/pending')) return Promise.resolve({ json: () => Promise.resolve(PENDING) })
    return Promise.resolve({ json: () => Promise.resolve({ ok: true, groups: [] }) })
  }
  globalThis.document = { head: { appendChild() {} }, createElement: () => ({}) }
  globalThis.window.innerHeight = 900
  globalThis.window.addEventListener = () => {}
  globalThis.window.removeEventListener = () => {}
  globalThis.window.setTimeout = (fn) => setTimeout(fn, 0)
  globalThis.window.clearTimeout = (id) => clearTimeout(id)

  globalThis.__probe = []
  // 槽位注册的是 () => h(MemoryPanel)，所以要先取出那一层再当组件函数跑，
  // 否则 hooks 会在拍平文本时被调用，effect 永远不执行。
  const panel = component({ sessionId: 'SID-9' }).type
  assert.equal(typeof panel, 'function')

  // 渲染 + 跑 effect + 让 promise 落地 + 重渲染，直到稳定
  let element = null
  for (let round = 0; round < 6; round += 1) {
    shim.reset()
    element = panel({ sessionId: 'SID-9' })
    for (const effect of shim.takeEffects()) effect()
    await new Promise((resolve) => setTimeout(resolve, 5))
    shim.clearDirty()
  }

  console.log('fetch calls:', JSON.stringify(globalThis.__probe))
  assert.equal(globalThis.__probe.every((url) => url.includes('session=SID-9')), true, '每个请求都要带上会话 id：' + JSON.stringify(globalThis.__probe))
  const text = textOf(element)
  console.log('render text:', text.slice(0, 200))
  assert.match(text, /本地记忆/)
  assert.match(text, /KEY_NOTE\.md/)
  assert.match(text, /PRIORITIES\.md/)
  assert.match(text, /LOG\.md/)
  assert.match(text, /注入记忆确认区/)
  assert.match(text, /本地记忆-日志/)
  // 「注入记忆确认区」是切换栏，不是可折叠分组：它前面不许有三角
  assert.equal(/▸/.test(text), false)

  // 左切换栏与右按钮区必须等高（同一个 FOOT_H），谁也不许按自己的内容撑高
  // 左栏两条切换栏（日志 / 确认区）与右栏按钮区共用同一个 FOOT_H，谁都不许按内容撑高
  const bars = barsOf(element).filter((style) => style.boxSizing === 'border-box' && typeof style.height === 'number')
  assert.equal(bars.length, 3)
  assert.equal(bars[0].height, bars[1].height)
  assert.equal(bars[1].height, bars[2].height)

  // 高度取自父容器（输入框上方剩下的那一段），不是 window.innerHeight - top
  const ref = element.props.ref
  assert.equal(typeof ref, 'object')
  ref.current = {
    getBoundingClientRect: () => ({ top: 0, height: 900 }),
    parentElement: { getBoundingClientRect: () => ({ top: 0, height: 520 }) },
  }
  for (let round = 0; round < 3; round += 1) {
    shim.reset()
    element = panel({})
    for (const effect of shim.takeEffects()) effect()
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  assert.equal(element.props.style.height, '520px')
  // 根节点必须定位并压在宿主会话视图的宽度把手（.wSkVaW_widthHandle, position:absolute;z-index:0）之上，
  // 否则点文件树/底栏/日历按钮会被当成拖宽度吞掉
  assert.equal(element.props.style.position, 'relative')
  assert.equal(element.props.style.zIndex, 1)

  // 输入框是绝对定位覆盖层：父容器高度含着被它盖住的那一段，必须扣掉
  ref.current = {
    getBoundingClientRect: () => ({ top: 100, height: 900 }),
    parentElement: {
      getBoundingClientRect: () => ({ top: 100, height: 620 }),
      querySelector: () => ({ getBoundingClientRect: () => ({ top: 560, height: 120 }) }),
    },
  }
  for (let round = 0; round < 3; round += 1) {
    shim.reset()
    element = panel({})
    for (const effect of shim.takeEffects()) effect()
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  assert.equal(element.props.style.height, '460px')

  // 时间戳文件：按 § 切成条目，时间戳提到条目上方，写法声明行不显示
  const TIMESTAMPED = '<!-- dsh-memory-format: timestamp -->\n\n[2026-11-12] 甲条\n\n正文甲\n\n§\n\n[2026-12-04 11:20] 乙条\n\n正文乙'
  globalThis.fetch = (url) => {
    if (String(url).includes('/api/file')) {
      const path = decodeURIComponent(String(url).split('path=')[1] ?? '')
      if (path.includes('/daily/')) return Promise.resolve({ json: () => Promise.resolve({ ok: true, path, text: DAILY_TEXT[path] ?? '[09:00] 别的日志\n' }) })
      return Promise.resolve({ json: () => Promise.resolve({ ok: true, path: 'D:/work/MEM/KEY_NOTE.md', text: TIMESTAMPED }) })
    }
    if (String(url).includes('/api/tree')) return Promise.resolve({ json: () => Promise.resolve(TREE) })
    if (String(url).includes('/api/pending')) return Promise.resolve({ json: () => Promise.resolve(PENDING) })
    return Promise.resolve({ json: () => Promise.resolve({ ok: true, groups: [] }) })
  }
  const row = findClickable(element, 'KEY_NOTE.md')
  assert.equal(typeof row?.props?.onClick, 'function')
  row.props.onClick()
  for (let round = 0; round < 3; round += 1) {
    shim.reset()
    element = panel({})
    for (const effect of shim.takeEffects()) effect()
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  const shown = textOf(element)
  assert.equal(/dsh-memory-format/.test(shown), false)
  assert.equal(shown.includes('§'), false)
  const at1 = shown.indexOf('2026-11-12')
  const body1 = shown.indexOf('正文甲')
  const at2 = shown.indexOf('2026-12-04')
  const body2 = shown.indexOf('正文乙')
  assert.ok(at1 >= 0 && at1 < body1 && body1 < at2 && at2 < body2)

  // 日志栏：点左栏「本地记忆-日志」→ 右侧默认最新一天；「‹ 前一天」翻页；下拉能直接跳
  const settle = async (times) => {
    for (let round = 0; round < times; round += 1) {
      shim.reset()
      element = panel({})
      for (const effect of shim.takeEffects()) effect()
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
  }
  const dailyBar = findClickable(element, '本地记忆-日志')
  assert.equal(typeof dailyBar?.props?.onClick, 'function', '左栏找不到「本地记忆-日志」栏')
  dailyBar.props.onClick()
  await settle(6)
  let dailyShown = textOf(element)
  assert.match(dailyShown, /日志 2026-12-04/)
  assert.match(dailyShown, /四号的日志/)
  assert.match(dailyShown, /共 2 份日志/)

  const prev = nodesOf(element).find((node) => node.type === 'button' && (node.props.children ?? []).includes('‹ 前一天'))
  assert.equal(typeof prev?.props?.onClick, 'function')
  prev.props.onClick()
  await settle(6)
  dailyShown = textOf(element)
  assert.match(dailyShown, /日志 2026-12-03/)
  assert.match(dailyShown, /三号的日志/)

  // 日期改成日历：点「日历」弹月视图，只有有日志的那天才亮、点得动，点一天就跳过去
  assert.equal(/2026 年 12 月/.test(dailyShown), false)
  const calButton = findClickable(element, '日历')
  assert.equal(typeof calButton?.props?.onClick, 'function', '找不到「日历」按钮')
  calButton.props.onClick()
  await settle(4)
  const calShown = textOf(element)
  assert.match(calShown, /2026 年 12 月/)
  assert.match(calShown, /日 一 二 三 四 五 六/)
  const dayNode = (label) => nodesOf(element).find((node) => node.type === 'button' && (node.props.children ?? [])[0] === label)
  const day3 = dayNode('3')
  assert.equal(typeof day3?.props?.onClick, 'function', '有日志的 12-03 应该是可点的')
  assert.equal(day3.props.disabled, false)
  const day10 = dayNode('10')
  assert.equal(day10?.props?.disabled, true, '没有日志的日期应该是灰的、点不动')
  assert.equal(day10?.props?.onClick, undefined)
  day3.props.onClick()
  await settle(6)
  const picked = textOf(element)
  assert.equal(/2026 年 12 月/.test(picked), false, '点完一天日历要收起来')
  assert.match(picked, /三号的日志/)

  // 待办面板能画出来（hooks 顺序、数据映射、勾选框都不出错）
  shim.dropSlots()
  globalThis.fetch = (url) => {
    if (String(url).includes('/api/todo')) {
      return Promise.resolve({ json: () => Promise.resolve({
        ok: true,
        date: '2026-12-04',
        tracks: [
          { id: 'life', title: '生活', pending: 0, total: 0 },
          { id: 'work', title: '工作', pending: 0, total: 0 },
          { id: 'project', title: '本项目', pending: 1, total: 1 },
          { id: 'daily', title: '当天', pending: 0, total: 0 },
        ],
        items: [{ track: 'project', id: 'ab12', status: 'pending', quadrant: 'q2', at: '2026-12-04 10:00', due: '2026-12-10', cat: '政治', content: '练判断题' }],
      }) })
    }
    return Promise.resolve({ json: () => Promise.resolve({ ok: true }) })
  }
  const todoPanel = todoHub.render({}).type
  let todoEl = null
  for (let round = 0; round < 4; round += 1) {
    shim.reset()
    todoEl = todoPanel({})
    for (const effect of shim.takeEffects()) effect()
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  assert.equal(todoEl.props.style.position, 'relative', '待办面板同样要压在宽度把手之上')
  const todoText = textOf(todoEl)
  assert.match(todoText, /本项目/)
  assert.match(todoText, /练判断题/)
  assert.match(todoText, /ab12/)
  assert.match(todoText, /显示已完成/)
  // 四象限：左栏过滤 + 条目上的象限名
  assert.match(todoText, /四象限/)
  assert.match(todoText, /重要且紧急/)
  assert.match(todoText, /重要不紧急/)
})

/** 找第一个「有 onClick 且自身文本含 needle」的节点，用来在替身里模拟点击。 */
function findClickable(node, needle) {
  let hit = null
  const walk = (current) => {
    if (hit !== null || current === null || current === undefined || typeof current !== 'object') return
    if (Array.isArray(current)) {
      for (const item of current) walk(item)
      return
    }
    if (typeof current.props?.onClick === 'function' && textOf(current).includes(needle)) {
      hit = current
      return
    }
    walk(current.props?.children)
  }
  walk(node)
  return hit
}

/** 收集树里所有带 borderTop 的样式对象，用来比对底栏高度。 */
function barsOf(node) {
  const out = []
  const walk = (current) => {
    if (current === null || current === undefined || current === false || typeof current !== 'object') return
    if (Array.isArray(current)) {
      for (const item of current) walk(item)
      return
    }
    const style = current.props?.style
    if (style !== undefined && style !== null && style.borderTop !== undefined) out.push(style)
    walk(current.props?.children)
  }
  walk(node)
  return out
}

/** 把元素树里的宿主节点全收集起来（用于找按钮、点按钮）。 */
function nodesOf(node, out = []) {
  if (node === null || node === undefined || node === false) return out
  if (typeof node === 'string' || typeof node === 'number') return out
  if (Array.isArray(node)) {
    for (const item of node) nodesOf(item, out)
    return out
  }
  if (typeof node.type === 'function') return nodesOf(node.type(node.props), out)
  out.push(node)
  nodesOf(node.props?.children ?? [], out)
  return out
}

test('客户端：设置分区九个内页，默认设置、点「技能」能切过去', async () => {
  const shim = createShim()
  let registered
  globalThis.window = {
    __ModuleLoader__: {
      load({ factory }) {
        registered = factory((id) => {
          assert.equal(id, 'react')
          return shim.React
        })
      },
    },
  }
  await import('file://' + CLIENT + '?v=' + Math.random())

  const registeredSlots = []
  registered.apply({
    slots: {
      inject(_name, cb) {
        cb()
        return () => {}
      },
      register(spec, render) {
        registeredSlots.push({ spec, render })
        return () => {}
      },
    },
    effect() {
      return () => {}
    },
  })

  const settings = registeredSlots.find((row) => row.spec.id === 'dsh-memory')
  assert.equal(settings.spec.label(), 'DSH记忆')

  globalThis.__probe = []
  globalThis.fetch = (url) => {
    if (globalThis.__probe) globalThis.__probe.push(String(url))
    const body = String(url).includes('/api/settings')
      ? { ok: true, cwd: 'D:/work', caps: { injected: 8, archive: 13 }, counts: { injected: 1, archive: 0 }, files: [{ rel: 'MEM/KEY_NOTE.md', title: '项目关键记忆', label: 'Timestamp list', inject: 'full', area: 'workspace-root' }], problems: [] }
      : String(url).includes('/api/skills')
        ? { ok: true, cwd: 'D:/work', count: 1, skills: [{ name: 'pdf-tools', description: '处理 PDF' }], suggestions: [{ id: 's1', name: 'csv-merge', description: '合并 CSV', reason: '常用' }] }
        : { ok: true }
    return Promise.resolve({ json: () => Promise.resolve(body) })
  }
  globalThis.document = { head: { appendChild() {} }, createElement: () => ({}) }
  globalThis.window.innerHeight = 900
  globalThis.window.addEventListener = () => {}
  globalThis.window.removeEventListener = () => {}

  const hub = settings.render({}).type
  assert.equal(typeof hub, 'function')

  // 渲染 + 跑 effect + 等 promise，直到稳定。注意：内页是函数组件，
  // 只有在 textOf/nodesOf 走到它时 hooks 才注册，所以先走一遍再取 effect。
  let element = null
  let idle = ''
  for (let round = 0; round < 4; round += 1) {
    shim.reset()
    element = hub({})
    idle = textOf(element)
    for (const effect of shim.takeEffects()) effect()
    await new Promise((resolve) => setTimeout(resolve, 5))
    shim.clearDirty()
  }
  for (const label of ['设置', '技能', '通知', '模型', '同步', '书签', '画板', '会话', '建议']) assert.match(idle, new RegExp(label))
  assert.match(idle, /上限：注入 1\/8/)
  assert.equal(globalThis.__probe.some((url) => url.includes('/api/settings')), true)

  // 点「技能」内页
  const tab = nodesOf(element).find((node) => node.type === 'button' && (node.props.children ?? []).includes('技能'))
  assert.equal(typeof tab?.props?.onClick, 'function')
  tab.props.onClick()
  let skills = ''
  for (let round = 0; round < 4; round += 1) {
    shim.reset()
    element = hub({})
    const rendered = textOf(element)
    if (round === 3) skills = rendered
    for (const effect of shim.takeEffects()) effect()
    await new Promise((resolve) => setTimeout(resolve, 5))
    shim.clearDirty()
  }
  assert.match(skills, /技能存在 <工作区>\/\.dsh\/skills\//)
  assert.match(skills, /pdf-tools/)
  assert.match(skills, /csv-merge/)
  assert.match(skills, /批准/)
  assert.equal(globalThis.__probe.some((url) => url.includes('/api/skills')), true)

  // 点「会话」与「建议」：新内页要能真的渲染出来（不能只有个 label）
  const clickTab = async (label) => {
    const button = nodesOf(element).find((node) => node.type === 'button' && (node.props.children ?? []).includes(label))
    assert.equal(typeof button?.props?.onClick, 'function', '找不到内页按钮 ' + label)
    button.props.onClick()
    let rendered = ''
    for (let round = 0; round < 4; round += 1) {
      shim.reset()
      element = hub({})
      const text = textOf(element)
      if (round === 3) rendered = text
      for (const effect of shim.takeEffects()) effect()
      await new Promise((resolve) => setTimeout(resolve, 5))
      shim.clearDirty()
    }
    return rendered
  }
  const sessions = await clickTab('会话')
  assert.match(sessions, /把一条消息投进选中的会话/)
  assert.match(sessions, /新建会话（默认关着/)
  assert.equal(globalThis.__probe.some((url) => url.includes('/api/session')), true)

  const advisor = await clickTab('建议')
  assert.match(advisor, /先排队，再决定要不要投进当前会话/)
  assert.match(advisor, /入队/)
  assert.equal(globalThis.__probe.some((url) => url.includes('/api/advisor')), true)
});

test('客户端：宿主还没升级（日志还是第五个分组）时，日志栏照样能用、树里不再重复显示', async () => {
  const shim = createShim()
  let registered
  globalThis.window = { __ModuleLoader__: { load({ factory }) { registered = factory(() => shim.React) } } }
  delete globalThis.__dshMemClientCache
  await import('file://' + CLIENT + '?v=' + Math.random())
  const slots = []
  registered.apply({
    slots: { inject(_name, cb) { cb(); return () => {} }, register(spec, render) { slots.push({ spec, render }); return () => {} } },
    effect() { return () => {} },
  })
  const panel = slots.find((row) => row.spec.id === 'memory-hub').render({}).type

  // 旧宿主的树：日志在主 groups 里当第五组，没有 tree.daily
  const LEGACY = {
    ok: true,
    cwd: 'D:/work',
    pending: 0,
    problems: [],
    groups: [
      { id: 'workspace', label: '本地记忆', files: [{ path: 'D:/work/MEM/KEY_NOTE.md', name: 'KEY_NOTE.md', rel: 'MEM/KEY_NOTE.md', format: 'timestamp', inject: 'full', title: '项目关键记忆' }] },
      { id: 'workspace-daily', label: '本地记忆-日志', files: [
        { path: 'D:/work/MEM/archive/daily/2026-12-03.md', name: '2026-12-03.md', rel: 'archive/daily/2026-12-03.md', title: '日志 2026-12-03', inject: 'none' },
        { path: 'D:/work/MEM/archive/daily/2026-12-04.md', name: '2026-12-04.md', rel: 'archive/daily/2026-12-04.md', title: '日志 2026-12-04', inject: 'none' },
      ] },
    ],
  }
  globalThis.fetch = (url) => {
    if (String(url).includes('/api/tree')) return Promise.resolve({ json: () => Promise.resolve(LEGACY) })
    if (String(url).includes('/api/pending')) return Promise.resolve({ json: () => Promise.resolve({ ok: true, count: 0, items: 0, groups: [] }) })
    if (String(url).includes('/api/file')) {
      const path = decodeURIComponent(String(url).split('path=')[1] ?? '')
      return Promise.resolve({ json: () => Promise.resolve({ ok: true, path, text: DAILY_TEXT[path] ?? '[09:00] 别的日志\n' }) })
    }
    return Promise.resolve({ json: () => Promise.resolve({ ok: true }) })
  }
  globalThis.document = { head: { appendChild() {} }, createElement: () => ({}) }
  globalThis.window.innerHeight = 900
  globalThis.window.addEventListener = () => {}
  globalThis.window.removeEventListener = () => {}
  globalThis.window.setTimeout = (fn) => setTimeout(fn, 0)
  globalThis.window.clearTimeout = (id) => clearTimeout(id)

  const settle = async (times) => {
    let element = null
    for (let round = 0; round < times; round += 1) {
      shim.reset()
      element = panel({})
      for (const effect of shim.takeEffects()) effect()
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    return element
  }
  let element = await settle(4)
  const shown = textOf(element)
  // 名字只出现一次：那一份就是左栏的日志栏，不是文件树里的分组
  assert.equal((shown.match(/本地记忆-日志/g) ?? []).length, 1)
  assert.match(shown, /2 份/)

  const bar = findClickable(element, '本地记忆-日志')
  assert.equal(typeof bar?.props?.onClick, 'function')
  bar.props.onClick()
  element = await settle(4)
  const daily = textOf(element)
  assert.match(daily, /日志 2026-12-04/)
  assert.match(daily, /四号的日志/)
  // 旧宿主没有 row.date：日期从文件名抠（2026-12-04.md），日历照样能用
  const legacyCal = findClickable(element, '日历')
  assert.equal(typeof legacyCal?.props?.onClick, 'function')
  legacyCal.props.onClick()
  element = await settle(4)
  assert.match(textOf(element), /2026 年 12 月/)
})
