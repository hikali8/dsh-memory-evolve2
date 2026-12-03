/**
 * 待办（dtodo）：四轨落点、条目往返、增删改查。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveConfig } from '../lib/config.js'
import { addTodo, composeTodoFile, listTodos, parseTodoText, removeTodo, runTodoAction, setTodoStatus, todoFile, todoTool, updateTodo } from '../lib/todo.js'

function fixture() {
  const cwd = mkdtempSync(join(tmpdir(), 'todo2-'))
  mkdirSync(join(cwd, 'MEM', 'archive'), { recursive: true })
  const globalDir = join(cwd, 'global_mem')
  mkdirSync(globalDir, { recursive: true })
  const config = resolveConfig({ globalDir })
  return { cwd, config, globalDir }
}

test('待办：条目往返不丢字段，§ 分隔', () => {
  const items = [
    { at: '2026-12-04 10:00', id: 'ab12', status: 'pending', due: '2026-12-10', cat: '数学', content: '看完第 16 讲\n第二行' },
    { at: '2026-12-04 11:00', id: 'cd34', status: 'done', due: '', cat: '', content: '买菜' },
  ]
  const text = composeTodoFile(items)
  assert.match(text, /dsh-memory-format: timestamp/)
  assert.match(text, /^§$/m)
  const back = parseTodoText(text)
  assert.equal(back.length, 2)
  assert.equal(back[0].id, 'ab12')
  assert.equal(back[0].due, '2026-12-10')
  assert.equal(back[0].cat, '数学')
  assert.equal(back[0].content, '看完第 16 讲\n第二行')
  assert.equal(back[1].status, 'done')
})

test('待办：四条轨各自落在该在的地方', () => {
  const { cwd, config, globalDir } = fixture()
  assert.equal(todoFile(config, 'life', cwd), join(globalDir, 'TODO-life.md'))
  assert.equal(todoFile(config, 'work', cwd), join(globalDir, 'TODO-work.md'))
  assert.equal(todoFile(config, 'project', cwd), join(cwd, 'MEM', 'archive', 'TODO.md'))
  assert.equal(todoFile(config, 'daily', cwd, '2026-12-04'), join(cwd, 'MEM', 'archive', 'daily', '2026-12-04.todo.md'))
})

test('待办：加、勾选、改、删都能落盘', () => {
  const { cwd, config } = fixture()
  const added = addTodo(config, cwd, { track: 'project', content: '练判断题', due: '2026-12-05', cat: '政治' })
  assert.equal(added.ok, true)
  const file = join(cwd, 'MEM', 'archive', 'TODO.md')
  assert.equal(readFileSync(file, 'utf8').includes('练判断题'), true)

  const listed = listTodos(config, cwd, { track: 'project' })
  assert.equal(listed.items.length, 1)
  assert.equal(listed.items[0].id, added.id)

  const done = setTodoStatus(config, cwd, { id: added.id, status: 'done' })
  assert.equal(done.ok, true)
  assert.equal(listTodos(config, cwd, { track: 'project' }).items.length, 0)
  assert.equal(listTodos(config, cwd, { track: 'project', all: true }).items.length, 1)

  const updated = updateTodo(config, cwd, { id: added.id, content: '练判断题（改）' })
  assert.equal(updated.ok, true)
  assert.equal(readFileSync(file, 'utf8').includes('练判断题（改）'), true)

  const removed = removeTodo(config, cwd, { id: added.id })
  assert.equal(removed.ok, true)
  assert.equal(listTodos(config, cwd, { track: 'project', all: true }).items.length, 0)
})

test('待办：list 默认只给未完成、到期在前；工具描述与动作齐全', () => {
  const { cwd, config } = fixture()
  addTodo(config, cwd, { track: 'project', content: '后做的' })
  addTodo(config, cwd, { track: 'project', content: '有到期的', due: '2026-12-01' })
  const later = addTodo(config, cwd, { track: 'project', content: '已完成的' })
  setTodoStatus(config, cwd, { id: later.id, status: 'done' })

  const listing = runTodoAction(config, cwd, 'list', {})
  assert.equal(listing.ok, true)
  assert.equal(listing.items === undefined, true)
  assert.match(listing.message, /未完成 2 条/)
  assert.equal(listing.message.indexOf('有到期的') < listing.message.indexOf('后做的'), true)

  const tool = todoTool(config)
  assert.equal(tool.name, 'dtodo')
  assert.deepEqual(tool.parameters.properties.action.enum, ['list', 'add', 'done', 'undo', 'update', 'remove', 'clear'])
})

test('待办：未知轨与空正文都拒绝，跨轨按 id 也能找到', async () => {
  const { cwd, config } = fixture()
  assert.equal(addTodo(config, cwd, { track: 'life', content: '全局一条' }).ok, true)
  assert.equal(addTodo(config, cwd, { track: 'nope', content: 'x' }).ok, false)
  assert.equal(addTodo(config, cwd, { track: 'project', content: '   ' }).ok, false)

  const life = listTodos(config, cwd, { track: 'life' }).items[0]
  const done = await todoTool(config).execute({ action: 'done', id: life.id, cwd }, {})
  assert.equal(done.ok, true)
  assert.equal(done.track, 'life')
  assert.equal(listTodos(config, cwd, { track: 'life' }).items.length, 0)
})

test('待办：四象限能盖上去、读得回来、能过滤、能改掉', () => {
  const items = [{ at: '2026-12-04 10:00', id: 'ab12', status: 'pending', quadrant: 'q2', due: '', cat: '', content: '写文档' }]
  const back = parseTodoText(composeTodoFile(items))
  assert.equal(back.length, 1)
  assert.equal(back[0].quadrant, 'q2')
  assert.match(composeTodoFile(items), /\[id: ab12\] \[status: pending\] \[q2\]/)

  const { cwd, config } = fixture()
  const urgent = addTodo(config, cwd, { track: 'project', content: '交作业', important: true, urgent: true })
  const later = addTodo(config, cwd, { track: 'project', content: '整理笔记', important: true })
  const plain = addTodo(config, cwd, { track: 'project', content: '随便看看' })
  assert.equal(urgent.item.quadrant, 'q1')
  assert.equal(later.item.quadrant, 'q2')
  assert.equal(plain.item.quadrant, '')

  const only2 = listTodos(config, cwd, { track: 'project', quadrant: 'q2' })
  assert.equal(only2.items.length, 1)
  assert.equal(only2.items[0].id, later.id)

  const all = listTodos(config, cwd, { track: 'project' })
  assert.equal(all.items.length, 3)
  // 同到期时按象限排：q1 在 q2 前，q2 在没分类前
  assert.deepEqual(all.items.map((item) => item.id), [urgent.id, later.id, plain.id])

  updateTodo(config, cwd, { track: 'project', id: later.id, quadrant: '' })
  assert.equal(listTodos(config, cwd, { track: 'project', quadrant: 'q2' }).items.length, 0)
})
