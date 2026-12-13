#!/usr/bin/env node
// Checks the markdown templates of this repository.
//   node check-templates.mjs                 prose lines over 115 characters; CHANGELOG.md names the version
//   node check-templates.mjs --same <commit> files whose words differ from <commit>
import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(fileURLToPath(import.meta.url))
const templates = join(root, 'templates')
const LIMIT = 115

function markdownFiles(dir) {
  const out = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...markdownFiles(path))
    else if (entry.name.endsWith('.md')) out.push(path)
  }
  return out.sort()
}

const posix = (path) => relative(root, path).split('\\').join('/')

function wideLines(text) {
  const found = []
  const lines = text.split('\n')
  let fenced = false
  let frontMatter = lines[0].trimEnd() === '---'
  lines.forEach((raw, index) => {
    const line = raw.replace(/\r$/, '')
    if (frontMatter) {
      if (index > 0 && line.trimEnd() === '---') frontMatter = false
      return
    }
    if (/^\s*(```|~~~)/.test(line)) {
      fenced = !fenced
      return
    }
    if (fenced) return
    const trimmed = line.trimStart()
    if (trimmed.startsWith('|') || trimmed.startsWith('#')) return
    if (trimmed.startsWith('- [ ]') || trimmed.startsWith('- [x]')) return
    if (!trimmed.includes(' ')) return
    const length = [...line].length
    if (length > LIMIT) found.push({ line: index + 1, length })
  })
  return found
}

function checkWidth() {
  let failed = false
  for (const file of markdownFiles(templates)) {
    for (const { line, length } of wideLines(readFileSync(file, 'utf8'))) {
      console.log(`${posix(file)}:${line} ${length} characters`)
      failed = true
    }
  }
  return failed
}

const words = (text) => text.replace(/\s+/g, ' ')

function checkSame(commit) {
  let failed = false
  const present = new Set(markdownFiles(templates).map(posix))
  const listed = execFileSync('git', ['-C', root, 'ls-tree', '-r', '--name-only', commit, 'templates'], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
  for (const path of listed.split('\n')) {
    if (path.endsWith('.md') && !present.has(path)) {
      console.log(`${path} deleted since ${commit}`)
      failed = true
    }
  }
  for (const file of markdownFiles(templates)) {
    const path = posix(file)
    let before
    try {
      before = execFileSync('git', ['-C', root, 'show', `${commit}:${path}`], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        maxBuffer: 64 * 1024 * 1024,
      })
    } catch {
      console.log(`${path} not at ${commit}`)
      failed = true
      continue
    }
    if (words(before) !== words(readFileSync(file, 'utf8'))) {
      console.log(`${path} differs from ${commit}`)
      failed = true
    }
  }
  return failed
}

// A version without its entry in CHANGELOG.md is a release nobody can read about.
function checkVersion() {
  const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  const top = /^## (\S+)/m.exec(readFileSync(join(root, 'CHANGELOG.md'), 'utf8'))?.[1]
  if (top === version) return false
  console.log(`CHANGELOG.md starts with ${top ?? 'no entry'}, package.json says ${version}`)
  return true
}

const args = process.argv.slice(2)
let failed
if (args.length === 0) failed = [checkWidth(), checkVersion()].some(Boolean)
else if (args.length === 2 && args[0] === '--same') failed = checkSame(args[1])
else {
  console.error('usage: node check-templates.mjs [--same <commit>]')
  process.exit(2)
}
process.exit(failed ? 1 : 0)
