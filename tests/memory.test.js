import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveConfig } from '../lib/config.js'
import { composeFile, headerLine, readHeader, resolveFormat, stripHeader } from '../lib/format.js'
import { parseEntries, serializeEntries, stripMeta } from '../lib/entries.js'
import { idOf } from '../lib/entryid.js'
import { MemoryStore, inspectText } from '../lib/store.js'
import { ArchiveStore, archiveEntry, restoreEntry } from '../lib/archive.js'
import { memoryTool } from '../lib/tool.js'
import { scanMemory, trackLocation } from '../lib/paths.js'
import { renderSnapshot } from '../lib/snapshot.js'
import { confirmPending, discardPending, enqueue, listPending } from '../lib/pending.js'
import { WEB_PREFIX, applyWeb } from '../lib/web.js'
import { workspaceOfSession } from '../lib/index.js'

test('Web：路由前缀不许带结尾斜杠（宿主 prefix 匹配规则）', () => {
  assert.equal(WEB_PREFIX.endsWith('/'), false)
  assert.equal('/memory-evolve2/api/tree'.startsWith(WEB_PREFIX + '/'), true)
})

function fixture() {
  const cwd = mkdtempSync(join(tmpdir(), 'mem2-'))
  mkdirSync(join(cwd, 'MEM', 'archive'), { recursive: true })
  mkdirSync(join(cwd, 'MEM', 'daily'), { recursive: true })
  const globalDir = join(cwd, 'global_mem')
  mkdirSync(join(globalDir, 'archive'), { recursive: true })
  const config = resolveConfig({ globalDir })
  return { cwd, config, globalDir }
}

test('格式：声明行解析、嗅探、正文剥离', () => {
  const ordered = composeFile('1. 甲\n2. 乙\n', { format: 'ordered', stamp: 'off' })
  assert.match(ordered, /dsh-memory-format: ordered; stamp: off/)
  assert.equal(readHeader(ordered).format, 'ordered')
  assert.equal(readHeader(ordered).stamp, 'off')
  assert.equal(stripHeader(ordered), '1. 甲\n2. 乙\n')
  assert.equal(resolveFormat('1. 甲\n2. 乙\n').format, 'ordered')
  assert.equal(resolveFormat('- 甲\n- 乙\n').format, 'unordered')
  assert.equal(resolveFormat('[2026-01-01] 甲\n§\n[2026-01-02] 乙\n').format, 'timestamp')
  assert.equal(headerLine({ format: 'timestamp' }), '<!-- dsh-memory-format: timestamp -->')
})

test('条目：三种写法各自往返，编号与缩进不丢', () => {
  const entries = ['第一条', '第二条\n\n续段\n  缩进行']
  const ordered = serializeEntries(entries, 'ordered')
  assert.match(ordered, /^1\. 第一条/)
  assert.match(ordered, /^2\. 第二条/m)
  assert.deepEqual(parseEntries(ordered, 'ordered'), entries)
  const unordered = serializeEntries(entries, 'unordered')
  assert.match(unordered, /^- 第一条/)
  assert.deepEqual(parseEntries(unordered, 'unordered'), entries)
  const timed = serializeEntries(entries, 'timestamp')
  assert.deepEqual(parseEntries(timed, 'timestamp'), entries)
})

test('条目：有序文件里残留的 § 块也能读出来', () => {
  const mixed = '1. 甲\n§\n2. 乙\n\n丙段\n'
  const rows = parseEntries(mixed, 'ordered')
  assert.deepEqual(rows, ['甲', '乙\n\n丙段'])
})

test('存储：时间戳文件追加、替换、删除、查询', () => {
  const { cwd, config } = fixture()
  const store = new MemoryStore(config)
  const spec = { target: 'key', cwd }
  const loc = store.locate(spec)
  assert.match(loc.rel, /MEM\/KEY_NOTE\.md$/)
  store.add(spec, '甲')
  store.add(spec, '乙')
  assert.equal(store.entriesOf(spec).length, 2)
  // 落盘时代理会盖 [id:xxxxxxxx]（同步要用），注入与匹配都看不见它。
  assert.match(stripMeta(store.entriesOf(spec)[0]), /^\[\d{4}-\d{2}-\d{2}\] 甲$/)
  assert.match(idOf(store.entriesOf(spec)[0]) ?? '', /^[0-9a-f]{8}$/)
  const dup = store.add(spec, '甲')
  assert.equal(dup.duplicate, true)
  store.replace(spec, '乙', '丙')
  assert.equal(store.entriesOf(spec)[1].endsWith('丙'), true)
  store.remove(spec, '甲')
  assert.equal(store.entriesOf(spec).length, 1)
  assert.equal(store.list(spec, { filter: '丙' }).length, 1)
  assert.equal(readFileSync(loc.file, 'utf8').startsWith('<!-- dsh-memory-format: timestamp -->'), true)
})

test('存储：有序文件写入自动编号且不盖时间戳', () => {
  const { cwd, config } = fixture()
  const store = new MemoryStore(config)
  const spec = { target: 'priorities', cwd }
  store.add(spec, '规则甲')
  store.add(spec, '规则乙')
  const text = readFileSync(store.locate(spec).file, 'utf8')
  assert.match(text, /^1\. \[id:[0-9a-f]{8}\] 规则甲$/m)
  assert.match(text, /^2\. \[id:[0-9a-f]{8}\] 规则乙$/m)
  assert.equal(/\[\d{4}-\d{2}-\d{2}\]/.test(text), false)
  assert.equal(store.entriesOf(spec).length, 2)
})

test('存储：体检能认出空文件与编号断裂，且仍允许保存', () => {
  const issues = inspectText('<!-- dsh-memory-format: timestamp -->\n', '[2026-01-01] 甲\n', 'timestamp', 'date')
  assert.equal(issues.some((row) => row.level === 'error'), true)
  const ordered = inspectText('<!-- dsh-memory-format: ordered -->\n\n1. 甲\n3. 丙\n', '', 'ordered', 'off')
  assert.equal(ordered.some((row) => row.message.includes('编号不连续')), true)
  assert.equal(inspectText('<!-- dsh-memory-format: timestamp -->\n\n[2026-01-01] 甲\n', '', 'timestamp', 'date').length, 0)
})

test('存档：移入与移回都不丢条目，归档文件名跟着主轨改名', () => {
  const { cwd, config } = fixture()
  const store = new MemoryStore(config)
  const archive = new ArchiveStore(config)
  const spec = { target: 'key', cwd }
  store.add(spec, '要归档的条目')
  const archived = archiveEntry(store, archive, spec, '要归档的条目')
  assert.equal(archived.ok, true)
  assert.match(archived.archiveRel, /KEY_NOTE-archive\.md$/)
  assert.equal(store.entriesOf(spec).length, 0)
  assert.equal(archive.entriesOf(spec).length, 1)
  const restored = restoreEntry(store, archive, spec, '要归档的条目')
  assert.equal(restored.ok, true)
  assert.equal(store.entriesOf(spec).length, 1)
  assert.equal(archive.entriesOf(spec).length, 0)
})

test('路径：轨道落点、扫描分组、归档只注入名字', () => {
  const { cwd, config, globalDir } = fixture()
  assert.match(trackLocation(config, { target: 'user', cwd }).rel, /MEM\/archive\/USER_PROFILE\.md$/)
  assert.match(trackLocation(config, { target: 'criterion', cwd }).rel, /MEM\/archive\/CRITERION\.md$/)
  assert.match(trackLocation(config, { target: 'memory', cwd }).rel, /global_mem\/MEMORY\.md$/)
  assert.match(trackLocation(config, { target: 'globalUser', cwd }).rel, /global_mem\/USER\.md$/)
  writeFileSync(join(cwd, 'MEM', 'KEY_NOTE.md'), composeFile('[2026-01-01] 甲\n', { format: 'timestamp' }))
  writeFileSync(join(cwd, 'MEM', 'archive', 'CRITERION.md'), composeFile('[2026-01-01] 判据\n', { format: 'timestamp' }))
  writeFileSync(join(cwd, 'MEM', 'daily', '2026-01-01.md'), composeFile('[10:00] 流水\n', { format: 'timestamp', stamp: 'time' }))
  writeFileSync(join(globalDir, 'MEMORY.md'), composeFile('[2026-01-01] 全局\n', { format: 'timestamp' }))
  const scan = scanMemory(config, cwd)
  assert.deepEqual(scan.injected.map((row) => row.rel), ['global_mem/MEMORY.md', 'MEM/KEY_NOTE.md'])
  assert.deepEqual(scan.archive.map((row) => row.rel), ['MEM/archive/CRITERION.md'])
  assert.deepEqual(scan.problems, [])
})

test('路径：日志归归档（daily 落在 archive/ 下，不作为单独分组）', () => {
  const { cwd, config } = fixture()
  const loc = trackLocation(config, { target: 'daily', cwd, date: '2026-01-02' })
  assert.match(loc.rel, /MEM\/archive\/daily\/2026-01-02\.md$/)
  assert.equal(loc.inject, 'none')
})

test('路径：~/.dsh/sessions 目录名能还原成工作区路径', async () => {
  const mod = await import('../lib/index.js')
  assert.equal(mod.decodeWorkspaceDir('--D-~793A~4F8B~5DE5~4F5C~533A--'), 'D:/示例工作区')
})

test('路径：超过上限只告警不丢文件', () => {
  const { cwd, config } = fixture()
  // 注入上限是 8（本项目 + 全局合计）：8 个不告警，第 9 个才告警
  for (let i = 0; i < 8; i += 1) {
    writeFileSync(join(cwd, 'MEM', 'X' + i + '.md'), composeFile('[2026-01-01] 条目\n', { format: 'timestamp' }))
  }
  let scan = scanMemory(config, cwd)
  assert.equal(scan.injected.length, 8)
  assert.equal(scan.problems.some((row) => row.kind === 'cap'), false)
  writeFileSync(join(cwd, 'MEM', 'X8.md'), composeFile('[2026-01-01] 条目\n', { format: 'timestamp' }))
  scan = scanMemory(config, cwd)
  assert.equal(scan.injected.length, 9)
  assert.equal(scan.problems.some((row) => row.kind === 'cap'), true)
  assert.match(scan.problems.find((row) => row.kind === 'cap').message, /上限 8/)
})

test('注入：写法明示、声明行不进上下文、归档只出名字', () => {
  const { cwd, config } = fixture()
  writeFileSync(join(cwd, 'MEM', 'KEY_NOTE.md'), composeFile('[2026-01-01] 关键条目\n', { format: 'timestamp' }))
  writeFileSync(join(cwd, 'MEM', 'PRIORITIES.md'), composeFile('1. 规则甲\n', { format: 'ordered', stamp: 'off' }))
  writeFileSync(join(cwd, 'MEM', 'archive', 'USER_PROFILE.md'), composeFile('[2026-01-01] 档案正文\n', { format: 'timestamp' }))
  const text = renderSnapshot({ config, cwd, sessionId: 'session-x' })
  assert.match(text, /Timestamp list: MEM\/KEY_NOTE\.md/)
  assert.match(text, /Ordered list: MEM\/PRIORITIES\.md/)
  assert.match(text, /归档记忆/)
  assert.match(text, /MEM\/archive\/USER_PROFILE\.md/)
  assert.equal(text.includes('档案正文'), false)
  assert.equal(text.includes('dsh-memory-format: timestamp'), false)
  assert.equal(text.includes('{{'), false)
  assert.match(text, /session-x/)
})

test('队列：注入轨入队、同文件合并、确认才落盘、丢弃不写', async () => {
  const { cwd, config } = fixture()
  const store = new MemoryStore(config)
  const archive = new ArchiveStore(config)
  const tool = memoryTool({}, config, store, archive)
  const exec = { agent: { session: { header: { cwd } } } }

  const first = await tool.execute({ action: 'add', target: 'key', content: '甲条' }, exec)
  assert.equal(first.queued, true)
  assert.equal(existsSync(join(cwd, 'MEM', 'KEY_NOTE.md')), false)
  const second = await tool.execute({ action: 'add', target: 'key', content: '乙条' }, exec)
  assert.equal(second.pending, 1)
  assert.equal(listPending(config, cwd).items, 2)

  const confirmed = confirmPending(config, cwd, [])
  assert.equal(confirmed.written[0].added, 2)
  const text = readFileSync(join(cwd, 'MEM', 'KEY_NOTE.md'), 'utf8')
  assert.equal(text.includes('甲条') && text.includes('乙条'), true)
  assert.equal((text.match(/^\[\d{4}-\d{2}-\d{2}\]/gm) ?? []).length, 2)
  assert.equal(listPending(config, cwd).count, 0)

  await tool.execute({ action: 'add', target: 'scenario', content: '要丢弃的' }, exec)
  discardPending(config, cwd)
  assert.equal(existsSync(join(cwd, 'MEM', 'SCENARIO.md')), false)
})

test('队列：归档轨直接落盘，不进队列', async () => {
  const { cwd, config } = fixture()
  const store = new MemoryStore(config)
  const archive = new ArchiveStore(config)
  const tool = memoryTool({}, config, store, archive)
  const exec = { agent: { session: { header: { cwd } } } }
  const daily = await tool.execute({ action: 'add', target: 'daily', content: '流水一条' }, exec)
  assert.equal(daily.queued, undefined)
  assert.equal(listPending(config, cwd).count, 0)
  const today = readdirSync(join(cwd, 'MEM', 'archive', 'daily'))[0]
  assert.equal(readFileSync(join(cwd, 'MEM', 'archive', 'daily', today), 'utf8').includes('流水一条'), true)
  const invalid = await tool.execute({ action: 'add', target: 'project', content: '日志一条' }, exec)
  assert.equal(invalid.ok, false)
})

test('工具：files 列出写法，list 能查归档，未知轨报错', async () => {
  const { cwd, config } = fixture()
  const store = new MemoryStore(config)
  const archive = new ArchiveStore(config)
  const tool = memoryTool({}, config, store, archive)
  const exec = { agent: { session: { header: { cwd } } } }
  writeFileSync(join(cwd, 'MEM', 'KEY_NOTE.md'), composeFile('[2026-01-01] 甲\n', { format: 'timestamp' }))
  const files = await tool.execute({ action: 'files' }, exec)
  assert.equal(files.ok, true)
  assert.equal(files.entries.join('\n').includes('MEM/KEY_NOTE.md（timestamp'), true)
  store.add({ target: 'key', cwd }, '要进归档的')
  archiveEntry(store, archive, { target: 'key', cwd }, '要进归档的')
  const listed = await tool.execute({ action: 'list', target: 'key', archived: true }, exec)
  assert.equal(listed.ok, true)
  assert.equal(listed.entries[0].includes('要进归档的'), true)
  const bad = await tool.execute({ action: 'add', target: 'nope', content: 'x' }, exec)
  assert.equal(bad.ok, false)
  assert.match(bad.message, /E_TRACK_INVALID/)
})

test('Web：树/设置/读/存/守卫', async () => {
  const { cwd, config } = fixture()
  writeFileSync(join(cwd, 'MEM', 'KEY_NOTE.md'), composeFile('[2026-01-01] 甲\n', { format: 'timestamp' }))
  let handler
  const ctx = { webServer: { register: (route) => { handler = route.handler; return () => {} } }, effect: () => () => {} }
  applyWeb(ctx, config, { store: new MemoryStore(config), archive: new ArchiveStore(config), cwdIndex: { note() {}, current: () => cwd } })
  const call = (method, path, body) =>
    new Promise((resolve) => {
      const res = { writeHead(status) { this.status = status }, end(text) { resolve({ status: this.status, json: text ? JSON.parse(text) : null }) } }
      const chunks = body === undefined ? [] : [Buffer.from(JSON.stringify(body))]
      handler({ method, url: path, on: (ev, fn) => { if (ev === 'data') setTimeout(() => chunks.forEach((chunk) => fn(chunk)), 0); if (ev === 'end') setTimeout(fn, 1) } }, res)
    })
  const tree = await call('GET', '/memory-evolve2/api/tree')
  assert.equal(tree.json.ok, true)
  assert.equal(tree.json.groups.length, 4)
  assert.deepEqual(tree.json.groups.map((group) => group.label), ['本地记忆', '本地记忆-归档', '全局记忆', '全局记忆-归档'])
  // 日志不进文件树：单独一块给面板做「本地记忆-日志」栏
  assert.equal(Array.isArray(tree.json.daily.files), true)
  assert.equal(tree.json.daily.files.every((row) => row.rel.startsWith('archive/daily/')), true)
  const settings = await call('GET', '/memory-evolve2/api/settings')
  assert.equal(settings.json.ok, true)
  assert.equal(settings.json.files[0].format, 'timestamp')
  const read = await call('GET', '/memory-evolve2/api/file?path=' + encodeURIComponent(join(cwd, 'MEM', 'KEY_NOTE.md')))
  assert.equal(read.json.ok, true)
  const saved = await call('POST', '/memory-evolve2/api/file', { path: join(cwd, 'MEM', 'KEY_NOTE.md'), text: composeFile('[2026-01-01] 乙\n', { format: 'timestamp' }) })
  assert.equal(saved.json.ok, true)
  assert.equal(readFileSync(join(cwd, 'MEM', 'KEY_NOTE.md'), 'utf8').includes('乙'), true)
  const blocked = await call('GET', '/memory-evolve2/api/file?path=' + encodeURIComponent(join(cwd, '..', 'x.md')))
  assert.equal(blocked.json.ok, false)

  // 待办：左边是计数、右边是条目——接口必须把条目本身给出来（只给摘要就会「有 1 条但点开暂无条目」）
  writeFileSync(join(cwd, 'MEM', 'archive', 'TODO.md'), '<!-- dsh-memory-format: timestamp; stamp: dateTime -->\n\n[2026-01-02 10:00] [id: 37nr] [status: pending] [q2] [due: 2026-01-09] [cat: 插件]\n重启 dsh 后验收\n')
  const todo = await call('GET', '/memory-evolve2/api/todo?track=&all=0')
  assert.equal(todo.json.ok, true)
  assert.deepEqual(todo.json.tracks.map((row) => row.id), ['life', 'work', 'project', 'daily'])
  assert.equal(todo.json.tracks.find((row) => row.id === 'project').pending, 1)
  assert.equal(Array.isArray(todo.json.items), true)
  assert.equal(todo.json.items.length, 1)
  assert.equal(todo.json.items[0].track, 'project')
  assert.equal(todo.json.items[0].id, '37nr')
  assert.equal(todo.json.items[0].quadrant, 'q2')
  assert.equal(todo.json.items[0].content, '重启 dsh 后验收')
})

test('会话 id → 工作区：按 sessions/<编码工作区>/<会话 id> 反查', () => {
  const home = mkdtempSync(join(tmpdir(), 'dsh-home-'))
  const prev = process.env.DSH_HOME
  process.env.DSH_HOME = home
  try {
    const sessionId = '11111111-2222-3333-4444-555555555555'
    mkdirSync(join(home, 'sessions', '--D-other--', sessionId), { recursive: true })
    assert.equal(workspaceOfSession(sessionId), 'D:/other')
    assert.equal(workspaceOfSession('nope'), undefined)
    // 这个 id 来自客户端：路径穿越与分隔符一律拒绝
    assert.equal(workspaceOfSession('../etc'), undefined)
    assert.equal(workspaceOfSession('a/b'), undefined)
  } finally {
    if (prev === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prev
  }
})

test('Web：面板跟着会话走（带 session 就查那个会话的工作区）', async () => {
  const { cwd, config } = fixture()
  const other = mkdtempSync(join(tmpdir(), 'mem2-other-'))
  mkdirSync(join(other, 'MEM'), { recursive: true })
  writeFileSync(join(other, 'MEM', 'KEY_NOTE.md'), composeFile('[2026-02-02] 乙\n', { format: 'timestamp' }))
  let handler
  const ctx = { webServer: { register: (route) => { handler = route.handler; return () => {} } }, effect: () => () => {} }
  const deps = {
    store: new MemoryStore(config),
    archive: new ArchiveStore(config),
    cwdIndex: { note() {}, current() { return cwd }, workspaceOfSession(id) { return id === 'SID-OTHER' ? other : undefined } },
  }
  applyWeb(ctx, config, deps)
  const call = (path) =>
    new Promise((resolve) => {
      const res = { writeHead(status) { this.status = status }, end(text) { resolve({ status: this.status, json: text ? JSON.parse(text) : undefined }) } }
      handler({ method: 'GET', url: path, on: (ev, fn) => { if (ev === 'data') setTimeout(() => fn(Buffer.from('')), 0) } }, res)
    })
  const viaSession = await call('/memory-evolve2/api/tree?session=SID-OTHER')
  assert.equal(viaSession.json.ok, true)
  assert.equal(viaSession.json.cwd, other)
  assert.equal(viaSession.json.groups[0].files.some((row) => row.name === 'KEY_NOTE.md'), true)
  // 认不出的会话 id 退回老行为（上一次见到的 cwd），不许报错也不许给空
  const unknown = await call('/memory-evolve2/api/tree?session=UNKNOWN')
  assert.equal(unknown.json.ok, true)
  assert.equal(unknown.json.cwd, cwd)
})
