import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { test, expect } from 'bun:test'
import { join } from 'node:path'
import { workflow } from './workflow'

const source = join(import.meta.dir, 'upstream/skills')
const base = 'Existing system rules'
const turn = (systemPrompt = base, threadId = 'main') => ({ threadId, systemPrompt, model: 'test' })
function render(enabled: boolean, input = turn()) {
  const out = { systemPrompt: input.systemPrompt }
  workflow(source, () => enabled, () => {})(input, out)
  return out.systemPrompt
}

test('Full maps the shipped skill references to discoverable Alma names', () => {
  const prompt = render(true)
  expect(prompt.startsWith(base)).toBe(true)
  expect(prompt).toContain('# Ryugi Workflows')
  expect(prompt).toContain('`brainstorming`')
  expect(prompt).not.toContain('adeck:')
  expect(prompt).not.toContain('description: Use when starting')
})
test('restoring or forking a prepared prompt leaves one copy and preserves later rules', () => {
  const first = render(true)
  expect(render(true, turn(first + '\nOther plugin', 'fork'))).toBe(first + '\nOther plugin')
  expect(render(true, turn(base, 'new'))).toBe(first)
  expect(render(false, turn(first + '\nOther plugin'))).toBe(base + '\nOther plugin')
})
test('no workflow without a thread or in light mode', () => {
  expect(render(true, turn(base, ''))).toBe(base)
  expect(render(false)).toBe(base)
})
test('a missing route degrades to normal chat with one warning', () => {
  const warnings: Error[] = []
  const hook = workflow(join(source, 'missing'), () => true, e => warnings.push(e))
  const out = { systemPrompt: base }
  hook(turn(), out)
  hook(turn(), out)
  expect(out.systemPrompt).toBe(base)
  expect(warnings).toHaveLength(1)
  expect(warnings[0].message).toContain('route')
})

test('a corrupt dependency removes stale guidance and reports its name until recovery', () => {
  const temp = mkdtempSync(join(import.meta.dir, '.route-test-'))
  const errors: string[] = []
  try {
    cpSync(source, temp, { recursive: true })
    const apply = workflow(temp, () => true, e => errors.push(e.message))
    const out = { systemPrompt: base }
    apply(turn(), out)
    expect(out.systemPrompt).toContain('# Ryugi Workflows')
    const file = join(temp, 'brainstorming/SKILL.md')
    writeFileSync(file, '')
    apply(turn(out.systemPrompt), out)
    apply(turn(out.systemPrompt), out)
    expect(out.systemPrompt === base).toBe(true)
    expect(errors).toHaveLength(1)
    expect(errors[0]).toContain('brainstorming/SKILL.md')
    cpSync(join(source, 'brainstorming/SKILL.md'), file)
    apply(turn(), out)
    expect(out.systemPrompt).toContain('# Ryugi Workflows')
  } finally { rmSync(temp, { recursive: true, force: true }) }
})
