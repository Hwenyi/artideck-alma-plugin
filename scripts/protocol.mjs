import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join, resolve } from 'node:path'
import { once } from 'node:events'
import { spawn } from 'node:child_process'

const root = resolve(process.argv[2] ?? 'upstream')
const app = join(root, 'skills/artifacts/app')
const json = file => JSON.parse(readFileSync(file))
const { version } = json(join(root, 'package.json'))
const manifest = json('integration/integration.json')
assert.equal(manifest.manifest, 1)
assert.equal(manifest.name, 'artideck-alma')
assert.deepEqual(manifest.command, ['node', 'main.mjs'])
assert.deepEqual(manifest.conversation, { id: 'ALMA_THREAD_ID', turn: 'ALMA_MESSAGE_ID', envPrefix: 'ALMA_' })
const dir = resolve(mkdtempSync('scripts/.protocol-'))
const env = { PATH: process.env.PATH, HOME: dir, RYUGI_HOOK_BIN: join(dir, 'hook') }
const server = createServer()
try {
  const launch = spawnSync(process.execPath, [join(app, 'adeck.cjs'), '--ryugi-session', 'invalid', '--json'], { env, encoding: 'utf8', timeout: 3000 })
  assert(launch.status > 0 && /session binding is invalid/.test(launch.stdout + launch.stderr), launch.stdout + launch.stderr)
  const detected = execFileSync('bash', ['-c', 'source "$1/hook-bin.sh" && ryugi_plugin_version "$2"', '_', app, root], { env })
  assert.equal(detected.toString().trim(), version)
  writeFileSync(env.RYUGI_HOOK_BIN, '#!/bin/sh\nprintf "%s\\n" "$RYUGI_PLUGIN_ROOT" "$@"\ncat\n', { mode: 0o755 })
  const { hooks } = json(join(app, 'codex-hooks.json'))
  for (const event of ['SessionStart', 'UserPromptSubmit', 'SessionEnd', 'PreToolUse', 'PostToolUse', 'Stop']) {
    for (const { command } of hooks[event][0].hooks) {
      const args = command.split(' ').slice(1)
      const input = JSON.stringify({ hook_event_name: event })
      const out = execFileSync(join(app, 'codex-hook'), args, { env, input, timeout: 2000 })
      assert.equal(out.toString(), [root, ...args, input].join('\n'))
    }
  }
  const requests = []
  let result
  server.on('request', async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    requests.push([req.method, req.url, JSON.parse(body)])
    res.end(JSON.stringify({ result }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  copyFileSync('integration/main.mjs', join(dir, 'main.mjs'))
  writeFileSync(join(dir, 'session.json'), JSON.stringify({ port: server.address().port, instance: 'fixture' }))
  for (const [event, reply, code] of [['checked', 'ok', 0], ['feedback', 'ok', 0], ['feedback', 'busy', 75], ['feedback', 'unknown', 1]]) {
    result = reply
    const data = { project: dir, artifact: 'document/example', conversation: 'thread', title: 'Example',
      ...(event === 'checked' ? { turn: 'turn', url: 'http://localhost/example' } : { prompt: 'Review', comments: [{ id: 'a', text: 'Edit' }] }) }
    const child = spawn(process.execPath, ['main.mjs', event], { cwd: dir, env, timeout: 5000 })
    child.stdin.end(JSON.stringify(data))
    const [status] = await once(child, 'close')
    assert.equal(status, code, `${event} ${reply}`)
    assert.deepEqual(requests.splice(0), [['POST', '/api/plugins/execute-command', { commandId: 'artideck-alma.feedback', args: ['fixture', { event, ...data }] }]])
  }
} finally {
  server.close()
  rmSync(dir, { recursive: true, force: true })
}
