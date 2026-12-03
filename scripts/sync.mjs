#!/usr/bin/env node
/**
 * 把源码同步到 web profile 的安装副本（file: 依赖是实体拷贝，不会自动跟）。
 * 用法：node scripts/sync.mjs [--target <安装目录>]
 */
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = resolve(fileURLToPath(new URL('.', import.meta.url)), '..')
const args = process.argv.slice(2)
const at = args.indexOf('--target')
const target = at >= 0 ? resolve(args[at + 1]) : join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'profiles', 'web', 'node_modules', 'dsh-memory-evolve2')

if (!existsSync(target)) {
  console.error('找不到安装副本：' + target)
  process.exit(1)
}

const entries = ['lib', 'vendor', 'scripts', 'tests', 'docs', 'package.json', 'cordis.patch.yml', 'README.md', 'ROADMAP.md']
let copied = 0
for (const name of entries) {
  const from = join(here, name)
  if (!existsSync(from)) continue
  const to = join(target, name)
  if (name === 'lib' || name === 'vendor' || name === 'scripts' || name === 'tests' || name === 'docs') {
    rmSync(to, { recursive: true, force: true })
  } else {
    mkdirSync(dirname(to), { recursive: true })
  }
  cpSync(from, to, { recursive: true })
  copied += 1
}
console.log('已同步 ' + copied + ' 项到 ' + target)
