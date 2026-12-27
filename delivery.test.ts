import {expect,test} from 'bun:test'
import {connectFeedback} from './feedback'

async function rig() {
  const posts:string[]=[]
  const notes:string[]=[]
  let saved:any[]=[], handler:any, deleted:any, stop:any
  const s={mode:'ok', open:true, hook:async()=>{}}
  const ctx={storage:{local:{get:async()=>structuredClone(saved),set:async(_:string,v:any)=>{saved=structuredClone(v)}}},
    chat:{getThread:async(id:string)=>({id})},settings:{get:(_:string,d:any)=>d},ui:{showNotification:(x:string)=>notes.push(x)},
    commands:{register:(_:string,o:any)=>{handler=o.handler;return {dispose(){}}}},events:{on:(_:string,cb:any)=>{deleted=cb;return {dispose(){}}}}}
  const read=async(_:string,_doc:any,diff?:boolean)=>diff ? {empty:true} : {sections:{threads:{evidence:'complete',items:['one','two'].map(id=>({id:'thread-'+id,status:s.open?'open':'resolved',waitingOn:'agent',messages:[{author:'human',id,text:id}]}))},asks:{snapshot:'rev',items:[{state:'submitted'}]}}}
  const request=async(url:string)=>{
    const id=url.split('/').at(-2)
    if(url.endsWith('run-status')){await s.hook();return Response.json({id,state:'idle'})}
    if(s.mode==='offline')throw Object.assign(Error(),{cause:{code:'ECONNREFUSED'}})
    if(s.mode==='busy')return new Response(null,{status:409})
    posts.push(id!)
    if(s.mode==='lost')throw Error('missing ack')
    return Response.json({ok:true,threadId:id,started:true})
  }
  async function reload(){await stop?.();stop=await connectFeedback(ctx,'adeck',async e=>e.turn==='current','key',async()=>{},request as any,read)}
  await reload()
  const send=(conversation:string,id='one',project='/a',event='feedback',turn='current')=>handler('key',{project,artifact:'document/same',conversation,event,turn,...(id?{comments:[{id}]}:{prompt:'answers submitted'})})
  const bind=(id:string,turn='current')=>send(id,'','/a','checked',turn)
  return {posts,notes,s,send,bind,reload,remove:(threadId:string)=>deleted({threadId})}
}
test('same name across projects, rebind, stale callback, deletion and cold start',async()=>{
 const r=await rig();await r.bind('A');await r.send('A');await r.send('B','one','/b');await r.bind('B');await r.bind('A','stale');await r.send('A','two');await r.send('B','one');await r.send('B','two');await r.reload();await r.send('B','two');await r.remove('B');await r.reload();await r.send('B','new');expect(r.posts).toEqual(['A','B','B']);expect(r.notes.some(n=>n.includes('归属'))).toBe(true)
})
test('rebind while checking status drops old work and never forwards it',async()=>{
 const r=await rig();await r.bind('A');r.s.hook=async()=>{await r.bind('B')};await r.send('A');expect(r.posts).toEqual([]);r.s.hook=async()=>{};await r.send('B','two');expect(r.posts).toEqual(['B'])
})
test('refused connection and 409 retry, retracted feedback no longer delivered',async()=>{
 const r=await rig();await r.bind('A');for(const mode of ['offline','busy']){r.s.mode=mode;expect(await r.send('A')).toBe('busy')}
 r.s.open=false;r.s.mode='ok';await r.send('A');expect(r.posts).toEqual([]);r.s.open=true;await r.send('A','two');await r.send('A','two');expect(r.posts).toEqual(['A'])
})
test('lost ack survives reload without replay or blocking unrelated messages',async()=>{
 const r=await rig();r.s.mode='lost';await r.send('A');await r.reload();expect(r.posts).toEqual(['A']);r.s.mode='ok';await r.send('A');await r.send('A','two');await r.reload();await r.send('A');expect(r.posts).toEqual(['A','A']);expect(r.notes.some(n=>n.includes('未确认'))).toBe(true)
})
test('answer snapshot is idempotent across reload',async()=>{
 const r=await rig();await r.send('A','');await r.reload();await r.send('A','');expect(r.posts).toEqual(['A'])
})
