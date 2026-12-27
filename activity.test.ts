import { test, expect } from 'bun:test'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { resolve } from 'node:path'
import { activateActivity } from './activity'
import { classify } from './checks'

test('only a confirmed clean result passes; pending, malformed and unrelated results do not',()=>{
  const read=(data:any)=>classify(JSON.stringify({outcome:'success',data:{artifact:'document/a',...data}}),'document/a').state
  expect(read({status:'clean'})).toBe('clean')
  expect(read({status:'clean',pending:['opening']})).toBe('pending')
  expect(read({status:'issues',issues:[{message:'invalid XML'}]})).toBe('issues')
  expect(read({status:'clean',artifact:'document/b'})).toBe('unknown')
  expect(classify('timeout','document/a').state).toBe('unknown')
})

test('real file changes only; superseded check cannot publish, old completion cannot end a new turn',async()=>{
  const dir=mkdtempSync(resolve('.check-'))
  const path=resolve(dir,'.artideck/artifacts/document/a/doc.xml')
  const handlers:any={}, notices:string[]=[]
  const register=(id:string,h:any)=>{ handlers[id]=h; return {dispose:()=>delete handlers[id]} }
  let checks=0,reads=0
  const ctx={events:{on:register},commands:{register},chat:{getThread:async(id:string)=>id==='A'?{id}:undefined,getActiveThread:async()=>({id:'A'})},ui:{showNotification:(s:string)=>notices.push(s)}}
  const activity=activateActivity(ctx,'',async()=>{reads++;return {id:'A',state:'stopped'}},async()=>{
    if(++checks===1){await Bun.sleep(430); return {state:'issues',detail:'old error'}}
    return {state:'clean',detail:'通过'}
  })
  const edit=async(turn:string,content:string,tool='Edit',threadId='A')=>{
    const input={tool,args:{file_path:path},context:{threadId,messageId:turn}}
    await handlers['tool.willExecute'](input)
    if(tool==='Edit')writeFileSync(path,content)
    const out={result:{changed:true}}
    await handlers['tool.didExecute'](input,out)
    return out.result
  }
  try {
    mkdirSync(resolve(path,'..'),{recursive:true})
    await edit('blind','0','Edit','blind')
    await edit('no-change','0'); await edit('read','0','Read')
    expect(checks).toBe(0)
    const old=edit('old','1'); await Bun.sleep(290)
    const next=edit('new','2'); await Bun.sleep(50)
    await Promise.all([old,next,edit('new','3')])
    expect(checks).toBe(2)
    expect(notices).toEqual([])
    const initial=reads
    handlers['chat.message.didReceive']({threadId:'A',message:{id:'old'}})
    expect(reads).toBe(initial)
    await handlers.recheck.handler()
    expect(notices.at(-1)).toContain('已中止')
    expect(notices.at(-1)).toContain('通过')
    handlers['thread.deleted']({threadId:'A'})
    await handlers.recheck.handler()
    expect(notices.at(-1)).toContain('暂无')
  } finally {activity.dispose();rmSync(dir,{recursive:true,force:true})}
  expect(Object.keys(handlers)).toHaveLength(0)
})
