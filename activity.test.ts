import { test, expect } from 'bun:test'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { resolve } from 'node:path'
import { activateActivity } from './activity'
import { classify, type Result } from './checks'

const artifact='artboard/vix-rotation-30'
const pending=classify(JSON.stringify({data:{artifact,status:'pending',pending:[
  'action','signals','browser_not_run:action','browser_not_run:signals','browser_not_run',
]}}),artifact)
const clean:Result={state:'clean',detail:'通过'}

test('manual pending identifies browser verification without dumping internal codes',async()=>{
  await board(async()=>pending,async({write,manual,notices})=>{
    await write('saved')
    await manual()
    expect(notices).toHaveLength(1)
    expect(notices[0]).toContain('浏览器')
    expect(notices[0]).not.toContain('browser_not_run')
  })
})

async function board(run:(index:number,signal:AbortSignal)=>Promise<Result>, body:(b:any)=>Promise<void>) {
  const dir=mkdtempSync(resolve('.check-'))
  const path=resolve(dir,'.artideck/artifacts',artifact,'canvas.json')
  const handlers:any={}, notices:string[]=[]
  const register=(id:string,h:any)=>{ handlers[id]=h; return {dispose:()=>delete handlers[id]} }
  const state={id:'A',state:'running'}
  const ctx={events:{on:register},commands:{register},chat:{getThread:async()=>state,getActiveThread:async()=>state},ui:{showNotification:(s:string)=>notices.push(s)}}
  let count=0
  const activity=activateActivity(ctx,'',async()=>state,async(_,t,thread,turn,signal)=>run(++count,signal))
  const write=async(result:any)=>{
    const input={tool:'Write',args:{file_path:path},context:{threadId:'A',messageId:'A--turn'}}
    await handlers['tool.willExecute'](input)
    writeFileSync(path,'{}')
    const output={result}
    await handlers['tool.didExecute'](input,output)
    return output.result
  }
  const end=()=>handlers['chat.message.didReceive']({threadId:'A',message:{id:'turn'}})
  try {
    mkdirSync(resolve(path,'..'),{recursive:true})
    const remove=()=>handlers['thread.deleted']({threadId:'A'})
    await body({write,end,state,notices,count:()=>count,manual:handlers.recheck.handler,remove})
  } finally {activity.dispose();rmSync(dir,{recursive:true,force:true})}
}

test('screenshot pending goes to tool context only; completion checks again and clean stays silent',async()=>{
  await board(async n=>n===1?pending:clean,async({write,end,notices,count})=>{
    const result=await write('saved')
    expect(result).toContain('saved')
    expect(result).toContain('adeck check')
    expect(count()).toBe(1)
    expect(notices).toEqual([])
    end(); end()
    await Bun.sleep(350)
    expect(count()).toBe(2)
    expect(notices).toEqual([])
  })
})

test('completion before slow pending and duplicate events produce one fresh Chinese warning',async()=>{
  let release!: (r:Result)=>void
  const slow=new Promise<Result>(resolve=>release=resolve)
  await board(async n=>n===1?slow:pending,async({write,end,notices,count})=>{
    expect((await write({changed:true})).artideckCheck).toContain('adeck check')
    end(); release(pending)
    await Bun.sleep(350)
    end(); await Bun.sleep(300)
    expect(count()).toBe(2)
    expect(notices).toHaveLength(1)
    expect(notices[0]).toContain('复查')
    expect(notices[0]).not.toContain('browser_not_run')
  })
})

test('manual check racing terminal status publishes only the fresh result',async()=>{
  await board(async n=>n===1?pending:clean,async({write,state,manual,end,notices,count})=>{
    expect((await write({changed:true})).artideckCheck).toContain('adeck check')
    state.state='done'
    const job=manual(); end(); await job
    await Bun.sleep(300)
    expect(count()).toBe(2)
    expect(notices).toHaveLength(1)
    expect(notices[0]).toContain('通过')
  })
})

test('terminal run status alone rechecks pending and surfaces real issues',async()=>{
  await board(async n=>n===1?pending:{state:'issues',detail:'invalid canvas'},async({write,state,notices,count})=>{
    state.state='done'
    await write('saved')
    await Bun.sleep(400)
    expect(count()).toBe(2)
    expect(notices).toHaveLength(1)
    expect(notices[0]).toContain('invalid canvas')
  })
})

test('thread deletion aborts an in-flight final check and discards its late error',async()=>{
  let signal:AbortSignal|undefined
  let release!: (r:Result)=>void
  const slow=new Promise<Result>(resolve=>release=resolve)
  await board(async (n,s)=>{
    if (n===1) return pending
    signal=s
    return slow
  },async({write,end,remove,notices})=>{
    await write('saved'); end()
    await Bun.sleep(350)
    remove()
    expect(signal?.aborted).toBe(true)
    release({state:'issues',detail:'late error'})
    await Bun.sleep(0)
    expect(notices).toEqual([])
  })
})

test('m4-trial confirmed clean accepts only well-formed warnings',()=>{
  const artifact='artboard/m4-trial'
  const read=(issues:unknown)=>classify(JSON.stringify({outcome:'success',data:{artifact,status:'clean',runtime:'clean',pending:[],issues}}),artifact).state
  const warning={severity:'warning',code:'W_ARTIFACT'}
  for (const issues of [[warning,{severity:'error'}],[{severity:'other'}],[null],{},'',[{severity:'warning'}]]) expect(read(issues)).toBe('unknown')
  expect(read([warning])).toBe('clean')
})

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
