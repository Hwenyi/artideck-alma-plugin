import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

process.chdir(fileURLToPath(new URL('../', import.meta.url)))
const repo = 'Innei/artideck'
const api = path => JSON.parse(execFileSync('gh', ['api', `repos/${repo}/${path}`], { maxBuffer: 32 << 20, timeout: 60000 }))
const blob = data => createHash('sha1').update(`blob ${data.length}\0`).update(data).digest('hex')
const stable = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/
const [mode = 'verify', requested, ...extra] = process.argv.slice(2)
assert(['verify', 'sync'].includes(mode) && !extra.length && (!requested || mode === 'sync'))
const current = JSON.parse(readFileSync('upstream/package.json')).version
assert.match(current, stable)
if (requested !== undefined) assert.match(requested, stable)
const target = mode === 'verify' ? current : requested
const release = api(target ? `releases/tags/v${target}` : 'releases/latest')
assert.equal(release.draft, false)
assert.equal(release.prerelease, false)
assert(release.published_at)
const version = release.tag_name.slice(1)
assert.match(version, stable)
assert.equal(release.tag_name, `v${target ?? version}`)
assert(version.localeCompare(current, 'en', { numeric: true }) >= 0, 'Downgrade blocked')
const commit = api(`commits/v${version}`).sha
assert.match(commit, /^[a-f0-9]{40}$/)
const response = api(`git/trees/${commit}?recursive=1`)
assert.equal(response.truncated, false)
const tree = new Map(response.tree.map(entry => [entry.path, entry]))
// Changes here require an explicit protocol review, even on a stable release.
const reviewed = {
  LICENSE: 'cfa4cc0c4f50b7c332505373f5095b9db4a00b30',
  'skills/artifacts/app': '8e3e25b9bfa91fe7dfc48818e4522714f1be9ccf',
  'hooks': '45f76d27743e29d4ee4918e905c134438566ac63',
  'hook/src': 'fb9d96b8c4d8e72f916131c89ef51fdbd582dd1d',
  'docs/integrations.md': '26a5db9e4065c412a12f988de82507acc10af192',
}
for (const [path, sha] of Object.entries(reviewed)) assert.equal(tree.get(path)?.sha, sha, `Review required: ${path}`)
function download(path) {
  const { sha } = tree.get(path)
  const result = api(`git/blobs/${sha}`)
  assert.equal(result.encoding, 'base64')
  const bytes = Buffer.from(result.content, 'base64')
  assert.equal(blob(bytes), sha, path)
  return bytes
}
const pkg = JSON.parse(download('package.json'))
assert.equal(pkg.name, 'adeck')
assert.equal(pkg.version, version)
const metadata = JSON.stringify({ private: true, name: pkg.name, version, repository: `https://github.com/${repo}`, commit }, null, 2) + '\n'
const files = [...tree.values()].filter(e => e.path === 'LICENSE' || (e.path.startsWith('skills/') && e.type !== 'tree'))
function inventory(dir, prefix = '') {
  assert(lstatSync(dir).isDirectory(), dir)
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = prefix + entry.name
    if (entry.isDirectory()) return inventory(join(dir, entry.name), path + '/')
    assert(entry.isFile(), path)
    return [path]
  })
}
const paths = files.map(e => e.path).sort()
// Pin the reviewed list independently of both the checkout and the next tag.
const inventoryText = paths.filter(p => p.startsWith('skills/')).map(p => `upstream/${p}\n`).join('')
assert.equal(createHash('sha256').update(inventoryText).digest('hex'),
  '48fc2acf2c270c382943c220211d3fa75bc0922fc1a7056b6761d0f3a2a3bbdd', 'Review skill and reference inventory')
assert.deepEqual(inventory('upstream').sort(), [...paths, 'package.json'].sort(), 'Resource inventory changed')
const names = paths.filter(p => p.endsWith('/SKILL.md')).map(p => p.split('/')[1])
assert.deepEqual(names, ['artifacts', 'brainstorming', 'design-system', 'executing-specs', 'interface-craft', 'product-structure', 'route', 'using-git-worktrees', 'verifying'])
const updating = mode === 'sync' && version !== current
const temp = updating ? mkdtempSync('scripts/.sync-') : null
const root = updating ? join(temp, 'candidate') : 'upstream'
try {
  for (const { path, type, mode, sha } of files) {
    assert(type === 'blob' && ['100644', '100755'].includes(mode), path)
    const local = readFileSync(join('upstream', path))
    const data = updating && blob(local) !== sha ? download(path) : local
    assert(data.length && blob(data) === sha, `Resource mismatch: ${path}`)
    if (path.endsWith('/SKILL.md')) assert(data.toString().startsWith(`---\nname: ${path.split('/')[1]}\ndescription: `), path)
    const file = join(root, path)
    if (updating) {
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, data)
      chmodSync(file, parseInt(mode, 8) & 0o777)
    }
    assert.equal(Boolean(lstatSync(file).mode & 0o100), mode === '100755', path)
  }
  if (updating) writeFileSync(join(root, 'package.json'), metadata)
  assert.equal(readFileSync(join(root, 'package.json'), 'utf8'), metadata, 'Upstream metadata or tag changed')
  execFileSync(process.execPath, ['scripts/protocol.mjs', root], { stdio: 'inherit', timeout: 30000, env: { PATH: process.env.PATH, HOME: process.env.HOME } })
  if (updating) {
    const backup = join(temp, 'previous')
    renameSync('upstream', backup)
    try { renameSync(root, 'upstream') } catch (error) {
      renameSync(backup, 'upstream')
      throw error
    }
    rmSync(backup, { recursive: true })
  }
  console.log(`Verified ${repo} v${version} ${commit}: ${names.length} skills, ${files.length - 1} resources, MIT, launcher, Hook and Integration`)
} finally {
  if (temp) {
    rmSync(root, { recursive: true, force: true })
    if (!readdirSync(temp).length) rmSync(temp, { recursive: true })
  }
}
