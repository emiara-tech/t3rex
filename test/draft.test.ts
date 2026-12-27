import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DraftBuffer } from '../src/draft.ts'

test('a stale acknowledgement cannot swallow later keystrokes or an incoming handoff', () => {
  const draft = new DraftBuffer('')
  draft.edit('A')
  assert.deepEqual(draft.next(), { text: 'A', base: '' })
  draft.refresh('from shell')
  draft.edit('ABC')
  assert.equal(draft.next(), undefined)
  draft.saved('A\n\nfrom shell')
  assert.equal(draft.value, 'ABC\n\nfrom shell')
  assert.deepEqual(draft.next(), { text: draft.value, base: 'A\n\nfrom shell' })
  draft.saved()
  assert.equal(draft.dirty, false)
  draft.refresh('')
  assert.equal(draft.value, '')
})

test('reconnect across fsync does not duplicate context or discard the last edit', () => {
  for (const saved of ['old', 'first', 'first\n\ncontext', 'old\n\ncontext']) {
    const draft = new DraftBuffer('old')
    draft.edit('first')
    draft.next()
    draft.edit('last')
    draft.refresh(saved, true)
    assert.equal(draft.value, saved.includes('context') ? 'last\n\ncontext' : 'last')
    assert.deepEqual(draft.next(), { text: draft.value, base: saved })
    draft.saved()
    assert.equal(draft.dirty, false)
  }
})

test('storage errors and incompatible edits leave both versions available', () => {
  const draft = new DraftBuffer('old')
  draft.edit('unsaved')
  draft.next()
  draft.failed('disk full')
  draft.refresh('old')
  assert.equal(draft.failure, 'disk full')
  assert.equal(draft.next(), undefined)
  draft.refresh('external', true)
  assert.equal(draft.value, 'unsaved')
  assert.equal(draft.stored, 'external')
  assert.match(draft.failure!, /Compare/)
  draft.edit('external')
  assert.equal(draft.dirty, false)
  assert.equal(draft.failure, undefined)
})

test('clearing the composer is an acknowledged edit too', () => {
  const draft = new DraftBuffer('old')
  draft.edit('')
  assert.deepEqual(draft.next(), { text: '', base: 'old' })
  draft.edit('next')
  draft.saved('from terminal')
  assert.deepEqual(draft.next(), { text: 'next\n\nfrom terminal', base: 'from terminal' })
})

test('a lost acknowledgement for a clear never restores text the user deleted', () => {
  const draft = new DraftBuffer('old')
  draft.edit('')
  draft.next()
  draft.refresh('old', true)
  assert.deepEqual(draft.next(), { text: '', base: 'old' })
})
