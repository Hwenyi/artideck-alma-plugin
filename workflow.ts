import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

export const lite = ['artifacts', 'interface-craft']
export function fullSkills(source: string) {
  const names = readdirSync(source, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name)
  const route = readFileSync(join(source, 'route/SKILL.md'), 'utf8')
  const referenced = Array.from(route.matchAll(/adeck:([\w-]+)/g), match => match[1])
  return [...new Set(['route', ...lite, 'brainstorming', ...referenced, ...names])]
}

const block = /\n\n<artideck-alma-route>[\s\S]*?<\/artideck-alma-route>/g
const tools = (source: string) => `Alma adapter for the workflow above:
- The route directory is ${join(source, 'route')}. Alma has no external harness reference file. For any namespaced skill in other guides, pass only the name after the colon to Skill.
- This is the route skill, already loaded. Reassess each new task. Use Skill with bare names (for example, artifacts). Read relative references from the loaded skill directory. Use Read, Glob, Grep, Edit, Write and Bash for local work. Use AskUserQuestion for decisions and Task only when delegation is permitted and available.
- An open-ended design or feature starts with brainstorming. Follow explicit instructions to execute directly. Answer plain questions directly without forcing a workboard. Treat Artideck comment deliveries as ongoing review via artifacts. Delegated work follows its brief without restarting discovery.`

export function workflow(source: string, full: () => boolean, warn: (error: Error) => void) {
  let warned = ''
  return (input: { threadId: string; systemPrompt: string }, output: { systemPrompt?: string }) => {
    const original = input.systemPrompt
    let next = original.replace(block, '')
    if (input.threadId && full()) {
      let skill = 'route'
      try {
        let raw = ''
        for (skill of fullSkills(source)) {
          const text = readFileSync(join(source, skill, 'SKILL.md'), 'utf8')
          const parsed = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(text)
          if (!parsed || !parsed[2].trim() || !parsed[1].split(/\r?\n/).includes('name: ' + skill)) throw Error('invalid skill')
          if (skill === 'route') raw = parsed[2]
        }
        skill = 'route'
        const route = raw.trim().replaceAll('adeck:', '')
        if (!route.includes('`brainstorming`') || !route.includes('`artifacts`')) throw Error('invalid route')
        const section = `\n\n<artideck-alma-route>\n${route}\n\n${tools(source)}\n</artideck-alma-route>`
        // Keep our position relative to other plugins on a restored turn.
        let found = false
        next = original.replace(block, () => {
          if (found) return ''
          found = true
          return section
        })
        if (!found) next += section
        warned = ''
      } catch {
        if (warned !== skill) warn(Error(`无法读取 ${skill}/SKILL.md 或格式异常，已跳过 Artideck 工作流引导。`))
        warned = skill
      }
    }
    if (next !== original) output.systemPrompt = next
  }
}
