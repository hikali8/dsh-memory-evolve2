/**
 * 记忆同步：条目 id、导出文档、按 id 合并（真同步的可单测部分）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { resolveConfig } from '../lib/config.js'
import { parseEntries, readText, stripMeta } from '../lib/entries.js'
import { ensureEntryId, idOf, newEntryId, withoutEntryId, withEntryId } from '../lib/entryid.js'
import { resolveFormat } from '../lib/format.js'
import { MemoryStore } from '../lib/store.js'
import { applySyncDoc, buildSyncDoc, memoryFileList, mergeEntryLists, planSyncDoc } from '../lib/syncdoc.js'
import { runSyncAction, syncExport, syncMerge } from '../lib/sync.js'

function fixture() {
  const cwd = mkdtempSync(join(tmpdir(), 'sync-'))
  mkdirSync(join(cwd, 'MEM', 'archive'), { recursive: true })
  const globalDir = join(cwd, 'global_mem')
  mkdirSync(globalDir, { recursive: true })
  const config = resolveConfig({ globalDir })
  return { cwd, config, globalDir }
}

test('条目 id：盖章位置、剥除、往返不变', () => {
  const dated = ensureEntryId('[2026-12-04] 甲')
  assert.match(dated, /^\[2026-12-04\] \[id:[0-9a-f]{8}\] 甲$/)
  assert.match(idOf(dated) ?? '', /^[0-9a-f]{8}$/)
  assert.equal(withoutEntryId(dated), '[2026-12-04] 甲')
  assert.equal(stripMeta(dated), '[2026-12-04] 甲')
  // 有时间也有 id 的注入形态：两者都被剥掉
  assert.equal(stripMeta(ensureEntryId('[08:12] 日志')), '[08:12] 日志')
  // 幂等：已经有 id 就不再盖
  assert.equal(ensureEntryId(dated), dated)
  // 同一个 id 换一句话，位置不变
  assert.equal(withEntryId('[2026-12-05] 乙', idOf(dated)), '[2026-12-05] [id:' + idOf(dated) + '] 乙')
  assert.notEqual(newEntryId('甲'), newEntryId('甲'))
})

test('条目 id：落盘、替换保住身份、注入看不见 id', () => {
  const { cwd, config } = fixture()
  const store = new MemoryStore(config)
  const spec = { target: 'key', cwd }
  store.add(spec, '甲')
  const first = store.entriesOf(spec)[0]
  const id = idOf(first)
  assert.match(id ?? '', /^[0-9a-f]{8}$/)
  store.replace(spec, '甲', '甲改过')
  assert.equal(idOf(store.entriesOf(spec)[0]), id)
  assert.match(stripMeta(store.entriesOf(spec)[0]), /甲改过/)
})

test('同步文档：导出带 id，按 id 合并去重、改写、记冲突', () => {
  const { cwd, config } = fixture()
  const store = new MemoryStore(config)
  store.add({ target: 'key', cwd }, '甲')
  store.add({ target: 'key', cwd }, '乙')
  store.add({ target: 'memory', cwd, date: undefined }, '全局丙')

  const files = memoryFileList(config, cwd)
  assert.equal(files.length, 2)
  const doc = buildSyncDoc(config, cwd, { host: 'A', now: new Date('2026-12-04T00:00:00Z') })
  assert.equal(doc.version, 1)
  assert.equal(doc.count, 3)
  const localKey = doc.files.find((row) => row.rel === 'KEY_NOTE.md')
  assert.equal(localKey.entries.every((row) => /^[0-9a-f]{8}$/.test(row.id)), true)
  assert.equal(localKey.entries.some((row) => row.text.includes('[id:')), false)

  // 同一份文档再并一次：一条不加（幂等）
  const plan0 = planSyncDoc(config, cwd, doc)
  assert.equal(plan0.added, 0)

  // 别人家加了新条目、改了一条：合并后新增 1、改写 1
  const target = localKey.entries[0]
  const incoming = {
    version: 1,
    files: [{ area: 'workspace', rel: 'KEY_NOTE.md', entries: [{ ...target, date: '2030-01-01', text: '[2030-01-01] ' + target.text.replace(/^\[[^\]]*\]\s*/, '') + '（别人改的）' }, { id: null, date: '2026-12-04', text: '[2026-12-04] 丁' }] }],
  }
  const plan = planSyncDoc(config, cwd, incoming)
  assert.equal(plan.added, 1)
  assert.equal(plan.updated, 1)
  assert.equal(plan.conflicts.length, 1)
  assert.equal(plan.conflicts[0].kept, 'incoming')

  const applied = applySyncDoc(config, cwd, incoming, { backupRoot: join(cwd, '临时', '记忆备份') })
  assert.equal(applied.added, 1)
  assert.equal(applied.updated, 1)
  const body = resolveFormat(readText(store.locate({ target: 'key', cwd }).file), 'timestamp', 'date').body
  const rows = parseEntries(body, 'timestamp')
  assert.equal(rows.length, 3)
  assert.equal(rows.some((row) => row.includes('（别人改的）')), true)
  assert.equal(idOf(rows[0]), target.id)
})

test('同步文档：旧的留本地时不动正文，只记冲突', () => {
  const local = ['[2026-12-04] [id:aaaa1111] 旧']
  const result = mergeEntryLists(local, [{ id: 'aaaa1111', date: '2020-01-01', text: '[2020-01-01] 更旧' }])
  assert.equal(result.updated, 0)
  assert.equal(result.entries[0], local[0])
  assert.equal(result.conflicts.length, 1)
  assert.equal(result.conflicts[0].kept, 'local')
})

test('同步：export 落盘到临时区，merge 能按文件路径读回；坏文档被拒', async () => {
  const { cwd, config } = fixture()
  new MemoryStore(config).add({ target: 'key', cwd }, '甲')
  const exported = await syncExport(config, cwd, { host: 'pc-a' })
  assert.equal(exported.ok, true)
  assert.equal(exported.path.includes(join('临时', '记忆同步')), true)
  const doc = JSON.parse(readFileSync(exported.path, 'utf8'))
  assert.equal(doc.files.length, 1)

  const merged = await syncMerge(config, cwd, { path: exported.path })
  assert.equal(merged.ok, true)
  assert.equal(merged.added, 0)
  assert.equal(merged.updated, 0)

  const bad = await syncMerge(config, cwd, { doc: { nope: 1 } })
  assert.equal(bad.ok, false)
  assert.match(bad.message, /不是一份记忆同步文档/)

  const viaAction = await runSyncAction(config, cwd, 'export', { host: 'pc-b' })
  assert.equal(viaAction.ok, true)
  const unknown = await runSyncAction(config, cwd, 'what', {})
  assert.equal(unknown.ok, false)
})

test('同步：文档里没有的文件会新建', () => {
  const { cwd, config } = fixture()
  const doc = { version: 1, files: [{ area: 'workspace', rel: 'archive/CRITERION.md', entries: [{ id: null, date: '2026-12-04', text: '[2026-12-04] 判据一条' }] }] }
  const plan = planSyncDoc(config, cwd, doc)
  assert.equal(plan.files.length, 1)
  assert.equal(plan.files[0].file, join(cwd, 'MEM', 'archive', 'CRITERION.md'))
  const applied = applySyncDoc(config, cwd, doc, {})
  assert.equal(applied.added, 1)
  assert.match(readFileSync(plan.files[0].file, 'utf8'), /#?|判据一条/)
})
