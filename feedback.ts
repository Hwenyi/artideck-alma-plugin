import { describeChoice, watchBoard, type Choice } from './boardEvents'
import { readState, reviewText, sourceKey } from './decisions'
import { formatFeedback, type Thread } from './formatFeedback'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { almaDir } from './alma'
import { join } from 'node:path'
import { promisify } from 'node:util'
import integration from './integration/integration.json'

type Comment = { id: string; text: string }
type Event = { prompt?: string; turn?: string; url?: string; event: string; project: string; artifact: string; conversation: string; title?: string; comments?: Comment[] }
type Record = { project: string; artifact: string; conversation: string; sent: string[]; pending?: string[] }
const root = almaDir('artideck-alma')
const port = Number(process.env.ALMA_PORT || 23001)
const session = (dir: string) => JSON.parse(readFileSync(join(dir, 'session.json'), 'utf8'))

export function prepareFeedback(e: Pick<Event, 'project' | 'artifact' | 'title'>, items: Thread[], ids: string[], pending?: string[]) {
  const open = new Set<string>()
  for (const thread of items) {
    if (thread.status !== 'open' || thread.waitingOn !== 'agent') continue
    for (const m of [...thread.messages].reverse()) {
      if (m.author !== 'human') break
      if (thread.id && m.id) open.add(m.id)
    }
  }
  if (pending?.length && items.some(t => t.messages.some(m=>ids.includes(m.id) && open.has(m.id)) && t.messages.some(m=>pending.includes(m.id) && open.has(m.id)))) return 'pending' as const
  const current = [...new Set(ids)].filter(id => open.has(id))
  if (!current.length) return
  const text = formatFeedback(e, items, current)
  return { text, ids: current }
}

async function register(cli: string, source: string, instance: string) {
  const run = async (...args: string[]) => {
    const { stdout } = await promisify(execFile)(cli, ['integration', ...args, '--json'], { timeout: 2000 })
    return JSON.parse(stdout).data.integrations.find((i: any) => i.name === integration.name)?.dir
  }
  mkdirSync(root, { recursive: true, mode: 0o700 })
  const previous = await run('list')
  const owner = join(root, 'owner')
  if (previous && session(previous).instance !== readFileSync(owner, 'utf8')) throw Error('同名 Integration 已存在，未覆盖。')
  const stage = mkdtempSync(join(root, 'register-'))
  try {
    for (const file of ['integration.json', 'main.mjs']) copyFileSync(join(source, 'integration', file), join(stage, file))
    writeFileSync(join(stage, 'session.json'), JSON.stringify({ port, instance }), { mode: 0o600 })
    const dir = await run('add', stage)
    if (session(dir).instance !== instance) throw Error('Artideck 回传注册失败')
    writeFileSync(owner, instance, { mode: 0o600 })
    return async () => {
      const current = await run('list')
      if (current === dir && session(current).instance === instance) await run('remove', integration.name)
    }
  } finally { rmSync(stage, { recursive: true, force: true }) }
}

export async function activateFeedback(ctx: any, cli: string, checked: (event: Event) => Promise<boolean>) {
  const instance = randomUUID()
  const unregister = await register(cli, ctx.extensionPath, instance)
  return connectFeedback(ctx,cli,checked,instance,unregister)
}

export async function connectFeedback(ctx:any, cli:string, checked:(event:Event)=>Promise<boolean>, instance:string, unregister:()=>Promise<void>, request=fetch, read=readState) {
  const store = ctx.storage.local
  const docs: Record[] = (await store.get('documents', [])).map(({project,artifact,conversation,sent,pending}:Record)=>({project,artifact,conversation,sent,pending}))
  const save = async () => { await store.set('documents', docs); await store.flush?.() }
  const notify = (message: string) => ctx.ui.showNotification(message, { type: 'info' })
  let active = true
  const busy = new Set<string>()
  const revisions = new Map<string, number>()
  const revision = (key:string)=>revisions.get(key) ?? 0
  const removed = new Set<string>()

  const setting = '自动处理评论'
  const legacy = ctx.settings.get('autoFeedback')
  if (typeof legacy === 'boolean' && ctx.settings.get(setting) === undefined) await ctx.settings.update(setting, legacy)
  const enabled = () => ctx.settings.get(setting, true) === true

  const watchers = new Map<Record,()=>void>()
  function bind(doc:Record) {
    watchers.get(doc)?.()
    watchers.delete(doc)
    const {project,artifact,conversation}=doc
    if(!conversation || !/^artboard\/[a-z0-9-]+$/.test(artifact))return
    const warn=()=>notify(artifact+' · 无法确认画板回传，请手动核对')
    const key=sourceKey(doc)
    try {
      watchers.set(doc,watchBoard(doc,async(choice,valid)=>{
        if(busy.has(key))return 'busy'
        busy.add(key)
        try{return await receive({event:'feedback',project,artifact,conversation},choice,valid)}
        finally{busy.delete(key)}
      },warn))
    }catch{warn()}
  }
  for(const doc of docs)bind(doc)
  async function receive(e: Event, choice?:Choice, valid=()=>true) {
    const { conversation, project, artifact } = e
    if (!active || !/^[\w-]{1,128}$/.test(conversation) || !/^(document|artboard)\/[a-z0-9][a-z0-9-]*$/.test(artifact) || !project?.startsWith('/')) return 'invalid'
    const alive = () => active && !removed.has(conversation)
    const route = sourceKey(e)
    const generation = revision(route)
    const thread = await ctx.chat.getThread(conversation)
    if (!thread || !alive()) return 'invalid'
    let doc = docs.find(d => d.project === project && d.artifact === artifact)
    if (e.event === 'checked') {
      if (!await checked(e) || !alive() || generation!==revision(route)) return 'ok'
      if (doc?.conversation !== conversation) revisions.set(route,generation+1)
      if (!doc) { doc = { project, artifact, conversation, sent: [] }; docs.push(doc) }
      if (doc.conversation !== conversation || !watchers.has(doc)) { doc.conversation = conversation; bind(doc) }
      await save()
      return 'ok'
    }
    if (generation!==revision(route)) return 'invalid'
    if (e.event !== 'feedback') return 'ok'
    const fresh = (e.comments || []).filter(c => c.id && !doc?.sent.includes(c.id))
    let prompt = e.comments?.length ? '' : e.prompt?.trim()
    if (!choice && doc && watchers.has(doc) && !fresh.length && /Ryugi choices/i.test(prompt || '')) return 'ok'
    if (!choice && !fresh.length && !prompt) return 'ok'
    const label = `${artifact} → ${thread.title || conversation}`
    const preview = (reason: string) => { notify(`${label} · ${reason}\n${fresh.at(-1)?.text?.slice(0, 100) || '有新的协作反馈'}`); return 'ok' }
    if (!enabled()) return preview('仅预览')
    if (!doc) {
      doc = { project, artifact, conversation, sent: [] }
      docs.push(doc)
    }
    if (doc.conversation !== conversation) return preview('会话归属已变化，请核实')
    const allowed = () => alive() && generation===revision(route) && valid() && enabled() && doc.conversation === conversation
    const ids = fresh.map(c => c.id)
    const url = `http://127.0.0.1:${port}/api/threads/${conversation}`
    const options = { redirect: 'error' as const, signal: AbortSignal.timeout(6000) }
    const status = await request(url + '/run-status', options).then(r => r.ok ? r.json() : null).catch(err => err?.cause?.code==='ECONNREFUSED' ? 'offline' : null)
    if (status==='offline' && allowed()) return 'busy'
    if (!allowed()) return 'invalid'
    if (status?.id !== conversation || !['running', 'done', 'idle'].includes(status.state)) return preview('已停止或状态未知，请手动处理')
    if (status.busy || status.state === 'running') return 'busy'
    let threads, diff, submission:string|undefined
    try {
      const [data, changes] = await Promise.all([read(cli,e), read(cli,e,true)])
      if (choice) {
        prompt=describeChoice(choice,data.sections)
        if (!prompt || !valid()) return 'ok'
      }
      if (prompt && !choice && artifact.startsWith('document/')) {
        const asks=data.sections?.asks
        if (!asks || asks.page?.hasMore) return preview('回答未读全，请手动核实')
        if (!asks.items.some((q:any)=>q.state==='submitted')) return 'ok'
        if (asks.snapshot) submission='ask:'+asks.snapshot
        if (submission && doc.sent.includes(submission)) return 'ok'
      }
      threads = data.sections?.threads
      if (threads?.evidence !== 'complete' || threads.page?.hasMore) return preview('反馈未读全，请手动核实')
      diff = changes
    } catch { return preview('反馈未读全，请手动核实') }
    if (!allowed()) return 'invalid'
    const result = prepareFeedback(e, threads.items, ids, doc.pending)
    if (result === 'pending' || doc.pending?.some(id=>id==='@feedback' || id===choice?.id || id===submission || ids.includes(id))) return preview('上次送达未确认，请核实并回复原批注')
    if (!result && !prompt) return 'ok'
    const current = choice ? [choice.id] : submission ? [submission] : result?.ids || []
    const text = reviewText(e,result?.text || '',diff,prompt)
    const previous = doc.pending
    doc.pending = [...(previous || []), ...(current.length ? current : ['@feedback'])]
    const clear = () => { if (previous) doc.pending=previous; else delete doc.pending; return save() }
    await save()
    if (!allowed()) { await clear(); return 'invalid' }
    try {
      const res = await request(url + '/send', { ...options, method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }) })
      if (res.status === 409) { await clear(); return 'busy' }
      const result = await res.json()
      if (!res.ok || !result.ok || result.threadId !== conversation || !(result.started || result.steered)) throw Error()
      doc.sent.push(...current)
      await clear()
      return 'ok'
    } catch (err:any) {
      if (err?.cause?.code==='ECONNREFUSED') { await clear(); return 'busy' }
      return preview('送达未确认，请手动核实')
    }
  }

  const command = ctx.commands.register('feedback', {
    title: 'Artideck · 评论回传状态',
    async handler(key?: string, event?: Event) {
      if (!event && !key) return notify(enabled() ? 'Alma · 协作反馈自动回传已开启' : 'Alma · 协作反馈仅预览')
      if (!active || key !== instance || !event) return 'invalid'
      const id = sourceKey(event)
      if (event.event==='checked') return receive(event)
      if (busy.has(id)) return 'busy'
      busy.add(id)
      try { return await receive(event) } finally { busy.delete(id) }
    },
  })
  const deleted = ctx.events.on('thread.deleted', async ({ threadId }: any) => {
    removed.add(threadId)
    for (const doc of docs) if (doc.conversation === threadId) { doc.conversation = ''; bind(doc) }
    await save()
  })
  return async () => { active = false; for(const stop of watchers.values()) stop(); command.dispose(); deleted.dispose(); await unregister() }
}
