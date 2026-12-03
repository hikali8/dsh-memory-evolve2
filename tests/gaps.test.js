/**
 * 缺口补齐：摘要注入、按 id 取全文、待办过期标记、格式规范化、简版全景、sessionImage 附件。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveConfig } from '../lib/config.js'
import { parseEntries, readText, stripMeta } from '../lib/entries.js'
import { ensureEntryId } from '../lib/entryid.js'
import { resolveFormat } from '../lib/format.js'
import { MemoryStore, normalizeFile } from '../lib/store.js'
import { renderSnapshot } from '../lib/snapshot.js'
import { addTodo, listTodos } from '../lib/todo.js'
import { layeredLayout } from '../lib/coi.js'
import { collectAttachments, resolveSessionImage } from '../lib/notify.js'
import { memoryTool } from '../lib/tool.js'

function fixture(extra = {}) {
  const cwd = mkdtempSync(join(tmpdir(), 'gaps-'))
  mkdirSync(join(cwd, 'MEM', 'archive'), { recursive: true })
  const config = resolveConfig({ globalDir: join(cwd, 'global_mem'), ...extra })
  return { cwd, config }
}

test('注入：摘要模式每条只给 id 与首行，并提示怎么取全文', () => {
  const { cwd, config } = fixture()
  const store = new MemoryStore(config)
  store.add({ target: 'key', cwd }, '第一条记忆的正文\n\n第二段：摘要模式下这段不该出现。')
  const full = renderSnapshot({ config, cwd })
  assert.match(full, /第一条记忆的正文/)
  const summaryConfig = resolveConfig({ globalDir: join(cwd, 'global_mem'), keyProgressiveDisclosure: 'summary' })
  const digest = renderSnapshot({ config: summaryConfig, cwd })
  const entry = store.entriesOf({ target: 'key', cwd })[0]
  assert.match(digest, /\[mem-[0-9a-f]{8}\]/)
  assert.equal(digest.includes('第二段'), false)
  assert.match(digest, /## 摘要注入/)
  // 与截断档不冲突：summary 优先
  const both = resolveConfig({ globalDir: join(cwd, 'global_mem'), keyProgressiveDisclosure: 'summary', snapshotEntryChars: 200 })
  assert.match(renderSnapshot({ config: both, cwd }), /## 摘要注入/)
  assert.equal(stripMeta(entry).startsWith('['), true)
  assert.throws(() => resolveConfig({ keyProgressiveDisclosure: 'digest' }), /off \/ summary/)
})

test('记忆工具：按 id 也能唯一命中（摘要注入只给 id）', async () => {
  const { cwd, config } = fixture()
  const store = new MemoryStore(config)
  store.add({ target: 'key', cwd }, '甲')
  const entry = store.entriesOf({ target: 'key', cwd })[0]
  const id = /\[id:([0-9a-f]{8})\]/.exec(entry)[1]
  const tool = memoryTool({}, config, store, undefined)
  const exec = { agent: { session: { header: { cwd } } } }
  const expanded = await tool.execute({ action: 'expand', target: 'key', match: 'mem-' + id }, exec)
  assert.equal(expanded.ok, true)
  assert.equal(stripMeta(expanded.entries[0]).includes('甲'), true)
  const byBracket = await tool.execute({ action: 'expand', target: 'key', match: '[id:' + id + ']' }, exec)
  assert.equal(byBracket.ok, true)
  const wrongId = await tool.execute({ action: 'expand', target: 'key', match: 'mem-deadbee1' }, exec)
  assert.equal(wrongId.ok, false)
})

test('待办：过期的标 overdue，未到期与已完成不标', () => {
  const { cwd, config } = fixture()
  addTodo(config, cwd, { track: 'project', content: '早该做的事', due: '2020-01-01' })
  addTodo(config, cwd, { track: 'project', content: '以后再说', due: '2999-01-01' })
  const done = addTodo(config, cwd, { track: 'project', content: '做完的事', due: '2020-01-01' })
  const { setTodoStatus } = require0('../lib/todo.js')
  setTodoStatus(config, cwd, { track: 'project', id: done.id, status: 'done' })
  const rows = listTodos(config, cwd, { track: 'project', all: true }).items
  const overdue = rows.filter((row) => row.overdue === true).map((row) => row.content)
  assert.deepEqual(overdue, ['早该做的事'])
  assert.equal(rows.every((row) => typeof row.today === 'string'), true)
})

test('规范化：编号重排、补声明行、条目数不变；有前言就拒绝', () => {
  const { cwd, config } = fixture()
  const file = join(cwd, 'MEM', 'PRIORITIES.md')
  writeFileSync(file, '1. 甲\n3. 乙\n', 'utf8')
  const result = normalizeFile(config, file, join(cwd, '临时', '记忆备份'))
  assert.equal(result.ok, true)
  const text = readFileSync(file, 'utf8')
  assert.match(text, /^<!-- dsh-memory-format: ordered -->/)
  assert.match(text, /^1\. \[id:[0-9a-f]{8}\] 甲$/m)
  assert.match(text, /^2\. \[id:[0-9a-f]{8}\] 乙$/m)

  // 时间戳文件的「前言」不会丢（整段就是一条），照常规范化
  const prose = join(cwd, 'MEM', 'SCENARIO.md')
  writeFileSync(prose, '开头一段不是条目的说明\n\n[2026-01-01] 甲\n', 'utf8')
  assert.equal(normalizeFile(config, prose, join(cwd, '临时', '记忆备份')).ok, true)
  assert.match(readText(prose), /开头一段/)

  // 列表式文件的前言会被重排吃掉 → 拒绝，文件不动
  const messy = join(cwd, 'MEM', 'LIST.md')
  writeFileSync(messy, '<!-- dsh-memory-format: ordered -->\n\n说明一段\n\n1. 甲\n', 'utf8')
  const refused = normalizeFile(config, messy, join(cwd, '临时', '记忆备份'))
  assert.equal(refused.ok, false)
  assert.match(refused.message, /前言|吃掉|不是条目的文字/)
  assert.match(readText(messy), /说明一段/)
})

test('简版全景：分层、环里的节点不丢、孤立节点也在图上', () => {
  const layout = layeredLayout({
    nodes: [{ id: 'a', text: 'A' }, { id: 'b', text: 'B' }, { id: 'c', text: 'C' }, { id: 'd', text: 'D' }],
    edges: [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }, { from: 'c', to: 'b' }],
  })
  const byId = new Map(layout.nodes.map((row) => [row.id, row]))
  assert.equal(byId.get('a').layer, 0)
  assert.equal(byId.get('b').layer, 1)
  assert.equal(byId.get('c').layer, 2)
  // d 没有入边 → 自己就是根，落在第 0 层（不是接在环后面）
  assert.equal(byId.get('d').layer, 0)
  assert.equal(layout.nodes.length, 4)
  // 纯环（没有根）：整圈节点当孤儿接到最后一层之后，一个都不丢
  const cyclic = layeredLayout({ nodes: [{ id: 'x' }, { id: 'y' }], edges: [{ from: 'x', to: 'y' }, { from: 'y', to: 'x' }] })
  assert.equal(cyclic.nodes.length, 2)
  assert.deepEqual(cyclic.nodes.map((row) => row.layer), [1, 1])
  assert.equal(cyclic.orphans, 2)
  assert.ok(layout.width > 0 && layout.height > 0)
  assert.equal(layeredLayout({ nodes: [], edges: [] }).nodes.length, 0)
})

test('附件：sessionImage 从会话里取最近一张图；缺服务时如实报错', async () => {
  const { cwd } = fixture()
  const image = join(cwd, 'pic.png')
  writeFileSync(image, Buffer.from([0x89, 0x50, 0x4e, 0x47]))
  const ref = { attachmentId: 'att-123456', mediaType: 'image/png', bytes: 4, width: 1, height: 1 }
  const agent = { session: { id: 'sess-a', header: { cwd }, deriveMessages: () => [{ role: 'user', content: [{ type: 'image', attachment: ref }] }] } }
  const ctx = {
    get: (name) => {
      if (name === 'agents') return { list: () => [agent], get: () => agent }
      if (name === 'attachments') return { imageHostPath: () => image }
      return undefined
    },
  }
  const found = resolveSessionImage(ctx, 'sess-a')
  assert.equal(found.mime, 'image/png')
  assert.equal(found.name.endsWith('.png'), true)
  assert.equal(resolveSessionImage({ get: () => undefined }, 'sess-a'), undefined)

  const config = resolveConfig({ globalDir: join(cwd, 'global_mem') })
  const collected = await collectAttachments(config, cwd, [{ sessionImage: true }], { resolveSessionImage: (opts) => resolveSessionImage(ctx, 'sess-a', opts) })
  assert.equal(collected.errors.length, 0)
  assert.equal(collected.saved.length, 1)
  assert.equal(collected.saved[0].mime, 'image/png')

  const missing = await collectAttachments(config, cwd, [{ sessionImage: true }], {})
  assert.match(missing.errors[0], /agents\+attachments/)
  const noImage = await collectAttachments(config, cwd, [{ sessionImage: true }], { resolveSessionImage: () => undefined })
  assert.match(noImage.errors[0], /没有找到图片/)
})

/** 小工具：避免顶部再引一行 import（require 模拟）。 */
function require0(spec) {
  return { setTodoStatus: setTodoStatusImpl }
}
import { setTodoStatus as setTodoStatusImpl } from '../lib/todo.js'
