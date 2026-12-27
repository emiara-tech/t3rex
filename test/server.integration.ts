import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Connection } from '../src/t3/connection.ts'
import { T3 } from '../src/t3/client.ts'
import { isolated, until } from './fixtures/connect.ts'

test('T3 Code with an isolated local ACP peer', { timeout: 90000 }, async (t) => {
  const { t3, draft, close, options, cwd } = await isolated()
  t.after(close)
  const errors: Error[] = []
  t3.onError = (e) => errors.push(e)
  await t.test(
    'passes selected effort and boolean controls through the real provider adapter',
    async () => {
      const withOptions = await t3.launch(
        {
          ...draft,
          modelSelection: {
            ...draft.modelSelection,
            options: [
              { id: 'effort', value: 'high' },
              { id: 'compact', value: true },
            ],
          },
        },
        'check-options',
      )
      t3.open(withOptions)
      await until('provider configuration', () => !!t3.timeline?.lastAnswer)
      assert.match(t3.timeline!.lastAnswer!, /Effort high, compact true, mode ask/)
    },
  )
  const id = await t3.launch(draft, 'Test the terminal')
  t3.open(id)
  const current = () => t3.directory.threads.get(id)!
  const finished = () => current().status === 'completed'
  const responding = () =>
    !!view().activeRun?.rootNodeId &&
    !!current().activeRunId &&
    view().rows.some(
      (row) =>
        row.runId === current().activeRunId &&
        row.type === 'assistant_message' &&
        row.text?.includes('Integration check'),
    )
  const view = () => t3.timeline!
  await t.test('streams a Markdown response and tracks its checkpoint', async () => {
    await until('streaming start', () => !!view().lastAnswer)
    await writeFile(join(cwd, 'example.txt'), 'modified by the test\n')
    await until('the first response', () => finished() && !!view().lastAnswer)
    assert.match(view().lastAnswer!, /const connected = true/)
    assert.equal(view().rows.filter((r) => r.type === 'user_message').length, 1)
    assert.equal(view().rows.filter((r) => r.type === 'assistant_message').length, 1)
    await until('a file checkpoint', () => view().turnCount > 0)
    const diff = await t3.diff(id, view().turnCount)
    assert.match(diff, /\+modified by the test/)
  })
  await t.test('changes title, pin and model through the same server', async () => {
    await t3.rename(id, 'Terminal integration')
    await t3.pin(id, true)
    await t3.configure(id, { modelSelection: { ...draft.modelSelection, model: 'other' } })
    await until(
      'thread changes',
      () =>
        current().title === 'Terminal integration' &&
        !!current().pinnedAt &&
        current().modelSelection.model === 'other',
    )
    await t3.pin(id, false)
    await t3.configure(id, { modelSelection: draft.modelSelection })
    await until(
      'model restored',
      () => !current().pinnedAt && current().modelSelection.model === draft.modelSelection.model,
    )
  })
  await t.test('responds to a real runtime request', async () => {
    await t3.send(current(), 'check-approval')
    await until('an approval card', () => view().pending[0]?.row?.type === 'approval_request')
    const pending = view().pending[0]
    assert.match(pending.row!.prompt ?? '', /preview/i)
    await t3.answer(id, pending.request.id, { decision: 'decline' })
    await until('approval response', () => finished() && view().lastAnswer?.includes('reject') === true)
    assert.equal(view().pending.length, 0)
  })
  await t.test('follows original and inherited messages when forking', async () => {
    const fork = await t3.fork(id)
    await until('fork in shell', () => t3.directory.threads.has(fork))
    t3.open(fork)
    await until('fork history', () => view().loaded)
    assert.match(view().lastAnswer ?? '', /reject/)
    t3.open(id)
    await until('parent history', () => view().loaded)
  })
  await t.test('queues a turn, resubscribes, cancels it, then interrupts work', async () => {
    await t3.send(current(), 'hold-open')
    await until('an active run', responding)
    const outcome = await t3.send(current(), 'held message')
    assert.equal(outcome, 'Queued')
    await until('a queued turn', () => view().queued.length === 1)
    t3.open(id)
    await until('a fresh snapshot', () => view().loaded && view().queued.length === 1)
    const run = view().queued[0]
    assert.equal(view().queuedText(run), 'held message')
    assert.ok(view().queuedUserMessage(run))
    await t3.editQueue(id, run.id, 'revised message')
    await until('edited turn in queue', () => view().queuedText(run) === 'revised message')
    await t3.cancelQueue(id, run.id)
    await until('queue empty', () => view().queued.length === 0)
    await t3.stopThread(id)
    await until('turn stopped', () => !view().activeRun && !current().activeRunId)
    assert.ok(!view().rows.some((item) => item.text === 'revised message' && view().visible(item)))
  })
  await t.test('promotes an existing queued message to steer the current run', async () => {
    await t3.send(current(), 'hold-open')
    await until('running before promotion', responding)
    const target = view().activeRun!.id
    await t3.send(current(), 'switch focus', 'queue')
    await until('pending promotion', () => view().queued.some((q) => view().queuedUserMessage(q)))
    const queued = view().queued.find((q) => view().queuedText(q) === 'switch focus')!
    await t3.promoteQueue(id, queued.id, target)
    await until('promoted message', () => finished() && view().queued.length === 0)
    const shown = view().rows.filter((item) => item.text === 'switch focus' && view().visible(item))
    assert.equal(shown.length, 1)
    assert.equal(shown[0].inputIntent, 'promoted_queued_to_steer')
  })
  await t.test('starts a specific queued message after stopping a turn', async () => {
    await t3.send(current(), 'hold-open')
    await until('running before queue pause', responding)
    await t3.send(current(), 'short-reply while stopped', 'queue')
    await until('queued before stop', () => view().queued.some((q) => view().queuedUserMessage(q)))
    const queued = view().queued[0]
    await t3.stopThread(id)
    await until('interrupted before start', () => !view().activeRun && !current().activeRunId)
    assert.equal(view().queued[0]?.id, queued.id)
    await t3.startQueue(id, queued.id)
    await until(
      'started one held message',
      () => finished() && !view().queued.length && view().lastAnswer === 'OK',
    )
  })
  await t.test('drives the orchestration lifecycle with two simulated peers', async () => {
    await t3.send(current(), 'hold-open')
    await until('parent fixture', responding)
    await t3.delegate(current(), view().activeRun!, 'Exercise the fixture', draft.modelSelection)
    await until('fixture task response', () =>
      [...view().tasks.values()].some((task) => task.status === 'completed'),
    )
    const task = [...view().tasks.values()][0]
    assert.ok(task.childThreadId)
    assert.equal(t3.directory.threads.get(task.childThreadId)?.lineage?.parentThreadId, id)
    assert.match(task.result ?? '', /Integration check/)
    if (current().activeRunId) await t3.stopThread(id)
    await until('task settled', () => !view().activeRun && !current().activeRunId)
  })
  await t.test('steers a running turn and keeps it out of the queue', async () => {
    await t3.send(current(), 'hold-open')
    await until('an active turn', responding)
    assert.equal(await t3.send(current(), 'change course', 'steer'), 'Steered')
    await until(
      'steer applied',
      () =>
        finished() &&
        view().rows.some((item) => item.text === 'change course' && item.inputIntent === 'steer'),
    )
    assert.equal(view().queued.length, 0)
  })
  await t.test('read-only session can observe a thread but cannot send', async () => {
    const connection = await Connection.connect({ ...options, readOnly: true })
    const observer = new T3(connection, undefined, true)
    try {
      await observer.start()
      observer.open(id)
      await until('read-only snapshot', () => !!observer.timeline?.loaded)
      await assert.rejects(observer.send(current(), 'forbidden'), /Read-only/)
      assert.throws(() => observer.rename(id, 'forbidden'), /Read-only/)
      assert.equal(observer.directory.threads.get(id)?.title, 'Terminal integration')
    } finally {
      observer.stop()
      await connection.close()
    }
  })
  await t.test('prepares an isolated worktree at the requested base', async () => {
    const work = await t3.launch(
      { ...draft, workspaceStrategy: { type: 'worktree', baseRef: 'HEAD', startFromOrigin: false } },
      'New worktree',
    )
    t3.open(work)
    await until('worktree checkout', () => t3.directory.threads.get(work)?.status === 'completed')
    const active = t3.directory.threads.get(work)!
    assert.ok(active.worktreePath && active.worktreePath !== cwd)
    assert.equal(t3.directory.worktreeThread(active.worktreePath)?.id, work)
  })
  await t.test('loads earlier history beyond the bounded thread snapshot', async () => {
    const long = await t3.launch(draft, 'short-reply 1')
    t3.open(long)
    for (let turn = 1; turn <= 12; turn++) {
      await until(
        'history turn ' + turn,
        () =>
          view().runs.size >= turn &&
          t3.directory.threads.get(long)?.status === 'completed' &&
          !view().activeRun,
      )
      if (turn < 12) await t3.send(t3.directory.threads.get(long)!, 'short-reply ' + (turn + 1))
    }
    t3.open(long)
    await until('bounded thread history', () => view().loaded)
    assert.ok(view().cursor)
    await t3.older()
    const messages = view()
      .rows.filter((row) => row.type === 'user_message')
      .map((row) => row.text)
    assert.deepEqual(
      messages,
      Array.from({ length: 12 }, (_, i) => 'short-reply ' + (i + 1)),
    )
    assert.equal(view().cursor, null)
  })
  assert.deepEqual(errors, [])
})
