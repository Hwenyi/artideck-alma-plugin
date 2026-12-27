import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import upstream from './upstream/package.json'

const run = promisify(execFile)
export const quote = (s: string) => `'${s.replaceAll("'", "'\\''")}'`

async function probe(file: string, env: NodeJS.ProcessEnv, launcher?: string) {
  const args = ['--version', '--format', 'json']
  if (launcher) args.unshift(launcher)
  const { stdout } = await run(file, args, { env, timeout: launcher ? 90000 : 5000 })
  const { schema, command, outcome, data } = JSON.parse(stdout)
  const version = data?.version
  const [major, minor] = upstream.version.split('.')
  if (schema !== 'ryugi.cli/v1' || command !== 'version' || outcome !== 'success' ||
      !Array.isArray(data?.capabilities) || !data.capabilities.includes('reviewBundlesV1') ||
      !/^\d+\.\d+\.\d+$/.test(version) || !version.startsWith(`${major}.${minor}.`) || Number(version.split('.')[2]) < 15)
    throw Error(`CLI ${version ?? '未知'} 与 Skills ${upstream.version} 不兼容`)
  return version as string
}

export async function prepareRuntime(extension: string, home = homedir(), path = process.env.PATH ?? '') {
  const root = join(home, '.config/alma/artideck-alma/runtime')
  const dirs = [join(home, '.local/bin'), ...path.split(':').filter(isAbsolute)]
  const env = { ...process.env, PATH: path, RYUGI_NO_UPDATE_CHECK: '1' }
  let warning = ''
  for (const dir of new Set(dirs)) {
    const cli = join(dir, 'adeck')
    if (!existsSync(cli) || dir === root) continue
    try {
      const version = await probe(cli, env)
      return { cli, version, warning, private: false }
    } catch (e) { warning = (e as Error).message.split('\n')[0] }
  }

  // The official launcher resolves npm latest and clears writer identity. Use it
  // only to bootstrap, then pin the validated npm executable for this session.
  const isolated = { HOME: root, XDG_CACHE_HOME: join(root, 'cache'), XDG_CONFIG_HOME: join(root, 'config'),
    XDG_DATA_HOME: join(root, 'data'), XDG_STATE_HOME: join(root, 'state'), npm_config_cache: join(root, 'npm'),
    RYUGI_RUNTIME_DIR: join(root, 'run'), RYUGI_SERVER_HOME: join(root, 'server'), RYUGI_NO_UPDATE_CHECK: '1' }
  try {
    const cli = join(root, 'adeck')
    if (existsSync(cli)) {
      const version = await probe(cli, env).catch(() => undefined)
      if (version) return { cli, version, warning, private: true }
    }
    mkdirSync(root, { recursive: true, mode: 0o700 })
    const bootstrap: NodeJS.ProcessEnv = { ...env, ...isolated, npm_config_ignore_scripts: 'true',
      RYUGI_DEV_LINK: '/dev/null', RYUGI_HOOK_BIN: '/dev/null' }
    for (const key of ['CODEX_THREAD_ID','CLAUDE_CODE_SESSION_ID','PI_SESSION_ID','ANTIGRAVITY_CONVERSATION_ID']) delete bootstrap[key]
    const launcher = join(extension, 'upstream/skills/artifacts/app/adeck.cjs')
    const version = await probe('node', bootstrap, launcher)
    const bin = join(isolated.XDG_CACHE_HOME, 'ryugi/artifacts', version, 'node_modules/.bin/adeck')
    if (await probe(bin, bootstrap) !== version) throw Error('私有 CLI 版本变化')
    const exports = Object.entries(isolated).map(([k,v]) => `export ${k}=${quote(v)}`).join('\n')
    const temp = `${cli}.${process.pid}.tmp`
    writeFileSync(temp, `#!/bin/sh\n${exports}\nexec ${quote(bin)} "$@"\n`, { mode: 0o700 })
    renameSync(temp, cli)
    return { cli, version, warning, private: true }
  } catch (e) {
    throw Error(`${warning ? warning + ' · ' : ''}Artideck 私有运行时不可用，检查与回传暂停。请检查 Node.js ≥20.12、npm、网络和目录权限后重载插件。${(e as Error).message.slice(0, 350)}`)
  }
}
