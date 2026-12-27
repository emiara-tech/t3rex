import { init, renderToHtml } from '../vendor/words/dist/core.js'
import wasm from '../vendor/words/dist/words.wasm'
import { splitMarkdownBlocks } from '../vendor/t3/markdownStreamBlocks.ts'
import { githubHeadingSlug } from '../vendor/t3/markdownFragments.ts'
import { extractFenceLanguage, extractFenceTitle, highlighterLanguageOf } from '../vendor/t3/fence.ts'
import purify from 'dompurify'
import hljs from 'highlight.js/lib/common'
import diff from 'highlight.js/lib/languages/diff'
hljs.registerLanguage('diff', diff)
const decoder = new TextDecoder()
let ready = false
const options = {
  math: true,
  texDelimiters: true,
  autolinkBoundaries: true,
  cjk: true,
  singleTilde: true,
  windowsPaths: true,
  codeMeta: true,
  escapeHtml: true,
}
const safe = {
  ALLOWED_TAGS:
    'p pre code strong b em i del s ul li ol h1 h2 h3 h4 h5 h6 table thead tbody tr th td blockquote a br hr kbd sup sub details summary input img svg g text path rect line span div'.split(
      ' ',
    ),
  ALLOWED_ATTR:
    'class href src alt start type disabled checked data-meta width height viewBox d x y x1 y1 x2 y2 fill stroke stroke-width transform font-family font-size'.split(
      ' ',
    ),
  ALLOW_DATA_ATTR: false,
  RETURN_DOM_FRAGMENT: true,
}
function send(data) {
  window.webkit.messageHandlers.agent.postMessage(data)
}
function block(source, user) {
  const el = document.createElement('div')
  try {
    if (!ready) {
      init(new WebAssembly.Module(wasm))
      ready = true
    }
    const raw = renderToHtml(
      source,
      user ? { ...options, singleTilde: false, math: false, leadingWhitespace: true } : options,
    )
    el.append(purify.sanitize(decoder.decode(raw), safe))
  } catch {
    el.textContent = source
    el.className = 'plain'
    return el
  }
  for (const img of el.querySelectorAll('img')) {
    const path = img.getAttribute('src') || ''
    if (!path || path.includes('://') || path.startsWith('//')) {
      const a = document.createElement('a')
      a.textContent = img.alt || 'Image'
      if (/^https?:\/\//i.test(path)) a.href = path
      img.replaceWith(a)
      continue
    }
    img.src = 't3rex-image://local/image?path=' + encodeURIComponent(path)
    img.title = 'Reveal in Finder'
    img.onclick = (e) => {
      if (e.isTrusted) send({ kind: 'reveal', path })
    }
  }
  for (const box of el.querySelectorAll('input')) {
    box.type = 'checkbox'
    box.disabled = true
  }
  for (const link of el.querySelectorAll('a')) {
    const target = link.getAttribute('href') || ''
    if (/^https?:\/\//i.test(target)) continue
    link.removeAttribute('href')
    if (!target || target.startsWith('//')) continue
    link.className = 'local'
    if (target.startsWith('#')) {
      link.onclick = () =>
        Array.from(el.closest('article').querySelectorAll('h1,h2,h3,h4,h5,h6'))
          .find((h) => githubHeadingSlug(h.innerText) === target.slice(1))
          ?.scrollIntoView()
    } else {
      link.title = 'Reveal in Finder · ' + target
      link.onclick = (e) => {
        if (e.isTrusted) send({ kind: 'reveal', path: target })
      }
    }
  }
  for (const code of el.querySelectorAll('pre code')) {
    const language = extractFenceLanguage(code.className)
    const title = extractFenceTitle(code.dataset.meta)
    const bar = document.createElement('div')
    bar.className = 'codebar'
    bar.textContent = title ? title + '  ·  ' + language : language
    const copy = document.createElement('button')
    copy.textContent = 'Copy'
    copy.onclick = (e) => {
      if (!e.isTrusted) return
      send({ kind: 'copy', text: code.textContent })
      copy.textContent = 'Copied'
      setTimeout(() => (copy.textContent = 'Copy'), 1500)
    }
    bar.append(copy)
    code.parentNode.before(bar)
    const lang = highlighterLanguageOf(language)
    if (code.textContent.length <= 64000 && hljs.getLanguage(lang)) {
      code.className = 'hljs language-' + lang
      code.innerHTML = hljs.highlight(code.textContent, { language: lang, ignoreIllegals: true }).value
    }
  }
  return el
}
// Keep finished elements in place during streaming, including selections and code scroll positions.
export function markdown(text, user = false, previous) {
  const out = previous || document.createElement('article')
  out.className = user ? 'user' : 'answer'
  const blocks = splitMarkdownBlocks(text) || [text]
  for (const [index, source] of blocks.entries()) {
    const existing = out.children[index]
    if (existing?.source === source) continue
    const next = block(source, user)
    next.source = source
    if (!existing) {
      out.append(next)
      continue
    }
    // A list can extend the previous parser block. Keep identical rendered nodes in
    // place even when the block boundaries change under the reader's selection.
    let keep = 0
    while (existing.childNodes[keep]?.isEqualNode(next.childNodes[keep] ?? null)) keep++
    while (existing.childNodes.length > keep) existing.lastChild.remove()
    while (next.childNodes.length > keep) existing.append(next.childNodes[keep])
    existing.className = next.className
    existing.source = source
  }
  while (out.children.length > blocks.length) out.lastElementChild.remove()
  return out
}
