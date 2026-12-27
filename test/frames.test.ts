import test from 'node:test'
import assert from 'node:assert/strict'
import { decodeFrame, FrameEncoder, type Contents, type Decoded, type Frame } from '../src/t3/frames.ts'

const transport = (f: Frame): Frame => JSON.parse(JSON.stringify(f))
const history = [{ title: 'Example' }]
const providers = [{ label: 'Local fixture', model: 'chosen' }]
const full = {
  rows: [
    { id: 'one', text: 'foo' },
    { id: 'answer', text: '🌱' },
  ],
  providers,
  history,
}

test('a stream keeps the same history rows, appends text and recovers from lost and reordered updates', () => {
  const writer = new FrameEncoder()
  const first = transport(writer.encode('one', full))
  const before = decodeFrame(undefined, first)!
  const rows = [full.rows[0], { id: 'answer', text: '🌱 update' }]
  const next = transport(writer.encode('two', { ...full, rows }))
  assert.equal(next.providers, undefined)
  assert.equal(next.history, undefined)
  assert.equal(next.change?.insert[0].text, ' update')
  const after = decodeFrame(before, next)!
  assert.equal(after.rows[0], before.rows[0])
  assert.equal(after.providers, before.providers)
  assert.equal(after.history, before.history)
  assert.deepEqual(after.rows, rows)
  assert.equal(decodeFrame(undefined, next), undefined)
  const third = transport(writer.encode('three', { ...full, rows: rows.slice(1) }))
  assert.equal(decodeFrame(before, third), undefined)
  assert.equal(decodeFrame(after, next), undefined)
  assert.equal(decodeFrame(after, { ...third, change: { start: 0, remove: 5, insert: [] } }), undefined)
  const reset = transport(new FrameEncoder().encode('four', full))
  assert.deepEqual(decodeFrame(after, reset), { ...full, frame: 'four' })
})

test('frame splices reconstruct edits, history pages, queue removals and provider changes', () => {
  const source: Contents = { rows: [], providers: [], history: [] }
  const writer = new FrameEncoder()
  let previous: Decoded | undefined
  for (let step = 0; step < 600; step++) {
    const row = { id: 'row' + step, text: 'reply ' + step }
    const old = source.rows
    if (step % 9 === 1) source.rows = [row, ...old]
    else if (step % 9 === 2) source.rows = old.map((r, i) => (i === 0 ? { ...r, text: 'edited' } : r))
    else if (step % 9 === 3)
      source.rows = old.map((r, i) => (i === 1 ? { ...r, text: r.text + ' λ' } : r))
    else if (step % 9 === 4) source.rows = old.filter((_, i) => i % 3 !== 1)
    else if (step % 9 === 5) source.rows = old.toReversed()
    else if (step % 9 === 6) source.providers = [{ id: step }]
    else if (step % 9 === 7) source.history = [{ id: step }]
    else source.rows = [...old, row]
    const frame = String(step)
    const data = transport(writer.encode(frame, source))
    previous = decodeFrame(previous, data)
    assert.deepEqual(previous, { ...source, frame })
  }
})
