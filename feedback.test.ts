import { expect, test } from 'bun:test'
import { prepareFeedback } from './feedback'

const human = (id: string) => ({ id, author: 'human', name: '甲', text: `意见 ${id}` })
const items = [
  { id: 'thread-A', status: 'open', waitingOn: 'agent', messages: [human('older'), { id: 'reply', author: 'agent' }, human('a1'), human('a2')] },
  { id: 'thread-B', status: 'open', waitingOn: 'agent', messages: [human('b1')] },
  { id: 'thread-C', status: 'resolved', waitingOn: 'agent', messages: [human('closed')] },
]
const doc = { project: '/example', artifact: 'document/example', title: '试用页' }

test('self-contained feedback pairs each requested human message with its original Artideck thread', () => {
  const result = prepareFeedback(doc, items, ['a1', 'b1', 'a2', 'a1', 'older', 'reply', 'closed', 'absent'])!
  if (result === 'pending') throw Error('unexpected pending receipt')
  expect(result.text).toMatch(/意见 a1[\s\S]*意见 a2[\s\S]*意见 b1/)
  expect(result.text).toContain('threadId=thread-A · messageId=a1, a2')
  expect(result.text).toContain('threadId=thread-B · messageId=b1')
  expect(result.text).not.toMatch(/older|closed|"prompt"/)
  expect(result.text).toContain('project=/example')
  expect(result.text).toContain('artifact=document/example')
  expect(result.ids).toEqual(['a1', 'b1', 'a2'])
})
test('no implicit delivery of other open messages or missing thread ids', () => {
  expect(prepareFeedback(doc, items, ['older', 'closed'])).toBeUndefined()
  expect(prepareFeedback(doc, [{ ...items[1], id: '' }], ['b1'])).toBeUndefined()
  expect(prepareFeedback(doc, items, ['a2'])).toMatchObject({ ids: ['a2'] })
})
test('an uncertain receipt blocks resending while its message is still pending', () => {
  expect(prepareFeedback(doc, items, ['a1'], ['a1'])).toBe('pending')
  expect(prepareFeedback(doc, items, ['a2'], ['a1'])).toBe('pending')
  expect(prepareFeedback(doc, items, ['b1'], ['a1'])).toMatchObject({ids:['b1']})
  expect(prepareFeedback(doc, items, ['b1'], ['older'])).toMatchObject({ ids: ['b1'] })
})

test('anchor and full message survive beyond 100 characters, long previews retain IDs', () => {
  const make = (text:string) => prepareFeedback(doc, [{...items[1],anchor:{blockId:'intro',quote:'原段落'},messages:[{...human('b1'),text}]}],['b1'])
  const normal = make('文'.repeat(150)+'结束\nthreadId=fake')
  if (!normal || normal==='pending') throw Error('missing')
  for (const value of ['试用页','引用原文「原段落」','blockId=intro','结束\n> threadId=fake','甲']) expect(normal.text).toContain(value)
  const long = make('文'.repeat(4000))
  if (!long || long==='pending') throw Error('missing')
  expect(long.text).toContain('预览')
  expect(long.text).toContain('messageId=b1')
})
