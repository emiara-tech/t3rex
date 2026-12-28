import assert from 'node:assert/strict'
import { test } from 'node:test'
import xterm from '@xterm/xterm'
import { locate, reach, reader, recall } from '../src/reading.ts'

async function terminal(text = '', cols = 20, rows = 5, scrollback = 200) {
  const options = { allowProposedApi: true, scrollOnEraseInDisplay: true }
  const term = new xterm.Terminal({ cols, rows, scrollback, ...options })
  const write = (text: string) => new Promise<void>((done) => term.write(text, done))
  const { mark, read: see } = reader(term)
  await write(text)
  const find = (text: string) => locate(term.buffer.active, term.rows, text)
  return { term, write, mark, see, find }
}
const lines = (count: number) =>
  Array.from({ length: count }, (_, i) => 'line ' + (i + 1) + '\r\n').join('')

test('an agent reads whole lines where the terminal breaks them', async () => {
  const { term, see } = await terminal(
    '$ echo a command that is longer than a row\r\n漢字 done   \r\n$ ',
  )
  const text = '$ echo a command that is longer than a row\n漢字 done\n$'
  assert.deepEqual(see({}), { text, above: 0, below: 0, full: false, found: false })
  term.resize(9, 5)
  assert.equal(see({ lines: 50 }).text, text)
  assert.equal(see({ lines: 2 }).text, '漢字 done\n$')
  assert.equal(see({ lines: 2 }).above, 1)
  assert.equal((await terminal('\r\n\r\n')).see({}).text, '')
})

test('without more to ask it gets what the person sees, also when they scrolled back', async () => {
  const { term, see } = await terminal(lines(30) + '$ ')
  assert.deepEqual(see({}), {
    text: 'line 27\nline 28\nline 29\nline 30\n$',
    above: 26,
    below: 0,
    full: false,
    found: false,
  })
  term.scrollLines(-10)
  const back = see({ find: 'line 30' })
  assert.equal(back.text, 'line 17\nline 18\nline 19\nline 20\nline 21')
  assert.deepEqual([back.above, back.below, back.found], [16, 10, true])
  assert.equal(see({ lines: 3 }).text, 'line 29\nline 30\n$')
})

test('the output of a command starts below it and never matches what was typed', async () => {
  const { write, mark, see } = await terminal('listening\r\n~/project $ ')
  const typed = 'npm run dev  --port 4000'
  const since = mark(typed)
  await write(typed + '\r\n')
  const ask = (more = {}) => see({ since, typed, ...more })
  assert.deepEqual([ask({ find: 'port 4000' }).found, ask({ find: 'listening' }).found], [false, false])
  assert.equal(ask().text, '')
  await write(lines(12) + 'on port 4000\r\n')
  assert.equal(ask({ find: 'port 4000' }).found, true)
  assert.deepEqual([ask({ lines: 2 }).text, ask({ lines: 2 }).above], ['line 12\non port 4000', 11])
  assert.equal(ask().text.split('\n').length, 13)
  // An edited line stays, because it is no longer the one that was suggested.
  assert.match(see({ since, typed: 'npm test' }).text, /^~\/project \$ npm run dev/)
})

test('a command that ran before is not taken for the new one', async () => {
  const typed = './test failed.js'
  const { write, mark, see } = await terminal(`$ ${typed}\r\n1 failed\r\n$ `)
  const ask = { since: mark(typed), typed, find: 'failed' }
  // Nothing, a part and all of the command is on the screen before it prints anything.
  for (const part of ['', './test failed', '.js', '\r\n']) {
    await write(part)
    assert.equal(see(ask).found, false)
  }
  await write('2 failed\r\n$ ')
  assert.deepEqual([see(ask).text, see(ask).found], ['2 failed\n$', true])
})

test('a prompt that shrinks when its command starts keeps the first output', async () => {
  const { write, mark, see } = await terminal('$ make\r\nold\r\n~/project\r\n(main)\r\n$ ', 20, 9)
  const since = mark('make')
  await write('make')
  await write('\x1b[2A\r\x1b[J> make\r\nmake: 1\r\nlines\r\n')
  assert.equal(see({ since, typed: 'make' }).text, 'make: 1\nlines')
})

test('a new width does not move the start of the output', async () => {
  const { term, write, mark, see } = await terminal('a line of two rows here\r\n'.repeat(3) + '$ ')
  const since = mark('make')
  await write('make\r\none\r\ntwo\r\n')
  for (const cols of [7, 60, 11]) {
    term.resize(cols, 5)
    assert.equal(see({ since, typed: 'make' }).text, 'one\ntwo')
  }
})

test('a program that clears the screen starts over', async () => {
  const typed = './watch'
  const clears = [
    '\x1b[H\x1b[2J\x1b[3J',
    '\x1b[2J\x1b[3J\x1b[H',
    '\x1b[2J\x1b[H',
    '\x1b[1;1H\x1b[0J',
    '\x1bc',
  ]
  for (const clear of clears)
    for (const before of ['', '$ ./watch\r\nready\r\n', lines(9) + 'ready\r\n']) {
      const { write, mark, see } = await terminal(before + '~/project\r\n$ ')
      const ask = { since: mark(typed), typed, find: 'ready' }
      await write(typed + '\r\n' + clear)
      assert.deepEqual([see(ask).text, see(ask).found], ['', false], JSON.stringify([clear, before]))
      await write('ready\r\n')
      assert.deepEqual([see(ask).text, see(ask).found], ['ready', true])
      await write(lines(8) + clear + 'again')
      assert.match(see(ask).text, /again$/)
    }
})

test('a shell that draws its first prompt again has not cleared the screen', async () => {
  const { write, mark, see } = await terminal('\x1b[?2004h~/project\r\n> ')
  const ask = { since: mark('make'), typed: 'make', find: 'make' }
  await write('make\x1b[A\r\x1b[J> make\x1b[?2004l\r\r\n')
  assert.deepEqual([see(ask).text, see(ask).found], ['', false])
  await write('done\r\n')
  assert.equal(see(ask).text, 'done')
})

test('a full-screen program is read as it is', async () => {
  const { write, mark, see } = await terminal(lines(9))
  const since = mark('menu')
  await write('\x1b[?1049h\x1b[Hmenu\r\n> quit')
  assert.deepEqual(see({ since, typed: 'menu' }), {
    text: 'menu\n> quit',
    above: 0,
    below: 0,
    full: true,
    found: false,
  })
  assert.equal(mark('menu'), null)
  await write('\x1b[?1049l')
  assert.equal(see({}).full, false)
})

test('a text to point at is found by its cells, first where the person looks', async () => {
  const { term, write, find } = await terminal('漢字 error: 𝒳 here\r\n')
  assert.deepEqual(find('error'), [{ row: 0, x: 5, width: 5 }])
  assert.deepEqual(find('𝒳 here'), [{ row: 0, x: 12, width: 6 }])
  await write('a long line where the error is\r\n')
  assert.deepEqual(find('the error'), [
    { row: 1, x: 18, width: 2 },
    { row: 2, x: 0, width: 7 },
  ])
  await write(lines(20))
  assert.equal(find('error')[0].row, 2)
  term.scrollToTop()
  await write('error\r\n')
  assert.equal(find('error')[0].row, 2)
  term.scrollToBottom()
  assert.equal(find('error')[0].row, term.buffer.active.baseY + 3)
  assert.deepEqual(find('missing'), [])
})

test('a note learns where the text beside it ends', async () => {
  const { term } = await terminal('ab\r\n漢字  \r\n\r\nlonger\r\n')
  const end = (from: number, to: number) => reach(term.buffer.active, from, to)
  assert.deepEqual([end(0, 1), end(0, 2), end(2, 3), end(0, 9), end(50, 60)], [2, 4, 0, 6, 0])
})

test('another conversation is read as messages, with its tools in brackets', () => {
  const rows = [
    { type: 'user_message', text: 'Why is it slow?', attachments: ['trace.json'] },
    { type: 'reasoning', text: 'private' },
    { type: 'checkpoint', status: 'ready' },
    { type: 'command_execution', status: 'completed', input: 'cargo bench\n--all' },
    { type: 'dynamic_tool', status: 'failed', toolName: 'fetch' },
    { type: 'assistant_message', markdown: 'It sorts **twice**.' },
    { type: 'todo_list', steps: [{ id: '1', text: 'Sort once', status: 'completed' }] },
    { type: 'error', error: 'Rate limited' },
  ]
  const text = [
    'Person: Why is it slow?\ntrace.json',
    '(cargo bench)\n(fetch, failed)',
    'Agent: It sorts **twice**.',
    '[x] Sort once',
    'T3: Rate limited',
  ].join('\n\n')
  assert.deepEqual(recall(rows, { find: 'twice' }), {
    text,
    above: 0,
    below: 0,
    full: false,
    found: true,
  })
  assert.deepEqual(
    [recall(rows, { lines: 1 }).text, recall(rows, { lines: 1 }).above],
    ['T3: Rate limited', 10],
  )
  assert.equal(recall([], {}).text, '')
})
