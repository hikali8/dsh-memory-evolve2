#!/usr/bin/env node
/**
 * dsh-memory-evolve2 — 旧记忆迁移脚本（只读源目录，可回滚）。
 *
 * 做的事：
 *   1. 整目录备份 <DSH_HOME>/memories/projects/<hash>/ -> <cwd>/临时/记忆迁移-<ts>/
 *   2. 预检目标文件（已存在则默认拒绝，--force 才覆盖）
 *   3. 拷贝 KEY.md -> MEM/KEY.md、KEY-archive.md -> MEM/archive/KEY-archive.md、
 *      MEMORY.md -> MEM/archive/LOG.md
 *   4. 建 <DSH_HOME>/memory/global_mem/ 与 archive/
 *   5. 逐文件校验（字节数 + 条目数）
 *
 * 用法：
 *   node scripts/migrate.mjs [--dry-run] [--force] [--cwd <path>] [--hash <12hex>] [--ds-home <path>]
 */
import { createHash } from 'node:crypto'
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

const argv = process.argv.slice(2)
const flag = (name) => argv.includes('--' + name)
const value = (name, fallback) => {
  const index = argv.indexOf('--' + name)
  return index >= 0 && argv[index + 1] !== undefined ? argv[index + 1] : fallback
}

const dryRun = flag('dry-run')
const force = flag('force')
const cwd = resolve(value('cwd', process.cwd()))
const home = resolve(value('ds-home', process.env.DSH_HOME || join(homedir(), '.dsh')))
const hash = value('hash', createHash('sha1').update(cwd).digest('hex').slice(0, 12))
const sourceDir = join(home, 'memories', 'projects', hash)
const workspaceDir = join(cwd, 'MEM')
const globalDir = join(home, 'memory', 'global_mem')
const stamp = new Date().toISOString().replace(/[:T]/g, '-').replace(/\..+$/, '')
const backupDir = join(cwd, '临时', '记忆迁移-' + stamp)

const plan = [
  { from: join(sourceDir, 'KEY.md'), to: join(workspaceDir, 'KEY.md'), label: '项目关键记忆' },
  { from: join(sourceDir, 'KEY-archive.md'), to: join(workspaceDir, 'archive', 'KEY-archive.md'), label: '项目关键记忆归档' },
  { from: join(sourceDir, 'MEMORY.md'), to: join(workspaceDir, 'archive', 'LOG.md'), label: '项目日志（改名 LOG.md）' },
]

function entriesOf(file) {
  try {
    return readFileSync(file, 'utf8').split('\n§\n').map((entry) => entry.trim()).filter(Boolean)
  } catch {
    return []
  }
}

function main() {
  console.log('cwd        :', cwd)
  console.log('DSH_HOME   :', home)
  console.log('项目哈希    :', hash + (value('hash', '') === '' ? '（按 cwd 的 sha1 前 12 位算）' : '（命令行指定）'))
  console.log('源目录      :', sourceDir, existsSync(sourceDir) ? '' : '（不存在！）')
  if (!existsSync(sourceDir)) {
    console.log('\n没有可迁移的源目录，退出（不建任何东西）。')
    process.exitCode = 2
    return
  }

  const conflicts = plan.filter((item) => existsSync(item.from) && existsSync(item.to))
  console.log('\n迁移计划：')
  for (const item of plan) {
    const exists = existsSync(item.from)
    const target = existsSync(item.to)
    console.log('  ' + (exists ? '有' : '缺') + '  ' + item.label)
    console.log('      ' + item.from + (exists ? '（' + statSync(item.from).size + ' 字节 / ' + entriesOf(item.from).length + ' 条）' : ''))
    console.log('   -> ' + item.to + (target ? '  ⚠ 目标已存在' : ''))
  }
  if (conflicts.length > 0 && !force) {
    console.log('\n目标文件已存在，默认拒绝覆盖（加 --force 才覆盖）。什么都没做。')
    process.exitCode = 3
    return
  }
  if (dryRun) {
    console.log('\n[--dry-run] 只打印，不写任何文件。备份目录将是：' + backupDir)
    return
  }

  mkdirSync(backupDir, { recursive: true })
  cpSync(sourceDir, join(backupDir, 'projects-' + hash), { recursive: true })
  console.log('\n① 已整目录备份 ->', join(backupDir, 'projects-' + hash))

  const copied = []
  for (const item of plan) {
    if (!existsSync(item.from)) {
      console.log('② 跳过（源不存在）：' + item.label)
      continue
    }
    mkdirSync(dirname(item.to), { recursive: true })
    copyFileSync(item.from, item.to)
    copied.push(item)
    console.log('② 已拷贝：' + item.label + ' -> ' + item.to)
  }

  for (const dir of [globalDir, join(globalDir, 'archive')]) {
    mkdirSync(dir, { recursive: true })
  }
  console.log('③ 已确保全局层目录存在：' + globalDir)

  let failed = 0
  console.log('\n④ 校验：')
  for (const item of copied) {
    const before = statSync(item.from).size
    const after = statSync(item.to).size
    const beforeEntries = entriesOf(item.from).length
    const afterEntries = entriesOf(item.to).length
    const ok = before === after && beforeEntries === afterEntries
    if (!ok) failed += 1
    console.log('  ' + (ok ? 'OK ' : 'FAIL') + ' ' + item.label + '：' + before + '/' + after + ' 字节，' + beforeEntries + '/' + afterEntries + ' 条')
  }

  console.log('\n备份目录：' + backupDir)
  console.log('源目录未改动、未删除（旧记忆仍完整保留在 ' + sourceDir + '）。')
  console.log(failed === 0 ? '\n迁移完成。' : '\n有 ' + failed + ' 项校验失败，请看上面的 FAIL 行。')
  if (failed !== 0) process.exitCode = 4
}

main()
