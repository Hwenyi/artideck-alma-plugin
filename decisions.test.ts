import {test,expect} from 'bun:test'
import {clashes} from './decisions'

test('protect changed block, not its unchanged context',()=>{
 const diff={blocks:[{id:'human'}],diff:'+<p id="human">手改</p>'}
 const xml='<p id="summary">旧</p>\n<p id="human">手改</p>'
 expect(clashes(diff,'Edit','旧',xml)).toBe(false)
 expect(clashes(diff,'Edit','手改',xml)).toBe(true)
 expect(clashes(diff,'Write','',xml)).toBe(true)
})
