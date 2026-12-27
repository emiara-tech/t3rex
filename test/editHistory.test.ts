import test from 'node:test'
import assert from 'node:assert/strict'
import { EditHistory } from '../src/editHistory.ts'

function state(text: string, start = text.length, end = start, direction = 'none') {
  return { text, start, end, direction }
}

test('coalesce adjacent typing, preserve selection and separate paste and new edits', () => {
  const edits = new EditHistory()
  edits.record(state(''), state('h'), 'insertText', 0)
  edits.record(state('h'), state('hi'), 'insertText', 40)
  const selected = state('hi', 0, 2, 'backward')
  edits.record(selected, state('🌍'), 'insertFromPaste', 75)
  assert.deepEqual(edits.replay(state('🌍'), false), selected)
  assert.deepEqual(edits.replay(selected, false), state(''))
  assert.deepEqual(edits.replay(state(''), true), selected)
  edits.record(selected, state('bye'), 'insertText', 80)
  assert.equal(edits.replay(state('bye'), true), undefined)
  assert.deepEqual(edits.replay(state('bye'), false), selected)
})

test('separate pauses, cursor movement, fields and externally supplied drafts', () => {
  const a = new EditHistory()
  const b = new EditHistory()
  a.record(state(''), state('a'), 'insertText', 10)
  a.record(state('a'), state('ab'), 'insertText', 2000)
  a.record(state('ab', 0), state('cab', 1), 'insertText', 2020)
  assert.equal(b.replay(state('cab'), false), undefined)
  assert.deepEqual(a.replay(state('cab'), false), state('ab', 0))
  assert.deepEqual(a.replay(state('ab'), false), state('a'))
  assert.equal(a.replay(state('a\n\nnew handoff'), true), undefined)
  assert.equal(a.replay(state('a'), false), undefined)
})

test('bound the edit stack by number of steps and text size', () => {
  const edits = new EditHistory()
  for (let i = 0; i < 100; i++)
    edits.record(state(String(i)), state(String(i + 1)), 'insertFromPaste', i)
  for (let i = 100; i > 20; i--)
    assert.deepEqual(edits.replay(state(String(i)), false), state(String(i - 1)))
  assert.equal(edits.replay(state('20'), false), undefined)
  const large = state('x'.repeat(512 * 1024))
  const larger = state(large.text + 'y')
  edits.record(large, larger, 'insertText', 1000)
  edits.record(larger, state('ok'), 'insertFromPaste', 1500)
  assert.deepEqual(edits.replay(state('ok'), false), larger)
  assert.equal(edits.replay(larger, false), undefined)
})
