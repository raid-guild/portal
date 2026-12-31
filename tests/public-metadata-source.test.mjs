import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const routes = [
  ['', null],
  ['projects', 'Project Spikes | RaidGuild Portal'],
  ['modules', 'Community Tools & Modules | RaidGuild Portal'],
  ['wiki', 'Community Knowledge Wiki | RaidGuild Portal'],
]

for (const [route, title] of routes) {
  test(`public /${route} declares its canonical and accurate metadata`, () => {
    const path = `../src/app/(frontend)/${route ? `${route}/` : ''}page.tsx`
    const source = readFileSync(new URL(path, import.meta.url), 'utf8')
    assert.ok(source.includes(`canonical: 'https://portal.raidguild.org/${route}'`))
    if (title) {
      assert.ok(source.includes(`title: '${title}'`))
      assert.match(source, /description:\s*'[^']{70,}'/)
    } else {
      assert.ok(source.includes('description: copy.seoDescription'))
      assert.ok(source.includes('title: copy.seoTitle'))
    }
  })
}
