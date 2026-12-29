// Bundle the entire view into one content-addressed, offline document.
// Source code never crosses the application event channel.
import { build } from 'esbuild'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'

const root = resolve(process.argv[2] ?? 'dist/studio')
const read = (file) => readFile(file, 'utf8')
await mkdir(root, { recursive: true })
await build({
  entryPoints: ['src/bridge.ts'],
  bundle: true,
  platform: 'node',
  target: 'node22',
  outfile: root + '/bridge.cjs',
  legalComments: 'inline',
})
const script = (
  await build({
    entryPoints: ['ui/workspace.js'],
    bundle: true,
    write: false,
    platform: 'browser',
    format: 'iife',
    target: 'safari17',
    charset: 'utf8',
    loader: { '.wasm': 'binary', '.html': 'text', '.css': 'text' },
    minify: true,
    legalComments: 'inline',
  })
).outputFiles[0].text
  .replace(/<\/script/gi, '<\\/script')
  .replaceAll('\r\n', '\n')
const css = [
  await read('node_modules/@xterm/xterm/css/xterm.css'),
  await read('ui/workspace.css'),
  await read('ui/setup.css'),
].join('\n')
const hash = createHash('sha256').update(script).digest('base64')
const page = (await read('ui/workspace.html'))
  .replace('__HASH__', hash)
  .replace('__STYLE__', () => css)
  .replace(/<script>\s*__SCRIPT__\s*<\/script>/, () => '<script>' + script + '</script>')
if (!page.includes('<script>' + script + '</script>') || !page.includes("'sha256-" + hash + "'")) {
  throw Error('Workspace script and Content Security Policy disagree')
}
await writeFile(root + '/workspace.html', page)
const notices = []
for (const file of [
  'LICENSE',
  'docs/T3-LICENSE.txt',
  'docs/Exact-LICENSE.txt',
  'vendor/words/LICENSE.md',
  'vendor/words/NOTICE.md',
]) {
  notices.push(file, await read(file))
}
const { dependencies } = JSON.parse(await read('package.json'))
for (const name of Object.keys(dependencies)) {
  const path = 'node_modules/' + name
  const files = (await readdir(path)).filter((file) => /^(license|notice)([.-].*)?$/i.test(file))
  if (!files.length) throw Error('No license found for ' + name)
  for (const file of files) notices.push(name + ' ' + file, await read(path + '/' + file))
}
await writeFile(root + '/Notices.txt', notices.join('\n\n'))
console.log(
  'Built the T3 adapter and the offline workspace (' +
    Math.ceil(Buffer.byteLength(page) / 1024) +
    ' KiB).',
)
