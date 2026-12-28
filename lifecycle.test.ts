import { expect, test } from 'bun:test'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import upstream from './upstream/package.json'

// Start before almaDir and the module-level paths are evaluated, even in a shared test run.
if (!process.env.ARTIDECK_TEST_HOME) {
  test('isolated plugin lifecycle', async () => {
    const home = mkdtempSync(join(tmpdir(), 'artideck-test-'))
    try {
      const proc = Bun.spawn([process.execPath, 'test', import.meta.path], {
        env: { HOME: home, ARTIDECK_TEST_HOME: home, PATH: '/usr/bin:/bin', ALMA_PORT: '0' },
        stdout: 'inherit', stderr: 'inherit',
      })
      expect(await proc.exited).toBe(0)
    } finally { rmSync(home, { recursive: true, force: true }) }
  }, 15000)
} else {
  const home = process.env.ARTIDECK_TEST_HOME
  if (homedir() !== home || !/\/artideck-test-[\w-]+$/.test(home) || existsSync(join(home, '.config/alma'))) throw Error('Expected isolated HOME')
  const { activateMode } = await import('./mode')
  const { activateFeedback, connectFeedback } = await import('./feedback')
  const plugin = join(home, 'plugin'), skills = join(plugin, 'upstream/skills')
  const link = join(home, '.config/alma/skills/artideck')
  const hub = join(home, 'hub'), cli = join(home, 'cli')
  const handlers = new Map<string, any>(), notices: string[] = []
  const register = (id: string, value: any) => {
    if (handlers.has(id)) throw Error('duplicate ' + id)
    handlers.set(id, value)
    return { dispose: () => handlers.delete(id) }
  }
  let mode: string | undefined = 'Full', fail = false
  const ctx = {
    extensionPath: plugin, commands: { register }, events: { on: register },
    settings: { get: (key: string, fallback: any) => key === 'mode' ? mode : fallback, update: (_: string, value: string) => { mode = value } },
    storage: { local: { get: (_: string, fallback: any) => fallback } },
    ui: { showNotification: (text: string) => notices.push(text) },
  }
  const api = async (path: string) => {
    if (fail && path === 'skills/refresh') throw Error('refresh failed')
    return { skills: (existsSync(link) ? readdirSync(link) : []).filter(name => existsSync(join(link, name, 'SKILL.md')))
      .map(name => ({ name, enabled: true, path: join(link, name) })) }
  }
  cpSync(join(import.meta.dir, 'upstream/skills'), skills, { recursive: true })
  cpSync(join(import.meta.dir, 'integration'), join(plugin, 'integration'), { recursive: true })
  writeFileSync(cli, `#!/bin/sh
set -eu
cd "$HOME"
case "$2" in
  add) rm -rf hub; cp -R "$3" hub; if test -f lose; then exit 1; fi;;
  remove) if ! test -f stuck; then rm -rf hub; fi;;
  list) ;;
  *) exit 2;;
esac
if test "$2" = remove || test -d hub; then
  printf '{"data":{"integrations":[{"name":"artideck-alma","dir":"%s/hub"}]}}' "$HOME"
else
  printf '{"data":{"integrations":[]}}'
fi\n`, { mode: 0o700 })

  test('first activation loads Full even when the picker is dismissed', async () => {
    let prompts = 0
    const firstRun = { ...ctx,
      ui: { ...ctx.ui, showQuickPick: () => { prompts++ } },
    }
    for (const initial of [undefined, 'Not selected', '未选择']) {
      mode = initial
      const stop = await activateMode(firstRun, api)
      try {
        expect(mode).toBe('Full')
        expect(readlinkSync(link)).toBe(skills)
      } finally { await stop() }
    }
    expect(prompts).toBe(3)
  })

  test('Full follows additions and removals, startup failure retains the choice and removes broken links', async () => {
    const first = await activateMode(ctx, api)
    expect(readlinkSync(link)).toBe(skills)
    await first()
    rmSync(join(skills, 'design-system'), { recursive: true })
    mkdirSync(join(skills, 'extra'))
    writeFileSync(join(skills, 'extra/SKILL.md'), '---\nname: extra\n---\nNew skill')
    symlinkSync(skills, link)
    const stop = await activateMode(ctx, api)
    const names = (await api('skills')).skills.map(s => s.name)
    expect(names).toContain('extra')
    expect(names).not.toContain('design-system')
    const out: any = {}
    handlers.get('chat.system.transform')({ systemPrompt: '', threadId: 'a' }, out)
    expect(out.systemPrompt).toContain('Ryugi Workflows')
    await stop()
    symlinkSync(skills, link)
    fail = true
    const failed = await activateMode(ctx, api)
    expect(mode).toBe('Full')
    expect(existsSync(link)).toBe(false)
    expect(notices.at(-1)).toContain(upstream.version)
    await failed()
    fail = false
    const recovered = await activateMode(ctx, api)
    expect(readlinkSync(link)).toBe(skills)
    await recovered()
    expect(handlers.size).toBe(0)
  })

  test('cleanup survives refresh failure and preserves user paths', async () => {
    mode = 'Artifacts Only'
    const stop = await activateMode(ctx, api)
    const subset = readlinkSync(link)
    writeFileSync(join(subset, 'keep'), 'mine')
    fail = true
    await stop()
    expect(readdirSync(subset)).toEqual(['keep'])
    fail = false
    writeFileSync(link, 'mine')
    const blocked = await activateMode(ctx, api)
    await blocked()
    expect(readFileSync(link, 'utf8')).toBe('mine')
  })

  test('one restored board watcher ignores disabled history and stops before unregister', async () => {
    const doc = { project: home, artifact: 'artboard/example', conversation: 'A', sent: [] }
    const board = join(home, '.artideck/artifacts', doc.artifact)
    mkdirSync(board, { recursive: true })
    const submit = (id: string) => writeFileSync(join(board, 'comments.json'), JSON.stringify({ threads: [{
      id, anchor: { round: 'r', submit: true }, statusBy: 'human', messages: [{ author: 'human' }],
    }] }))
    let reads = 0
    const context = { ...ctx, storage: { local: { get: () => [doc, doc] } },
      chat: { getThread: async () => { reads++; return undefined } } }
    const start = () => connectFeedback(context, cli, async () => false, 'key', async () => {}, async () => { throw Error('unexpected delivery') })
    submit('history')
    const first = await start()
    submit('new')
    for (let n = 0; n < 30 && !reads; n++) await Bun.sleep(50)
    await Bun.sleep(450)
    expect(reads).toBe(1)
    await first()
    submit('disabled')
    const second = await start()
    await Bun.sleep(550)
    expect(reads).toBe(1)
    submit('later')
    for (let n = 0; n < 30 && reads === 1; n++) await Bun.sleep(50)
    await second()
    expect(reads).toBe(2)
    expect(handlers.size).toBe(0)
  }, 7000)

  test('registration rotates on restart, rolls back partial failures and preserves foreign files', async () => {
    const start = () => activateFeedback(ctx, cli, async () => true)
    const session = () => JSON.parse(readFileSync(join(hub, 'session.json'), 'utf8')).instance
    const stop = await start()
    const key = session(), old = handlers.get('feedback').handler
    const snapshot = join(home, 'snapshot')
    cpSync(hub, snapshot, { recursive: true })
    await stop()
    expect(await old(key, {})).toBe('invalid')
    expect(existsSync(hub)).toBe(false)
    cpSync(snapshot, hub, { recursive: true })
    const again = await start()
    expect(session()).not.toBe(key)
    expect(await handlers.get('feedback').handler(key, {})).toBe('invalid')
    expect(readdirSync(hub).sort()).toEqual(['integration.json', 'main.mjs', 'session.json'])
    writeFileSync(join(home, 'stuck'), '')
    await expect(again()).rejects.toThrow('回传副本未注销')
    expect(existsSync(hub)).toBe(true)
    rmSync(join(home, 'stuck'))
    writeFileSync(join(home, 'lose'), '')
    await expect(start()).rejects.toThrow('重新启用')
    expect(existsSync(hub)).toBe(false)
    rmSync(join(home, 'lose'))
    await expect(activateFeedback({ ...ctx, events: { on() { throw Error('failed hook') } } }, cli, async () => true)).rejects.toThrow('failed hook')
    expect(existsSync(hub)).toBe(false)
    expect(handlers.size).toBe(0)
    const final = await start()
    writeFileSync(join(hub, 'keep'), 'mine')
    await expect(final()).rejects.toThrow('已保留')
    await expect(start()).rejects.toThrow('已保留')
    expect(readFileSync(join(hub, 'keep'), 'utf8')).toBe('mine')
  })
}
