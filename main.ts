import { activateActivity } from './activity'
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { activateFeedback } from './feedback'
import manifest from './manifest.json'
import upstream from './upstream/package.json'

import { withWriter } from './writer'
import { activateMode } from './mode'

async function api(route: string, method = 'GET') {
  const port = Number(process.env.ALMA_PORT || 23001)
  const res = await fetch(`http://127.0.0.1:${port}/api/${route}`, {
    method, redirect: 'error', signal: AbortSignal.timeout(2500),
    ...(method === 'POST' && { headers: { 'Content-Type': 'application/json' }, body: '{}' }),
  })
  if (!res.ok) throw Error(`Alma ${route} · ${res.status}`)
  return res.json()
}

const local = join(homedir(), '.local/bin/adeck')
const cli = existsSync(local) ? local : 'adeck'

async function check(ui: any) {
  const { stdout } = await promisify(execFile)(cli, ['--version'], { timeout: 4000 })
    .catch(() => { throw Error('无法运行 adeck --version，请检查本机 Artideck CLI 和 Node.js 安装。') })
  const paths = new Set<string>()
  for (const ws of await api('workspaces')) {
    if (ws.remoteHostId || ws.archivedAt || ws.isTemporary) continue
    const extra = typeof ws.additionalPaths === 'string' ? JSON.parse(ws.additionalPaths || '[]') : ws.additionalPaths
    for (const path of [ws.path, ...extra || []]) if (path && existsSync(path)) paths.add(path)
  }
  const version = `${manifest.name} v${manifest.version} · ${stdout.trim()} · Skills ${upstream.version}`
  if (!paths.size) throw Error(`${version} · 请先添加本机项目目录。`)
  const path = paths.size === 1 ? [...paths][0] : await ui.showQuickPick(
    [...paths].map(value => ({ label: value, value })), { title: version, placeholder: '选择要检查的项目目录' })
  if (!path) return
  const message = `${version}\n${path}`
  ui.showNotification(message, { type: 'success' })
  return message
}

export async function activate(context: any) {
  const report = (error: Error) => context.ui.showNotification(error.message, { type: 'error' })
  const stopMode = await activateMode(context, api)
  const command = context.commands.register('check', {
    title: manifest.contributes.commands[0].title,
    handler: () => check(context.ui).catch(report),
  })
  const writer = context.events.on('tool.willExecute', (input: any, output: any) => {
    if (input.tool !== 'Bash' || !input.context?.threadId) return
    const args = output.args ?? input.args
    if (typeof args?.command !== 'string') return
    const command = withWriter(args.command)
    if (command !== args.command) output.args = { ...args, command }
  })
  const activity = activateActivity(context, cli, api)
  const stop = await activateFeedback(context, cli, activity.checked).catch(report)
  return { async dispose() {
    activity.dispose()
    writer.dispose()
    command.dispose()
    await Promise.all([stop?.().catch(report), stopMode().catch(report)])
  } }
}
