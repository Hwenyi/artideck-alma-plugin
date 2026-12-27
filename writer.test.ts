import { expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { withWriter } from './writer'

function run(command: string) {
  const env = { ...process.env }
  delete env.RYUGI_WRITER_AGENT
  const shell = `adeck() { printf '%s:%s\\n' "$1" "${'${RYUGI_WRITER_AGENT:-Agent}'}"; }\n`
  return execFileSync('/bin/bash', ['-c', shell + withWriter(command)], { env, encoding: 'utf8' }).trim()
}

test('check and reply in one tool call both identify Alma', () => {
  expect(run('adeck check --artifact document/option-analysis --project-dir "$PWD" && adeck comment reply --thread t --text ok')).toBe('check:Alma\ncomment:Alma')
})
test('works after setup, across lines and with a single reply', () => {
  expect(run('set -e\ncd "$PWD"; adeck check\nadeck comment reply')).toBe('check:Alma\ncomment:Alma')
  expect(run('adeck comment reply')).toBe('comment:Alma')
})
test('leaves unrelated commands and quoted review text intact', () => {
  expect(withWriter('git status')).toBe('git status')
  expect(withWriter(`adeck comment reply --text 'check && adeck comment reply'`)).toEndWith(`--text 'check && adeck comment reply'`)
})
