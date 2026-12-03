/**
 * 会话编排与广播：宿主 agents 服务可选读、边界规则、审计落盘、工具装配。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveConfig } from '../lib/config.js'
import {
  agentSummary,
  auditFile,
  broadcastTool,
  listSessions,
  makeUserMessage,
  runBroadcastAction,
  runSessionAction,
  sendToSession,
  sessionTool,
  tailSession,
} from '../lib/session.js'

function fixture() {
  const cwd = mkdtempSync(join(tmpdir(), 'session-'))
  mkdirSync(join(cwd, 'MEM'), { recursive: true })
  const config = resolveConfig({ globalDir: join(cwd, 'global_mem') })
  return { cwd, config }
}

function fakeAgent(id, cwd, status = 'idle') {
  const sent = []
  return {
    sent,
    agent: {
      status,
      session: {
        id,
        header: { cwd },
        deriveMessages: () => [
          { role: 'user', content: [{ type: 'text', text: '第一句' }] },
          { role: 'assistant', content: [{ type: 'text', text: '答一句' }, { type: 'thinking', text: '不看这个' }] },
        ],
      },
      followup: (message) => sent.push({ mode: 'followup', message }),
      steer: (message) => sent.push({ mode: 'steer', message }),
      inject: (message) => sent.push({ mode: 'inject', message }),
    },
  }
}

function ctxWith(agents) {
  const map = new Map(agents.map((row) => [row.agent.session.id, row.agent]))
  return { get: (name) => (name === 'agents' ? { list: () => agents.map((row) => row.agent), get: (id) => map.get(id) } : undefined) }
}

test('会话：没有 agents 服务时如实降级，不假装成功', () => {
  const bare = { get: () => undefined }
  const listed = listSessions(bare, { cwd: 'D:/x' })
  assert.equal(listed.ok, false)
  assert.equal(listed.available, false)
  assert.match(listed.message, /宿主没有 agents 服务/)
  return Promise.all([
    sendToSession(bare, { sessionId: 'a', text: 'x' }).then((r) => {
      assert.equal(r.ok, false)
      assert.match(r.message, /投不进去/)
    }),
    runSessionAction({}, bare, 'D:/x', 'send', { sessionId: 'a', text: 'x' }).then((r) => assert.equal(r.ok, false)),
    runBroadcastAction({}, bare, 'D:/x', 'send', { text: 'x' }).then((r) => {
      assert.equal(r.ok, false)
      assert.equal(r.available, false)
    }),
  ])
})

test('会话：只列本工作区、标出自己；摘要字段齐全', () => {
  const mine = fakeAgent('sess-a', 'D:/w', 'running')
  const other = fakeAgent('sess-b', 'D:/other')
  const ctx = ctxWith([mine, other])
  const rows = listSessions(ctx, { cwd: 'D:/w', selfId: 'sess-a' })
  assert.equal(rows.ok, true)
  assert.deepEqual(rows.sessions.map((row) => row.id), ['sess-a'])
  assert.equal(rows.sessions[0].self, true)
  assert.equal(rows.sessions[0].status, 'running')
  assert.equal(rows.sessions[0].sameWorkspace, true)
  const all = listSessions(ctx, { cwd: 'D:/w', includeCross: true })
  assert.equal(all.sessions.length, 2)
  assert.equal(all.sessions[1].sameWorkspace, false)
  assert.deepEqual(Object.keys(agentSummary(other.agent, { cwd: 'D:/w' })).sort(), ['cwd', 'id', 'sameWorkspace', 'self', 'status', 'title'])
})

test('会话：投放挡自己、挡跨工作区，三种方式各自走对入口', async () => {
  const mine = fakeAgent('sess-a', 'D:/w')
  const other = fakeAgent('sess-b', 'D:/other')
  const ctx = ctxWith([mine, other])
  const self = await sendToSession(ctx, { sessionId: 'sess-a', text: '喂', selfId: 'sess-a', cwd: 'D:/w' })
  assert.equal(self.ok, false)
  assert.match(self.message, /不给自己投/)
  const cross = await sendToSession(ctx, { sessionId: 'sess-b', text: '喂', cwd: 'D:/w' })
  assert.equal(cross.ok, false)
  assert.match(cross.message, /别的工作区/)
  const asked = await sendToSession(ctx, { sessionId: 'sess-b', text: '喂', cwd: 'D:/w', allowCrossWorkspace: true })
  assert.equal(asked.ok, true)
  assert.deepEqual(other.sent.map((row) => row.mode), ['followup'])
  const steered = await sendToSession(ctx, { sessionId: 'sess-b', text: '改方向', cwd: 'D:/w', allowCrossWorkspace: true, mode: 'steer' })
  assert.equal(steered.ok, true)
  assert.equal(other.sent[1].mode, 'steer')
  const injected = await sendToSession(ctx, { sessionId: 'sess-b', text: '背景', cwd: 'D:/w', allowCrossWorkspace: true, mode: 'inject' })
  assert.equal(injected.ok, true)
  assert.equal(other.sent[2].mode, 'inject')
  const message = await makeUserMessage('正文')
  assert.equal(message.role, 'user')
  assert.equal(message.content[0].text, '正文')
  const ghost = await sendToSession(ctx, { sessionId: 'nope', text: '喂', cwd: 'D:/w' })
  assert.equal(ghost.ok, false)
  assert.match(ghost.message, /没有这个活会话/)
})

test('会话：tail 只取文本块，坏会话报错', () => {
  const mine = fakeAgent('sess-a', 'D:/w')
  const ctx = ctxWith([mine])
  const tailed = tailSession(ctx, { sessionId: 'sess-a', limit: 5 })
  assert.equal(tailed.ok, true)
  assert.deepEqual(tailed.items.map((row) => row.text), ['第一句', '答一句'])
  assert.equal(tailSession(ctx, { sessionId: 'nope' }).ok, false)
})

test('广播：all 排除自己与别的工作区，审计落盘可回读', async () => {
  const { cwd, config } = fixture()
  const a = fakeAgent('sess-a', cwd)
  const b = fakeAgent('sess-b', cwd)
  const c = fakeAgent('sess-c', 'D:/other')
  const ctx = ctxWith([a, b, c])
  const sent = await runBroadcastAction(config, ctx, cwd, 'send', { text: '一起开工', targets: 'all', selfId: 'sess-a' })
  assert.equal(sent.ok, true)
  assert.equal(sent.sent, 1)
  assert.deepEqual(b.sent.map((row) => row.message.content[0].text), ['一起开工'])
  assert.equal(a.sent.length, 0)
  assert.equal(c.sent.length, 0)

  const one = await runBroadcastAction(config, ctx, cwd, 'send', { text: '单发', targets: ['sess-b'], selfId: 'sess-a' })
  assert.equal(one.sent, 1)
  const history = await runBroadcastAction(config, cwd === '' ? {} : ctx, cwd, 'history', { limit: 5 })
  assert.equal(history.ok, true)
  assert.equal(history.items.length, 2)
  assert.equal(history.items[0].text, '一起开工')
  const raw = readFileSync(auditFile(config, cwd, 'broadcast'), 'utf8')
  assert.equal(raw.trim().split('\n').length, 2)
  const empty = await runBroadcastAction(config, ctx, cwd, 'send', { text: '  ', targets: 'all' })
  assert.equal(empty.ok, false)
})

test('会话：新建默认关闭，打开但没有 agents 也如实报错', async () => {
  const { cwd, config } = fixture()
  const off = await runSessionAction(config, ctxWith([]), cwd, 'create', { cwd, text: 'x' })
  assert.equal(off.ok, false)
  assert.match(off.message, /allowSessionCreate/)
  const on = resolveConfig({ globalDir: join(cwd, 'global_mem'), allowSessionCreate: true })
  const noService = await runSessionAction(on, { get: () => undefined }, cwd, 'create', { cwd })
  assert.equal(noService.ok, false)
  assert.match(noService.message, /宿主没有 agents 服务/)
  const noCreate = await runSessionAction(on, ctxWith([]), cwd, 'create', {})
  assert.equal(noCreate.ok, false)
  assert.match(noCreate.message, /没有 create/)
  const noCwd = await runSessionAction(on, ctxWith([]), '', 'create', {})
  assert.equal(noCwd.ok, false)
  assert.match(noCwd.message, /没有 create/)
})

test('装配：两个新工具在带 agents 的宿主上也能注册并给出可读回执', async () => {
  const { cwd, config } = fixture()
  const a = fakeAgent('sess-a', cwd)
  const ctx = ctxWith([a])
  const tools = [sessionTool(ctx, config), broadcastTool(ctx, config)]
  assert.deepEqual(tools.map((row) => row.name), ['de_session', 'dbroadcast'])
  const exec = { agent: { session: { id: 'sess-a', header: { cwd } } } }
  const listed = await tools[0].execute({ action: 'list', includeCross: true }, exec)
  assert.equal(listed.ok, true)
  assert.match(listed.message, /sess-a/)
  const broadcast = await tools[1].execute({ action: 'sessions' }, exec)
  assert.equal(broadcast.ok, true)
  assert.match(broadcast.message, /自己/)
})
