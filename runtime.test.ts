import { expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { prepareRuntime } from './runtime'
import { withWriter } from './writer'

function fake(cli: string, version: string) {
  mkdirSync(dirname(cli), { recursive: true })
  const data = { version, capabilities: ['reviewBundlesV1'] }
  const result = { schema: 'ryugi.cli/v1', command: 'version', outcome: 'success', data }
  writeFileSync(cli, `#!/bin/sh\nif [ "$1" = --version ]; then echo '${JSON.stringify(result)}'; else echo "${version}:$1:$RYUGI_WRITER_AGENT"; fi\n`, { mode: 0o700 })
}

test('compatible installed CLI wins, incompatible CLI falls back offline for both skill entry points', async () => {
  const home = mkdtempSync(join(tmpdir(), "alma's runtime "))
  try {
    const installed = join(home, '.local/bin/adeck')
    const cached = join(home, '.config/alma/artideck-alma/runtime/adeck')
    fake(installed, '2.3.15')
    fake(cached, '2.3.18')
    expect((await prepareRuntime(home, home, '')).cli).toBe(installed)
    fake(installed, '3.0.0')
    const runtime = await prepareRuntime(home, home, '')
    expect(runtime.warning).toContain('3.0.0')
    expect(runtime.cli).toBe(cached)
    const cmd = withWriter('adeck start && node "/skill path/artifacts/app/adeck.cjs" check', runtime.cli)
    expect(execFileSync('/bin/bash', ['-c', cmd], { encoding: 'utf8' })).toBe('2.3.18:start:Alma\n2.3.18:check:Alma\n')
    rmSync(cached)
    await expect(prepareRuntime(home, home, '')).rejects.toThrow('私有运行时不可用')
  } finally { rmSync(home, { recursive: true, force: true }) }
})
