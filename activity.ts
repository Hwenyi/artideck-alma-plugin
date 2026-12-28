import { clashes, readState, sourceKey } from './decisions'
import { readFile } from 'node:fs/promises'
import { isAbsolute, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { check, target, unknown, type Result, type Target } from './checks'

type Entry = Target & { thread: string; turn: string; order: number; status: string; toolState: string; revision: number; ended?: boolean; finalized?: boolean; manual?: boolean; url?: string; warned?: Result; result?: Result; controller: AbortController }
type Call = { entry: Entry; before?: Buffer }
const matches = (thread:string, turn:string, id:string) => !!id && (turn === id || turn === `${thread}--${id}`)
const threadRoute = (id:string, suffix='') => `threads/${encodeURIComponent(id)}${suffix}`
const sameTurn = (entry:Entry|undefined, thread:string, turn:string): entry is Entry => !!entry && entry.thread===thread && entry.turn===turn

export function activateActivity(ctx:any, cli:string, api:(route:string)=>Promise<any>, run=check) {
  let active = true
  let sequence = 0
  const calls = new WeakMap<object,Call>()
  const latest = new Map<string,Entry>()
  const inflight = new Map<Entry, Promise<Result|undefined>>()
  const current = (e:Entry) => active && latest.get(sourceKey(e)) === e
  const notify = (message:string) => ctx.ui.showNotification(message,{type:'warning'})
  const label = (e:Entry) => `${e.artifact} · ${e.result?.detail ?? e.status}`
  const remove = (e:Entry) => {
    e.controller.abort()
    latest.delete(sourceKey(e))
    inflight.delete(e)
  }
  async function start({tool,args,context:c}:any,output:any) {
    if (!c?.threadId || !c.messageId || c.sessionId?.startsWith('subagent:')) return
    let path = tool === 'Write' || tool === 'Edit' ? args?.file_path : undefined
    if (tool === 'Bash' && typeof args?.command === 'string') {
      const patch = args.command.match(/(?:^|[|\s])adeck canvas patch\s+([^;&|\n]+)/)?.[1]
      const id = patch?.match(/--artifact\s+['"]?(artboard\/[a-z0-9-]+)['"]?(?:\s|$)/)?.[1]
      const root = patch?.match(/--project-dir\s+(?:"(\/[^"$]+)"|'(\/[^']+)'|(\/[^\s'"$]+))/)?.slice(1).find(Boolean)
      if (id && root) path = resolve(root,'.artideck/artifacts',id,'canvas.json')
    }
    if (typeof path !== 'string' || !/artifacts\/(document|artboard)\//.test(path)) return
    const order = ++sequence
    if (!await ctx.chat.getThread(c.threadId)) return
    let file = path
    if (!isAbsolute(path)) {
      const thread = await api(threadRoute(c.threadId))
      const ws = (await api('workspaces')).find((w:any)=>w.id===thread.workspaceId)
      if (!ws?.path || ws.remoteHostId) return
      file = resolve(ws.path,path)
    }
    const t = await target(file)
    if (!t || !active) return
    const previous = latest.get(sourceKey(t))
    if (sameTurn(previous, c.threadId, c.messageId)) previous.toolState='工具执行中'
    const before = await readFile(file).catch(()=>undefined)
    if (before && output && cli) {
      const diff = await readState(cli,t,true).catch(()=>undefined)
      if (diff && !diff.empty) {
        notify(t.artifact+' · 有未读人工修改，请先核对差异，保留用户修改')
        if (clashes(diff,tool,args.old_string,before.toString())) {
          output.cancel = true
          return
        }
      }
    }
    if (!active) return
    const entry:Entry = {...t,thread:c.threadId,turn:c.messageId,order,revision:0,toolState:'工具执行中',status:'工作中',controller:new AbortController()}
    calls.set(c,{entry,before})
  }
  async function validate(e:Entry):Promise<Result|undefined> {
    const signal = e.controller.signal
    try {
      await wait(220,undefined,{signal})
      if (!current(e)) return
      const result = await run(cli,e,e.thread,e.turn,signal)
      if (!current(e)) return
      return e.result = result
    } catch { if(current(e)) return e.result = unknown }
  }
  function schedule(e:Entry) {
    const running = inflight.get(e)
    if (running) return running
    const job = validate(e).finally(()=>inflight.delete(e))
    inflight.set(e,job)
    return job
  }
  async function finish(input:any,output:any,failed=false) {
    const call = calls.get(input.context)
    if (!active || !call) return
    calls.delete(input.context)
    const {entry:e,before} = call
    const after = await readFile(e.file).catch(()=>undefined)
    if (!active) return
    const k = sourceKey(e)
    const old = latest.get(k)
    if (old && old.order > e.order) return
    failed ||= input.result?.exitCode > 0 || !!input.result?.error
    e.toolState = failed ? '工具失败' : '工具成功'
    const unchanged = !after || before?.equals(after)
    if (sameTurn(old, e.thread, e.turn)) {
      if (unchanged) old.toolState = e.toolState
      else e.url = old.url
    }
    if (unchanged) return
    if (old) remove(old)
    if (latest.size >= 64) remove(latest.values().next().value!)
    latest.set(k,e)
    const job = schedule(e)
    void observe(e)
    const result = await Promise.race([job,wait(850,undefined,{ref:false})])
    if (!current(e)) return
    if (!failed && output && result?.state !== 'clean') {
      const hint = !result || result.state==='pending'
        ? `${e.artifact} · 检查尚未完成，交付前请用 adeck check 核实最新结果`
        : label(e)
      const original = output.result ?? input.result
      if (typeof original === 'string') output.result = `${original}\n${hint}`
      else if (original && typeof original === 'object' && !Array.isArray(original)) output.result = {...original,artideckCheck:hint}
    }
    void job.then(async r=>{
      if (!current(e) || !r || r.state==='clean' || e.result!==r) return
      if (e.ended) return finalize(e)
      await refresh(e)
      if (!current(e) || e.result!==r || e.manual || e.ended || r.state==='pending') return
      if (result && !failed && e.status==='工作中') return
      warn(e)
    })
  }
  async function finalize(e:Entry) {
    e.ended=true
    if (!e.result || e.finalized || e.manual) return
    e.finalized=true
    if (e.result.state==='pending') await schedule(e)
    if (current(e) && !e.manual) warn(e)
  }
  function warn(e:Entry) {
    if (!e.result || e.result.state==='clean' || e.warned===e.result) return
    e.warned=e.result
    notify(`${label(e)}\n在「Artideck · 复查作品」中复查`)
  }
  async function refresh(e:Entry) {
    const revision = ++e.revision
    const status = await api(threadRoute(e.thread, '/run-status')).catch(()=>null)
    if (!current(e) || revision !== e.revision) return
    const states:Record<string,string>={running:'工作中',done:'已结束',idle:'空闲',stopped:'已中止',error:'回合失败'}
    e.status = status?.id===e.thread ? (status.busy ? '工作中' : states[status.state] ?? '未知') : '状态不可用'
    if (['已结束','已中止','回合失败','空闲'].includes(e.status)) void finalize(e)
  }
  async function observe(e:Entry) {
    for (const ms of [1500,3500,10000,30000]) {
      await wait(ms,undefined,{signal:e.controller.signal,ref:false}).catch(()=>{})
      if (!current(e) || e.ended) return
      await refresh(e)
      if (e.status!=='工作中') return
    }
  }
  const onTool = (event:string, handler:(i:any,o:any)=>Promise<void>) => ctx.events.on(event,(i:any,o:any)=>handler(i,o).catch(()=>{}))
  const hooks = [
    onTool('tool.willExecute', start),
    onTool('tool.didExecute', finish),
    onTool('tool.onError', (i,o) => finish(i,o,true)),
    ctx.events.on('chat.message.didReceive',({threadId,message}:any)=>{
      for(const e of latest.values()) if(e.thread===threadId && matches(threadId,e.turn,message?.id)) void finalize(e)
    }),
    ctx.events.on('thread.deleted',({threadId}:any)=>{for(const e of latest.values()) if(e.thread===threadId)remove(e)}),
    ctx.commands.register('recheck',{title:'Artideck · 复查作品',async handler(){
      const thread = await ctx.chat.getActiveThread()
      const list = [...latest.values()].filter(e=>e.thread===thread?.id)
      if (!list.length) return notify('本对话暂无自动检查记录')
      const selected = list.length===1 ? 0 : await ctx.ui.showQuickPick(list.map((e,i)=>({label:label(e),description:e.project,value:String(i)})),{title:'选择复查作品'})
      if (selected==null) return
      const e=list[Number(selected)]
      if (!e || !current(e) || e.manual) return
      e.manual=true
      try {
        const initial = !e.result
        let [result] = await Promise.all([schedule(e),refresh(e)])
        if (initial && result?.state==='pending' && e.ended && current(e)) result=await schedule(e)
        if (!result || !current(e)) return
        if (e.ended) e.finalized=true
        e.warned=result
        ctx.ui.showNotification(`${label(e)}\n${e.toolState} · 对话${e.status} · 授权未知 · 活动同步不可用${e.url ? "\n"+e.url : ""}`,{type:result.state==='clean'?'success':'warning'})
      } finally { e.manual=false }
    }}),
  ]
  return {
    async checked(event:any) {
      const e=latest.get(sourceKey(event))
      if (!event.turn) return false
      if (!e || e.thread!==event.conversation || !matches(e.thread,e.turn,event.turn)) {
        const thread = await api(threadRoute(event.conversation)).catch(()=>null)
        const last = thread?.metadata?.activePath?.at(-1)
        return active && !!last && matches(event.conversation,last,event.turn) && latest.get(sourceKey(event))===e
      }
      if (typeof event.url==='string' && /^http:\/\/(?:localhost|127\.0\.0\.1):\d+\/(document|artboard)\/[\w-]+$/.test(event.url)) e.url = event.url
      return true
    },
    dispose(){active=false; for(const e of latest.values())remove(e); for(const h of hooks)h.dispose()},
  }
}
