/**
 * 技能 / 通知 / 模型 / 同步：四个宿主模块的关键行为。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { bookmarksFile, boardsFile, listBoards, listBookmarks, runBookmarkAction, runCanvasAction, upsertBoard } from '../lib/bookmark.js'
import { resolveConfig } from '../lib/config.js'
import { apply } from '../lib/index.js'
import { renderSnapshot } from '../lib/snapshot.js'
import { readModels } from '../lib/models.js'
import { channelNames, findAttachment, listNotifications, runNotifyAction, sendThrough } from '../lib/notify.js'
import { decideSuggestion, deleteSkill, isSkillName, listSkills, readSkill, runSkillAction, skillRoot, suggestSkill, suggestionsFile, writeSkill } from '../lib/skill.js'
import { runSyncAction, syncStatus } from '../lib/sync.js'

function fixture() {
  const cwd = mkdtempSync(join(tmpdir(), 'feature-'))
  mkdirSync(join(cwd, 'MEM', 'archive'), { recursive: true })
  const globalDir = join(cwd, 'global_mem')
  mkdirSync(globalDir, { recursive: true })
  const config = resolveConfig({ globalDir })
  return { cwd, config, globalDir }
}

function hasGit() {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

test('技能：写到 .dsh/skills 下，读得回来，名字要 kebab-case', () => {
  const { cwd } = fixture()
  assert.equal(skillRoot(cwd), join(cwd, '.dsh', 'skills'))
  assert.equal(isSkillName('pdf-tools'), true)
  assert.equal(isSkillName('PDF_Tools'), false)
  assert.equal(isSkillName('2fast'), false)

  const created = writeSkill(cwd, { name: 'pdf-tools', description: '处理 PDF 的时候用', body: '# 用法\n\n先读再拆。' })
  assert.equal(created.created, true)
  const file = join(cwd, '.dsh', 'skills', 'pdf-tools', 'SKILL.md')
  assert.equal(existsSync(file), true)
  const text = readFileSync(file, 'utf8')
  assert.match(text, /^---\nname: pdf-tools\ndescription: 处理 PDF 的时候用\n---\n/)

  const rows = listSkills(cwd)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].name, 'pdf-tools')
  assert.equal(rows[0].description, '处理 PDF 的时候用')

  const skill = readSkill(cwd, 'pdf-tools')
  assert.match(skill.body, /先读再拆/)

  const again = writeSkill(cwd, { name: 'pdf-tools', description: '改过的描述', body: '正文改了' })
  assert.equal(again.created, false)
  assert.equal(readSkill(cwd, 'pdf-tools').description, '改过的描述')

  deleteSkill(cwd, 'pdf-tools')
  assert.equal(listSkills(cwd).length, 0)
  assert.throws(() => readSkill(cwd, 'pdf-tools'), /不存在/)
})

test('技能：建议进 JSONL，批准才写文件，拒绝不写', () => {
  const { cwd, config } = fixture()
  assert.equal(suggestionsFile(config, cwd), join(cwd, 'MEM', 'SUGGESTIONS.jsonl'))
  const first = suggestSkill(config, cwd, { name: 'git-bisect', description: '二分找坏提交', body: 'git bisect run …', reason: '老是手敲' })
  assert.equal(first.ok, true)
  const lines = readFileSync(suggestionsFile(config, cwd), 'utf8').trim().split('\n')
  assert.equal(lines.length, 1)
  assert.equal(JSON.parse(lines[0]).status, 'pending')
  assert.equal(existsSync(join(cwd, '.dsh', 'skills', 'git-bisect', 'SKILL.md')), false)

  decideSuggestion(config, cwd, first.id, true)
  assert.equal(existsSync(join(cwd, '.dsh', 'skills', 'git-bisect', 'SKILL.md')), true)

  const second = suggestSkill(config, cwd, { name: 'csv-merge', description: '合并 CSV', body: '按列合并' })
  decideSuggestion(config, cwd, second.id, false)
  assert.equal(existsSync(join(cwd, '.dsh', 'skills', 'csv-merge', 'SKILL.md')), false)
  const rows = runSkillAction(config, cwd, 'suggestions', {})
  assert.equal(rows.suggestions.filter((row) => row.status === 'pending').length, 0)
})

test('技能：坏名字与空正文都拒绝，动作表完整', () => {
  const { cwd, config } = fixture()
  const bad = runSkillAction(config, cwd, 'create', { name: 'Bad Name', description: 'x', body: 'y' })
  assert.equal(bad.ok, false)
  assert.match(bad.error, /E_SKILL_NAME/)
  const empty = runSkillAction(config, cwd, 'create', { name: 'ok-name', description: 'x', body: '   ' })
  assert.equal(empty.ok, false)
  assert.match(empty.error, /E_EMPTY_BODY/)
  const unknown = runSkillAction(config, cwd, 'nope', {})
  assert.equal(unknown.ok, false)
  assert.match(unknown.error, /未知动作/)
})

test('通知：web 渠道落盘、已读、删除；外部渠道没装就如实报错', async () => {
  const { cwd, config } = fixture()
  assert.deepEqual(channelNames(), [])
  const sent = await sendThrough(config, cwd, { content: '任务完成\n第二行', semantic: 'notify' })
  assert.equal(sent.ok, true)
  assert.equal(sent.results[0].channel, 'web')
  assert.equal(sent.results[0].ok, true)

  const listed = listNotifications(config, cwd)
  assert.equal(listed.total, 1)
  assert.equal(listed.unread, 1)
  assert.equal(listed.items[0].subject, '任务完成')

  const id = listed.items[0].id
  assert.equal(runNotifyAction(config, cwd, 'read', { id }).ok, true)
  assert.equal(listNotifications(config, cwd).unread, 0)

  const external = await sendThrough(config, cwd, { content: 'hi', channels: 'feishu', semantic: 'direct' })
  assert.equal(external.ok, false)
  assert.match(external.results[0].error, /渠道未注册/)

  assert.equal(runNotifyAction(config, cwd, 'remove', { id }).ok, true)
  assert.equal(listNotifications(config, cwd).total, 0)
  assert.equal(runNotifyAction(config, cwd, 'list', {}).ok, true)
})

test('通知：附件能落盘、能按 id 取回、删除连文件一起删', async () => {
  const { cwd, config } = fixture()
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')
  const sent = await sendThrough(config, cwd, { semantic: 'notify', content: '', attachments: [{ base64: png.toString('base64'), fileName: 'tiny.png', caption: '图' }] })
  assert.equal(sent.ok, true)

  const row = listNotifications(config, cwd).items[0]
  assert.equal(row.attachments.length, 1)
  assert.equal(row.attachments[0].mime, 'image/png')
  assert.equal(row.attachments[0].name, 'tiny.png')
  assert.equal(row.subject, 'tiny.png')

  const found = findAttachment(config, cwd, row.id, row.attachments[0].id)
  assert.equal(existsSync(found.path), true)
  assert.equal(readFileSync(found.path).length, png.length)
  assert.equal(findAttachment(config, cwd, row.id, 'nope'), undefined)

  runNotifyAction(config, cwd, 'remove', { id: row.id })
  assert.equal(existsSync(found.path), false)
  assert.equal(listNotifications(config, cwd).total, 0)
})

test('通知：path 来源能用，坏的来源如实报错', async () => {
  const { cwd, config } = fixture()
  const file = join(cwd, 'note.txt')
  writeFileSync(file, 'hello', 'utf8')
  const ok = await sendThrough(config, cwd, { semantic: 'direct', content: '给个文件', attachments: [{ path: file }] })
  assert.equal(ok.ok, true)
  const row = listNotifications(config, cwd).items[0]
  assert.equal(row.attachments[0].name, 'note.txt')
  assert.equal(row.attachments[0].mime, 'text/plain; charset=utf-8')

  const miss = await sendThrough(config, cwd, { semantic: 'direct', attachments: [{ path: join(cwd, 'nope.txt') }] })
  assert.equal(miss.ok, false)
  assert.match(miss.results[0].error, /文件不存在/)

  const empty = await sendThrough(config, cwd, { semantic: 'direct', attachments: [{ base64: '', fileName: 'x.txt' }] })
  assert.equal(empty.ok, false)
})

test('通知：正文为空不写盘', async () => {
  const { cwd, config } = fixture()
  const sent = await sendThrough(config, cwd, { content: '   ', semantic: 'notify' })
  assert.equal(sent.ok, false)
  assert.equal(listNotifications(config, cwd).total, 0)
})

test('装配：所有工具都能按宿主规则注册（output 必须带 render）', () => {
  const names = []
  const ctx = {
    tools: {
      register: (def) => {
        names.push(def.name)
        if (def.output !== undefined && typeof def.output.render !== 'function') {
          throw new TypeError('tool "' + def.name + '" must declare output { schema, render, presentationMeta? }')
        }
        return () => {}
      },
    },
    systemPrompt: { context: () => () => {} },
    webServer: { register: () => () => {} },
    effect: (fn) => {
      const dispose = fn()
      return typeof dispose === 'function' ? dispose : () => {}
    },
    get: () => undefined,
  }
  assert.doesNotThrow(() => apply(ctx, {}))
  assert.deepEqual(names, ['memory', 'memory_suggest', 'dtodo', 'skill_manage', 'de_notify', 'de_channel_send', 'de_models', 'dbookmark', 'dcanvas', 'de_session', 'dbroadcast', 'dadvisor'])
})

test('书签：加、列、删都落盘，空书签被拒', () => {
  const { cwd, config } = fixture()
  assert.equal(bookmarksFile(config, cwd), join(cwd, 'MEM', 'bookmarks', 'bookmarks.json'))
  const added = runBookmarkAction(config, cwd, 'add', { note: '这轮定了面板高度', sessionId: 'sess-1' })
  assert.equal(added.ok, true)
  runBookmarkAction(config, cwd, 'add', { excerpt: '原话摘录' })
  const rows = listBookmarks(config, cwd)
  assert.equal(rows.length, 2)
  assert.equal(rows[0].excerpt, '原话摘录')
  assert.equal(rows[1].sessionId, 'sess-1')

  const empty = runBookmarkAction(config, cwd, 'add', {})
  assert.equal(empty.ok, false)
  assert.match(empty.error, /E_EMPTY_NOTE/)

  assert.equal(runBookmarkAction(config, cwd, 'remove', { id: added.id }).ok, true)
  assert.equal(listBookmarks(config, cwd).length, 1)
  assert.equal(runBookmarkAction(config, cwd, 'remove', { id: 'nope' }).ok, false)
})

test('画板：节点连线能存能读，连线只留已有节点，坏 id 报错', () => {
  const { cwd, config } = fixture()
  assert.equal(boardsFile(config, cwd), join(cwd, 'MEM', 'canvas', 'boards.json'))
  const made = upsertBoard(config, cwd, {
    title: '记忆布局',
    nodes: [
      { id: 'a', text: '注入轨', x: 0, y: 0 },
      { id: 'b', text: '归档轨', x: 200, y: 0, kind: 'task' },
    ],
    edges: [{ from: 'a', to: 'b', label: '只给名字' }, { from: 'a', to: 'zzz' }],
  })
  assert.equal(made.ok, true)
  assert.equal(made.nodes, 2)
  assert.equal(made.edges, 1)

  const boards = listBoards(config, cwd)
  assert.equal(boards.length, 1)
  assert.equal(boards[0].title, '记忆布局')
  assert.equal(boards[0].nodes[1].kind, 'task')

  const got = runCanvasAction(config, cwd, 'get', { id: made.id })
  assert.equal(got.ok, true)
  assert.match(got.message, /注入轨/)

  const patched = upsertBoard(config, cwd, { id: made.id, title: '改过的标题', nodes: [{ id: 'a', text: '只剩一个' }] })
  assert.equal(patched.edges, 0)
  assert.equal(listBoards(config, cwd)[0].title, '改过的标题')

  assert.equal(runCanvasAction(config, cwd, 'upsert', { id: 'nope', title: 'x' }).ok, false)
  assert.equal(runCanvasAction(config, cwd, 'remove', { id: made.id }).ok, true)
  assert.equal(listBoards(config, cwd).length, 0)
})

test('注入：渐进披露按字数截断，并给出取全文的提示', () => {
  const { cwd, config } = fixture()
  writeFileSync(join(cwd, 'MEM', 'KEY_NOTE.md'), '<!-- dsh-memory-format: timestamp; stamp: date -->\n\n[2026-12-04] ' + '长'.repeat(80) + '\n', 'utf8')

  const full = renderSnapshot({ config, cwd })
  assert.equal(full.includes('长'.repeat(80)), true)
  assert.equal(full.includes('渐进披露'), false)

  const cut = renderSnapshot({ config: { ...config, snapshotEntryChars: 10 }, cwd })
  assert.equal(cut.includes('长'.repeat(80)), false)
  assert.equal(cut.includes('长'.repeat(20)), false)
  // 截断的是整条（含时间戳前缀），尾部补省略号
  assert.equal(cut.includes('- [2026-12-0……'), true)
  assert.match(cut, /渐进披露/)
  assert.match(cut, /action=expand/)
})

test('模型：宿主没 llm 就如实说没有，有就映射成供应商分组', async () => {
  const none = await readModels({})
  assert.equal(none.ok, false)
  assert.match(none.message, /宿主未暴露模型清单/)

  const fake = {
    get(name) {
      if (name !== 'llm') return undefined
      return {
        listProviders: () => [{ id: 'deepseek', name: 'DeepSeek' }, { id: 'other', name: '别的' }],
        listModels: async (provider) => (provider === 'deepseek'
          ? [{ provider: 'deepseek', id: 'deepseek-chat', name: 'DeepSeek Chat', inputModalities: ['text', 'image'] }]
          : []),
      }
    },
  }
  const all = await readModels(fake)
  assert.equal(all.ok, true)
  assert.equal(all.providers.length, 2)
  assert.equal(all.total, 1)
  assert.equal(all.providers[0].models[0].supportsImage, true)
  assert.match(all.message, /供应商 2 个，模型 1 个/)

  const only = await readModels(fake, { provider: 'deepseek' })
  assert.equal(only.providers.length, 1)
})

test('同步：不是 git 仓库就如实说，是仓库能只提交 MEM', { skip: hasGit() ? false : '本机没有 git' }, async () => {
  const { cwd, config } = fixture()
  const outside = await syncStatus(config, cwd)
  assert.equal(outside.isRepo, false)
  assert.match(outside.message, /不是 git 仓库/)

  execFileSync('git', ['init', '-q'], { cwd, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.name', 'test'], { cwd, stdio: 'ignore' })
  writeFileSync(join(cwd, 'MEM', 'KEY_NOTE.md'), '# 关键记忆\n', 'utf8')
  writeFileSync(join(cwd, 'README.md'), 'x\n', 'utf8')

  const dirty = await syncStatus(config, cwd)
  assert.equal(dirty.isRepo, true)
  assert.ok(dirty.files.some((row) => row.path.startsWith('MEM/')))
  assert.equal(dirty.files.some((row) => row.path === 'README.md'), false)

  const committed = await runSyncAction(config, cwd, 'commit', { message: '记忆' })
  assert.equal(committed.ok, true)
  assert.match(committed.message, /已提交/)
  const clean = await syncStatus(config, cwd)
  assert.equal(clean.files.length, 0)
  assert.equal(clean.lastCommit.includes('记忆'), true)
})
