import { execFile } from 'node:child_process'
import { readFile, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

export type Target = { project: string; artifact: string; file: string }
export type Result = { state: 'clean' | 'issues' | 'pending' | 'unknown'; detail: string }
export const unknown: Result = { state: 'unknown', detail: '未验证，请确认 Artideck 服务与 CLI 可用后复查' }

export async function target(path: string): Promise<Target | undefined> {
  const file = resolve(path)
  const match = file.match(/^(.*)\/artifacts\/(document\/[a-z0-9][a-z0-9-]*|artboard\/[a-z0-9][a-z0-9-]*)\/(.+)$/)
  if (!match) return
  const [, base, artifact, part] = match
  if (artifact.startsWith('document/') ? part !== 'doc.xml' : !/^(canvas\.json|pages\/.+)$/.test(part)) return
  let project: string
  if (base.endsWith('/.artideck')) project = resolve(base, '..')
  else if (base.startsWith(join(homedir(), '.artideck/projects/')) && !base.slice(join(homedir(), '.artideck/projects/').length).includes('/')) {
    project = JSON.parse(await readFile(join(base, 'project.json'), 'utf8')).path
  } else return
  if (!project?.startsWith('/') || await realpath(join(project,'.artideck')) !== await realpath(base)) return
  return { project, artifact, file }
}

export function classify(raw: string, artifact: string): Result {
  try {
    const { data, outcome } = JSON.parse(raw)
    if (data?.artifact !== artifact) return unknown
    if (data.status === 'issues') return { state:'issues', detail: data.issues.slice(0,3).map((i:any) => [i.code,i.path,i.line,i.message].filter(Boolean).join(' ')).join('\n').slice(0,900) || '请检查源文件' }
    if (data.status === 'pending' || data.pending?.length) {
      const browser = data.pending?.some((item:unknown) => typeof item === 'string' && /^browser_not_run(:|$)/.test(item))
      return { state:'pending', detail:browser ? '画板尚未完成浏览器验证' : '检查仍未完成' }
    }
    const warningsOnly = data.issues === undefined || (Array.isArray(data.issues) && data.issues.every((i:any) =>
      i?.severity === 'warning' && typeof i.code === 'string' && i.code.trim()))
    if (outcome === 'success' && data.status === 'clean' && warningsOnly &&
        (data.pending === undefined || Array.isArray(data.pending)) &&
        (data.runtime === undefined || ['clean','not_required'].includes(data.runtime))) return { state:'clean', detail:'通过' }
  } catch {}
  return unknown
}

export function check(cli: string, t: Target, thread: string, turn: string, signal: AbortSignal) {
  return new Promise<Result>(done => {
    execFile(cli, ['check','--project-dir',t.project,'--artifact',t.artifact,'--json'], {
      signal, timeout:30000, env:{ ...process.env, ALMA_THREAD_ID:thread, ALMA_MESSAGE_ID:turn, RYUGI_WRITER_AGENT:'Alma' },
    }, (err, stdout) => done(err && ![3,4].includes(Number(err.code)) ? unknown : classify(stdout,t.artifact)))
  })
}
