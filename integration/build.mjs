import { build } from 'esbuild'
import { copyFile, mkdir, writeFile, readFile, readdir } from 'node:fs/promises'
const dest = 'dist/Assets'
await mkdir(dest + '/ui', { recursive: true })
await mkdir(dest + '/bin', { recursive: true })
await build({
  entryPoints: ['src/bridge.ts'],
  bundle: true,
  platform: 'node',
  target: 'node22',
  outfile: dest + '/bridge.cjs',
})
await build({
  entryPoints: ['ui/chat.js'],
  bundle: true,
  platform: 'browser',
  loader: { '.wasm': 'binary' },
  target: 'safari17',
  outfile: dest + '/ui/chat.js',
})
for (const name of ['chat.css', 'chat.html']) await copyFile('ui/' + name, dest + '/ui/' + name)
await copyFile('node_modules/highlight.js/styles/github-dark.css', dest + '/ui/code.css')
await copyFile('integration/agent', dest + '/bin/agent')
await copyFile('integration/tmux.conf', dest + '/tmux.conf')
const all = [
  await readFile('vendor/words/LICENSE.md', 'utf8'),
  await readFile('vendor/words/NOTICE.md', 'utf8'),
]
for (const name of ['dompurify', 'highlight.js', 'ws']) {
  const folder = 'node_modules/' + name
  const file = (await readdir(folder)).find((f) => /^LICENSE(\.txt|\.md)?$/i.test(f))
  all.push(name, await readFile(folder + '/' + file, 'utf8'))
}
await writeFile(dest + '/Notices.txt', all.join('\n\n'))
