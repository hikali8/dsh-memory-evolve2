/**
 * 建议投递：入队、去重、删、投递默认关闭、投过的永不再投。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { advisorFile, advisorTool, deliverSuggestion, dropSuggestion, listSuggestions, pushSuggestion, runAdvisorAction, seenFile, suggestionId } from '../lib/advisor.js'
import { resolveConfig } from '../lib/config.js'

function fixture(extra = {}) {
  const cwd = mkdtempSync(join(tmpdir(), 'advisor-'))
  mkdirSync(join(cwd, 'MEM'), { recursive: true })
  const config = resolveConfig({ globalDir: join(cwd, 'global_mem'), ...extra })
  return { cwd, config }
}

function fakeCtx(id, cwd) {
  const sent = []
  const agent = {
    status: 'idle',
    session: { id, header: { cwd }, deriveMessages: () => [] },
    followup: (message) => sent.push(message),
    steer: (message) => sent.push(message),
    inject: (message) => sent.push(message),
  }
  return { sent, ctx: { get: (name) => (name === 'agents' ? { list: () => [agent], get: (wanted) => (wanted === id ? agent : undefined) } : undefined) } }
}

test('建议：入队、同正文去重、空的被拒', () => {
  const { cwd, config } = fixture()
  assert.equal(advisorFile(config, cwd), join(cwd, 'MEM', 'advisor', 'queue.json'))
  const pushed = pushSuggestion(config, cwd, { text: '把 P3 那条判据并过来', why: '重复了' })
  assert.equal(pushed.ok, true)
  assert.equal(pushed.id, suggestionId('把 P3 那条判据并过来'))
  assert.match(pushed.message, /已入队/)
  const again = pushSuggestion(config, cwd, { text: '把 P3 那条判据并过来' })
  assert.equal(again.duplicate, true)
  assert.equal(listSuggestions(config, cwd).length, 1)
  assert.throws(() => pushSuggestion(config, cwd, { text: '   ' }), /不能为空/)
  const body = JSON.parse(readFileSync(advisorFile(config, cwd), 'utf8'))
  assert.equal(body.items[0].delivered, false)
})

test('建议：删一条要 id 对得上', () => {
  const { cwd, config } = fixture()
  const pushed = pushSuggestion(config, cwd, { text: '甲' })
  assert.equal(dropSuggestion(config, cwd, 'nope').ok, false)
  assert.equal(dropSuggestion(config, cwd, pushed.id).ok, true)
  assert.equal(listSuggestions(config, cwd).length, 0)
})

test('建议：投递默认关闭、开了但没会话也如实报错', async () => {
  const { cwd, config } = fixture()
  pushSuggestion(config, cwd, { text: '甲' })
  const off = await deliverSuggestion({ get: () => undefined }, config, cwd, { selfId: 'sess-a' })
  assert.equal(off.ok, false)
  assert.match(off.message, /allowAdvisorDeliver/)
  const on = resolveConfig({ globalDir: join(cwd, 'global_mem'), allowAdvisorDeliver: true })
  const noId = await deliverSuggestion({ get: () => undefined }, on, cwd, { selfId: '' })
  assert.equal(noId.ok, false)
  assert.match(noId.message, /不知道当前会话 id/)
  const noService = await deliverSuggestion({ get: () => undefined }, on, cwd, { selfId: 'sess-a' })
  assert.equal(noService.ok, false)
  assert.match(noService.message, /投不进去/)
})

test('建议：开了投递就投进当前会话，同一条不会投第二次', async () => {
  const { cwd } = fixture()
  const config = resolveConfig({ globalDir: join(cwd, 'global_mem'), allowAdvisorDeliver: true })
  const pushed = pushSuggestion(config, cwd, { text: '检查一下批次表的题号', why: '缺章号' })
  const fake = fakeCtx('sess-a', cwd)
  const sent = await deliverSuggestion(fake.ctx, config, cwd, { selfId: 'sess-a' })
  assert.equal(sent.ok, true)
  assert.equal(fake.sent.length, 1)
  assert.match(fake.sent[0].content[0].text, /\[建议 [0-9a-f]{8}\] 检查一下批次表的题号/)
  assert.match(fake.sent[0].content[0].text, /为什么：缺章号/)
  const seen = JSON.parse(readFileSync(seenFile(config, cwd), 'utf8'))
  assert.deepEqual(seen.ids, [pushed.id])
  assert.equal(listSuggestions(config, cwd)[0].delivered, true)
  assert.equal(listSuggestions(config, cwd)[0].sessionId, 'sess-a')
  const twice = await deliverSuggestion(fake.ctx, config, cwd, { selfId: 'sess-a', id: pushed.id })
  assert.equal(twice.ok, false)
  assert.match(twice.message, /已经投过了/)
  assert.equal(fake.sent.length, 1)
})

test('建议：动作分派与工具 schema', async () => {
  const { cwd, config } = fixture()
  const listed = await runAdvisorAction({ get: () => undefined }, config, cwd, 'list', {})
  assert.equal(listed.ok, true)
  assert.match(listed.message, /还没有建议/)
  const pushed = await runAdvisorAction({ get: () => undefined }, config, cwd, 'push', { text: '乙' })
  assert.equal(pushed.ok, true)
  const unknown = await runAdvisorAction({ get: () => undefined }, config, cwd, 'what', {})
  assert.equal(unknown.ok, false)
  const tool = advisorTool({ get: () => undefined }, config)
  assert.equal(tool.name, 'dadvisor')
  assert.deepEqual(tool.parameters.properties.action.enum, ['push', 'list', 'drop', 'deliver'])
  const exec = { agent: { session: { id: 'sess-a', header: { cwd } } } }
  const viaTool = await tool.execute({ action: 'list' }, exec)
  assert.equal(viaTool.ok, true)
  assert.equal(viaTool.total, 1)
})
