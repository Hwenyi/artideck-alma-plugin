import { readFileSync } from 'node:fs'

const event = process.argv.at(-1)
if (!['checked', 'feedback'].includes(event)) process.exit(0)
try {
  const { port, instance } = JSON.parse(readFileSync(new URL('session.json', import.meta.url)))
  const { project, artifact, conversation, turn, title, url, prompt, comments } = JSON.parse(readFileSync(0, 'utf8'))
  if (!/^(document|artboard)\//.test(artifact)) process.exit(0)
  const response = await fetch(`http://127.0.0.1:${Number(port)}/api/plugins/execute-command`, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8500),
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ commandId: 'artideck-alma.feedback', args: [instance, {
      event, project, artifact, conversation, turn, title, url, prompt,
      comments: comments?.map(({ id, text }) => ({ id, text })),
    }] }),
  })
  if (!response.ok) throw Error()
  const { result } = await response.json()
  if (result === 'busy') process.exitCode = 75
  else if (result !== 'ok') throw Error()
} catch (err) {
  if (event==='feedback' && err?.cause?.code==='ECONNREFUSED') process.exit(75)
  console.error('Alma 未确认接收，请检查插件状态和原对话。')
  process.exitCode = 1
}
