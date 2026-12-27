import assert from 'node:assert/strict'
import { test } from 'node:test'
import { inspectable, itemBody, preview } from '../src/t3/detail.ts'
import type { Item } from '../src/t3/types.ts'

const item: Item = {
  id: 'item',
  threadId: 'test',
  ordinal: 1,
  type: 'command_execution',
  status: 'completed',
  input: 'show-fixture-output',
  output: 'plain text',
  exitCode: 0,
}

test('activity previews mark clipped fields and withheld bodies without projecting provider metadata', () => {
  assert.equal(preview(item).more, false)
  assert.equal(preview({ ...item, outputOmitted: true }).more, true)
  assert.equal(preview({ ...item, diffStr: '+'.repeat(32001) }).more, true)
  assert.equal(preview({ ...item, input: 'a'.repeat(8001) }).more, true)
  const output = '<input>\n'.repeat(4000)
  const projected = preview({ ...item, output, providerInstanceId: 'private' })
  assert.equal(projected.output?.length, 16000)
  assert.equal(projected.more, true)
  assert.ok(!JSON.stringify(projected).includes('private'))
  const body = itemBody({ ...item, output })
  assert.equal(body.text, item.input + '\n\n' + output + '\n\nExit 0')
  assert.equal(body.truncated, false)
})

test('unavailable or unrelated turn items do not expose a detail view', () => {
  for (const type of ['approval_request', 'user_input_request', 'secret_request', 'assistant_message']) {
    const row = { ...item, type }
    assert.deepEqual(preview(row), {})
    assert.ok(!inspectable(row))
    assert.throws(() => itemBody(row))
  }
  assert.throws(() => itemBody({ ...item, outputExpired: true }))
  assert.equal(preview({ ...item, outputExpired: true }).output, undefined)
  assert.throws(() => itemBody({ ...item, outputOmitted: true }))
})

test('preview clipping does not put a lone surrogate into a Rust IPC event', () => {
  const row = preview({
    ...item,
    input: 'a'.repeat(7999) + '🌱',
    output: 'b'.repeat(15999) + '🌱',
    diffStr: '+'.repeat(31999) + '🌱',
  })
  assert.ok(row.input?.isWellFormed())
  assert.ok(row.output?.isWellFormed())
  assert.ok(row.diffStr?.isWellFormed())
  assert.ok(row.more)
})

test('large tool output shows the beginning and outcome and keeps UTF-8 boundaries', () => {
  const body = itemBody({ ...item, input: 'a', output: '🌱'.repeat(600000) + 'outcome' })
  assert.ok(body.truncated)
  assert.ok(body.text.startsWith('a\n\n🌱'))
  assert.ok(body.text.endsWith('outcome\n\nExit 0'))
  assert.ok(body.text.isWellFormed())
  assert.ok(body.text.length < 1050000)
})
