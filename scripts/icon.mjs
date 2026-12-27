import { Resvg } from '@resvg/resvg-js'
import { readFile, writeFile } from 'node:fs/promises'
const input = await readFile('packaging/icon.svg')
const icon = new Resvg(input).render().asPng()
const path = 'desktop/icon.png'
if (process.argv.includes('--check')) {
  if (!icon.equals(await readFile(path))) throw Error('Refresh the application icon with pnpm run icon')
} else await writeFile(path, icon)
