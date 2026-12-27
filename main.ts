import { activateActivity } from './activity'
import { existsSync } from 'node:fs'
import { prepareRuntime } from './runtime'
import { activateFeedback } from './feedback'
import manifest from './manifest.json'
import upstream from './upstream/package.json'

import { usesDeck, withWriter } from './writer'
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

type Runtime = Awaited<ReturnType<typeof prepareRuntime>>

async function check(ui: any, runtime: Runtime) {
  const paths = new Set<string>()
  for (const ws of await api('workspaces')) {
    if (ws.remoteHostId || ws.archivedAt || ws.isTemporary) continue
    const extra = typeof ws.additionalPaths === 'string' ? JSON.parse(ws.additionalPaths || '[]') : ws.additionalPaths
    for (const path of [ws.path, ...extra || []]) if (path && existsSync(path)) paths.add(path)
  }
  const version = `${manifest.name} v${manifest.version} · ${runtime.private ? '私有' : '本机'} CLI ${runtime.version} · Skills ${upstream.version}`
  const [plugin, commands] = await Promise.all([api(`plugins/${manifest.id}`), api('plugins/commands')])
  if (!commands.some((c: { id: string }) => c.id === `${manifest.id}.feedback`))
    throw Error(`${version} · 回传未就绪，请检查 Integration 注册后重新启用插件。`)
  if (!plugin.installUrl) ui.showNotification(`${version} · Alma 未加载更新来源。请在 ${manifest.repository} 核对版本，需要升级时记下模式并从 GitHub 重新安装。`, { type: 'warning' })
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
  let disposed = false
  let runtime: Runtime | undefined
  let failure = 'Artideck 正在准备运行时，请稍后重试。'
  let activity: ReturnType<typeof activateActivity> | undefined
  let feedback: ReturnType<typeof activateFeedback> | undefined
  // A first npm download can exceed the host's activation and tool hook deadlines.
  void prepareRuntime(context.extensionPath).then(result => {
    if (disposed) return
    runtime = result
    if (result.warning) context.ui.showNotification(`${result.warning}，已改用 ${result.cli} (${result.version})`, { type: 'warning' })
    activity = activateActivity(context, result.cli, api)
    feedback = activateFeedback(context, result.cli, activity.checked)
    void feedback.catch(report)
  }).catch(error => {
    failure = error.message
    if (!disposed) report(error)
  })
  const command = context.commands.register('check', {
    title: manifest.contributes.commands[0].title,
    handler: () => runtime ? check(context.ui, runtime).catch(report) : report(Error(failure)),
  })
  const writer = context.events.on('tool.willExecute', (input: any, output: any) => {
    if (input.tool !== 'Bash' || !input.context?.threadId) return
    const args = output.args ?? input.args
    if (typeof args?.command !== 'string') return
    if (!usesDeck(args.command)) return
    const command = withWriter(args.command, runtime?.cli, failure)
    output.args = { ...args, command }
  })
  return { async dispose() {
    disposed = true
    activity?.dispose()
    writer.dispose()
    command.dispose()
    await Promise.all([feedback?.then(stop => stop().catch(report), () => {}), stopMode().catch(report)])
  } }
}
