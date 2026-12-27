import { init, renderToHtml } from '../vendor/words/dist/core.js'
import wasm from '../vendor/words/dist/words.wasm'
import { splitMarkdownBlocks, githubHeadingSlug } from '../vendor/t3/markdownStreamBlocks.ts'
import { extractFenceLanguage, extractFenceTitle, highlighterLanguageOf } from '../vendor/t3/fence.ts'
import purify from 'dompurify'
import hljs from 'highlight.js/lib/common'
import diff from 'highlight.js/lib/languages/diff'
import { handoffParts } from '../src/patch.ts'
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
function block(source, user, send) {
  const el = document.createElement('div')
  const paths = new WeakMap()
  try {
    if (!ready) {
      init(new WebAssembly.Module(wasm))
      ready = true
    }
    const raw = renderToHtml(
      source,
      user ? { ...options, singleTilde: false, math: false, leadingWhitespace: true } : options,
    )
    const fragment = purify.sanitize(decoder.decode(raw), safe)
    // Keep the sanitized nodes inert until all resource attributes have
    // been removed. Even a detached element can cause WebKit to fetch a URL.
    for (const item of fragment.querySelectorAll('[src]')) {
      if (item.localName === 'img') paths.set(item, item.getAttribute('src'))
      item.removeAttribute('src')
    }
    for (const item of fragment.querySelectorAll('[href]')) {
      if (item.localName === 'a') paths.set(item, item.getAttribute('href'))
      item.removeAttribute('href')
    }
    for (const item of fragment.querySelectorAll('[fill], [stroke]')) {
      for (const attr of ['fill', 'stroke'])
        if (/url\s*\(/i.test(item.getAttribute(attr))) item.removeAttribute(attr)
    }
    el.append(fragment)
  } catch {
    el.textContent = source
    el.className = 'plain'
    return el
  }
  for (const img of el.querySelectorAll('img')) {
    const path = paths.get(img) || ''
    if (!path || /^[a-z][\w+.-]*:/i.test(path) || path.startsWith('//')) {
      const a = document.createElement('a')
      a.textContent = img.alt || 'Image'
      if (/^https?:\/\//i.test(path)) paths.set(a, path)
      img.replaceWith(a)
      continue
    }
    img.alt ||= 'Local image'
    img.title = 'Show in folder'
    send({
      kind: 'image',
      path,
      done: (url) => {
        if (url && /^data:image\/(?:png|jpeg|webp|gif);base64,/.test(url)) img.src = url
        else img.title = 'This image is unavailable or outside the checkout.'
      },
    })
    img.onclick = (e) => {
      if (e.isTrusted) send({ kind: 'reveal', path })
    }
  }
  for (const box of el.querySelectorAll('input')) {
    box.type = 'checkbox'
    box.disabled = true
  }
  for (const link of el.querySelectorAll('a')) {
    const target = paths.get(link) || ''
    if (/^https?:\/\//i.test(target)) {
      let destination
      try {
        destination = new URL(target)
      } catch {
        continue
      }
      if (destination.username || destination.password) continue
      link.href = destination.href
      link.title = destination.href
      link.rel = 'noopener noreferrer'
      link.onclick = (e) => {
        e.preventDefault()
        if (e.isTrusted) send({ kind: 'browse', url: destination.href })
      }
      continue
    }
    if (!target || target.startsWith('//') || /^[a-z][\w+.-]*:/i.test(target)) continue
    link.className = 'local'
    if (target.startsWith('#')) {
      link.onclick = () =>
        Array.from(el.closest('article').querySelectorAll('h1,h2,h3,h4,h5,h6'))
          .find((h) => githubHeadingSlug(h.innerText) === target.slice(1))
          ?.scrollIntoView()
    } else {
      link.title = 'Show in folder · ' + target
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

// A Git patch can itself contain Markdown, links, images or code fences. Keep
// the original bytes visible as code. The server still receives the plain text.
function patchView(source, send) {
  const view = document.createElement('details')
  view.className = 'patch'
  const heading = document.createElement('summary')
  const files = source.match(/^diff --git /gm)?.length || 1
  const changes = document.createElement('span')
  const added = source.match(/^\+(?!\+\+ )/gm)?.length || 0
  const removed = source.match(/^-(?!-- )/gm)?.length || 0
  changes.textContent = '  +' + added + '  −' + removed
  heading.append('Git diff · ' + files + (files === 1 ? ' file' : ' files'), changes)
  const copy = document.createElement('button')
  copy.textContent = 'Copy'
  copy.onclick = (event) => {
    event.preventDefault()
    if (event.isTrusted) send({ kind: 'copy', text: source })
  }
  heading.append(copy)
  const pre = document.createElement('pre')
  const code = document.createElement('code')
  code.className = 'language-diff'
  if (source.length <= 64000)
    code.innerHTML = hljs.highlight(source, { language: 'diff', ignoreIllegals: true }).value
  else code.textContent = source
  pre.append(code)
  view.append(heading, pre)
  return view
}

// Keep finished elements in place during streaming, including selections and code scroll positions.
export function markdown(text, user = false, previous, send, selected) {
  const out = previous || document.createElement('article')
  out.className = user ? 'user' : 'answer'
  // Late syntax (HTML, repeated headings, reference links) can make T3's
  // parser combine previously separate blocks. Keep the selected prefix
  // intact and render only the new suffix until the selection is cleared.
  let frozen = 0
  if (selected && !user) {
    const existing = Array.from(out.children)
    frozen = existing.findLastIndex((node) => selected.intersectsNode(node)) + 1
    const prefix = existing
      .slice(0, frozen)
      .map((node) => node.source)
      .join('')
    if (!text.startsWith(prefix)) return out
    if (prefix && text.length > prefix.length && !prefix.endsWith('\n\n')) {
      const end = text.indexOf('\n\n', prefix.length - 1)
      if (end === -1) return out
      text = text.slice(end + 2)
    } else text = text.slice(prefix.length)
  }
  const parts = user ? handoffParts(text) : text ? [{ source: text, patch: false }] : []
  const blocks = parts.flatMap((part) => {
    if (part.patch) return [part]
    return (splitMarkdownBlocks(part.source) || [part.source]).map((source) => ({
      source,
      patch: false,
    }))
  })
  for (const [offset, { source, patch }] of blocks.entries()) {
    const index = frozen + offset
    const existing = out.children[index]
    if (existing?.source === source && existing.classList.contains('patch') === patch) continue
    if (existing && selected?.intersectsNode(existing)) continue
    const next = patch ? patchView(source, send) : block(source, user, send)
    next.source = source
    if (!existing) {
      out.append(next)
      continue
    }
    if (existing.nodeName !== next.nodeName) {
      existing.replaceWith(next)
      continue
    }
    // A list can extend the previous parser block. Keep identical rendered nodes in
    // place even when the block boundaries change under the reader's selection.
    const a = existing.lastChild,
      b = next.lastChild
    // Apple and GTK WebKit preserve selection offsets for Text.appendData.
    if (
      a &&
      b &&
      existing.childNodes.length === next.childNodes.length &&
      [...existing.childNodes].slice(0, -1).every((n, i) => n.isEqualNode(next.childNodes[i])) &&
      a.nodeName === 'P' &&
      b.nodeName === 'P' &&
      a.childNodes.length === 1 &&
      b.childNodes.length === 1 &&
      a.firstChild.nodeType === Node.TEXT_NODE &&
      b.firstChild.nodeType === Node.TEXT_NODE &&
      b.textContent.startsWith(a.textContent)
    ) {
      a.firstChild.appendData(b.textContent.slice(a.textContent.length))
      existing.source = source
      continue
    }
    let keep = 0
    while (existing.childNodes[keep]?.isEqualNode(next.childNodes[keep] ?? null)) keep++
    while (existing.childNodes.length > keep) existing.lastChild.remove()
    while (next.childNodes.length > keep) existing.append(next.childNodes[keep])
    existing.className = next.className
    existing.source = source
  }
  while (out.children.length > frozen + blocks.length && !selected?.intersectsNode(out.lastElementChild))
    out.lastElementChild.remove()
  return out
}
