import { watch, readFileSync } from 'node:fs'
import { join } from 'node:path'

type Board = {project:string; artifact:string; sent:string[]}
export type Choice = {id:string; round:string; group?:string; submit:boolean; correction:boolean}

export function latestChoices(rows:any[]) {
  const latest = new Map<string,Choice>()
  for (const row of rows) {
    const a=row.anchor
    if (!row.id || !a?.round || typeof a.submit!=='boolean') continue
    const key=JSON.stringify([a.round,a.group])
    const previous=latest.get(key)
    if (row.statusBy!=='human' || row.messages?.[0]?.author!=='human') { latest.delete(key); continue }
    latest.set(key,{id:row.id,round:a.round,group:a.group,submit:a.submit,correction:!!a.corrects || previous?.submit===false})
  }
  return [...latest.values()]
}

export function describeChoice(c:Choice, sections:any) {
  const round=sections.rounds?.items?.find((r:any)=>r.id===c.round)
  if (!round || round.state==='closed' || sections.rounds.page?.hasMore || sections.groups?.page?.hasMore) return
  const groups=sections.groups.items.filter((g:any)=>g.round===c.round && (!c.group || g.id===c.group))
  const scope=`roundId=${c.round}`+(c.group ? ` · groupId=${c.group}` : '')
  if (!c.submit) {
    if (round.state!=='open' || (c.group && groups[0]?.sent)) return
    return `已撤回 · ${scope}。停止该范围尚未执行的工作，简短确认撤回，等待重新提交。`
  }
  if (c.group ? groups[0]?.sent?.id!==c.id : round.state!=='submitted') return
  const picks=groups.filter((g:any)=>!g.answered?.at || g.at>g.answered.at).map((g:any)=>`${g.id} = ${JSON.stringify(g.choices ?? g.choice ?? g.explore ?? g.state)}`)
  return `${c.group?'单组独立提交':'整轮提交'}${c.correction?'（重提）':''} · ${scope}\n${picks.join('\n')}\n按最新有效决定处理，已回答且未变化的组跳过。单组不等待整轮，实际完成后按官方规则解锁。`
}

export function watchBoard(board:Board, deliver:(event:Choice,valid:()=>boolean)=>Promise<unknown>, warn:()=>void) {
  const dir=join(board.project,'.artideck/artifacts',board.artifact)
  const read=()=>{
    try {return latestChoices(JSON.parse(readFileSync(join(dir,'comments.json'),'utf8')).threads)}
    catch(e:any){if(e.code==='ENOENT')return [];throw e}
  }
  const seen=new Set(read().map(c=>c.id))
  let closed=false, timer:ReturnType<typeof setTimeout>, running=false, dirty=false
  const retries=new Map<string,number>()
  function schedule(ms:number){
    if(closed)return
    if(running){dirty=true;return}
    clearTimeout(timer);timer=setTimeout(scan,ms)
  }
  async function scan(){
    running=true
    let retry=false
    try {
      for(const c of read()) {
        if(closed || seen.has(c.id) || board.sent.includes(c.id)) continue
        const valid=()=>!closed && read().some(x=>x.id===c.id)
        const outcome=await deliver(c,valid)
        if(outcome==='busy' && (retries.get(c.id)??0)<120){
          retries.set(c.id,(retries.get(c.id)??0)+1);retry=true
        }else{
          if(outcome!=='ok' && !closed)warn()
          seen.add(c.id);retries.delete(c.id)
        }
      }
    } catch {if(!closed)warn()}
    finally {running=false;if(dirty || retry)schedule(dirty?350:15000);dirty=false}
  }
  const watcher=watch(dir,{persistent:false},(_,file)=>{if(!file || file==='comments.json')schedule(350)})
  watcher.on('error',warn)
  return ()=>{closed=true;clearTimeout(timer);watcher.close()}
}
