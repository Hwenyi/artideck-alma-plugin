import { existsSync, lstatSync, mkdirSync, readlinkSync, symlinkSync, unlinkSync } from 'node:fs'
import { workflow, lite, fullSkills as full } from './workflow'
import { almaDir } from './alma'
import { dirname, join } from 'node:path'

const link = almaDir('skills/artideck')
const choices = [
  { label: 'Artifacts Only', value: 'Artifacts Only', description: '作品创作与界面设计 · 2 个技能' },
  { label: 'Full', value: 'Full', description: '包含需求讨论、设计、实施与验证 · 8 个技能' },
]

export async function activateMode(ctx: any, api: (route: string, method?: string) => Promise<any>) {
  const source = join(ctx.extensionPath, 'upstream/skills')
  const subset = almaDir('artideck-alma/lite')
  const unset = 'Not selected'
  const setMode = (value: string) => ctx.settings.update('mode', value)
  if (ctx.settings.get('mode') === '未选择') await setMode(unset)
  const current = () => ctx.settings.get('mode', unset)
  const report = (e: Error) => ctx.ui.showNotification(`Artideck · ${e.message}`, { type: 'error' })
  const refresh = () => api('skills/refresh', 'POST')
  const target = (path: string) => {
    try { return readlinkSync(path) } catch { return undefined }
  }
  const owned = () => [source, subset].find(dir => target(link) === dir)
  function point(dir?: string) {
    if (owned()) unlinkSync(link)
    if (dir) symlinkSync(dir, link, 'dir')
  }
  async function apply(mode: string) {
    const before = owned()
    const dir = mode === 'Full' ? source : mode === 'Artifacts Only' ? subset : undefined
    if (!dir && !before) return
    const names = dir === source ? full : dir ? lite : []
    if (dir) {
      if (!before && lstatSync(link, { throwIfNoEntry: false })) throw Error(`目录已被占用，未覆盖 ${link}`)
      const { skills } = await api('skills')
      for (const name of names) {
        if (!existsSync(join(source, name, 'SKILL.md'))) throw Error(`缺少 ${name}/SKILL.md`)
        const clash = skills.find((s: any) => s.name.toLowerCase() === name && !(before && [link, before, source].some(p => s.path === join(p, name))))
        if (clash) throw Error(`已有同名技能 ${name}，未覆盖。`)
      }
      mkdirSync(dirname(link), { recursive: true })
      if (dir === subset) {
        mkdirSync(subset, { recursive: true })
        for (const name of lite) {
          const path = join(subset, name)
          if (target(path) !== join(source, name)) symlinkSync(join(source, name), path, 'dir')
        }
      }
    }
    try {
      point(dir)
      const { skills } = await refresh()
      for (const name of names) {
        if (!skills.some((s: any) => s.enabled && s.name === name && [link, dir!, source].some(p => s.path === join(p, name)))) throw Error(`未加载 ${name}，请检查技能设置。`)
      }
    } catch (error) {
      point(before)
      await refresh().catch(report)
      throw error
    }
  }

  let active = true, picking = false, applied = unset
  let task: Promise<void> | undefined
  function sync() {
    const mode = current()
    if (!active || task || mode === applied) return task
    task = apply(mode).then(() => { applied = mode }).catch(async error => {
      report(error)
      if (active && current() === mode) await setMode(applied)
    }).catch(report).finally(() => { task = undefined })
    return task
  }
  async function choose() {
    if (picking || !active) return
    picking = true
    const initial = current()
    try {
      const value = await ctx.ui.showQuickPick(choices, { title: '选择 Artideck 模式', placeholder: '稍后可在插件设置中切换' })
      if (active && current() === initial && choices.some(c => c.value === value)) {
        await setMode(value)
        await sync()
      }
    } finally { picking = false }
  }
  await sync()
  const command = ctx.commands.register('mode', { title: 'Artideck · 选择模式', handler: () => choose().catch(report) })
  // The desktop settings page changes plugin.settings without firing onDidChange.
  const route = ctx.events.on('chat.system.transform', workflow(source,
    () => active && applied === 'Full' && current() === 'Full' && owned() === source, report))
  const timer = setInterval(sync, 750)
  if (current() === unset && !await ctx.storage.local.get('modeAsked', false)) {
    await ctx.storage.local.set('modeAsked', true)
    void choose().catch(report)
  }
  return async () => {
    active = false
    clearInterval(timer)
    route.dispose()
    command.dispose()
    await task
    if (owned()) { point(); await refresh() }
    for (const name of lite) {
      const path = join(subset, name)
      if (target(path) === join(source, name)) unlinkSync(path)
    }
  }
}
