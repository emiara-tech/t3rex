const paths = {
  shell: 'M5 4h14q3 0 3 3v10q0 3-3 3H5q-3 0-3-3V7q0-3 3-3zM6 9l3 3-3 3m6 0h5',
  agent: 'M5 4h14q3 0 3 3v8q0 3-3 3H9l-6 3V7q0-3 2-3zM7 9h10m-10 5h6',
  left: 'm14 6-6 6 6 6',
  right: 'm10 6 6 6-6 6',
  up: 'm6 15 6-6 6 6',
  down: 'm6 9 6 6 6-6',
  zoom: 'M4 10V4h6m4 0h6v6m0 4v6h-6m-4 0H4v-6',
  restore: 'M10 4v6H4m16 0h-6V4M4 14h6v6m4 0v-6h6',
  split: 'M3 5h18v14H3zM12 5v14',
  below: 'M4 3h16v18H4zM4 12h16',
  close: 'm6 6 12 12M6 18 18 6',
  plus: 'M5 12h14M12 5v14',
  check: 'm5 12 4 4L19 6',
  forward: 'M4 12h16m-7-7 7 7-7 7',
  external: 'M14 4h6v6M20 4 10 14M10 5H5v14h14v-5',
  minus: 'M5 12h14',
  more: 'M5 12h.1M12 12h.1M19 12h.1',
  lift: 'M5 9v11h12v-5M10 4h10v10H10z',
  folder: 'M3 6h7l2 2h9v11H3zM3 11h18',
  list: 'M8 6h12M8 12h12M8 18h12M4 6h.1M4 12h.1M4 18h.1',
  project: 'M4 4h16v16H4zM10 4v16',
  branch:
    'M6 8v8M8 16c1-4 10-1 10-8M6 3a2.5 2.5 0 1 0 .01 0M18 3a2.5 2.5 0 1 0 .01 0M6 16a2.5 2.5 0 1 0 .01 0',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0m-2 5 6 6',
  move: 'M5 8h15l-4-4m3 12H4l4 4',
  copy: 'M8 8h12v12H8zM4 16V4h12',
  back: 'm4 4 0 6h6M5 10a8 8 0 1 1 1 7',
  enter: 'M20 5v9H5m5-5-5 5 5 5',
  history: 'M4 10a8 8 0 1 1 1 7M4 4v6h6m2-3v6l3 2',
  edit: 'm4 20 5-1 11-11-4-4L5 15zM13 7l4 4',
  keys: 'M2 6h20v12H2zM6 10h.2m3.8 0h.2m3.8 0h.2m3.8 0h.2M8 14h8',
  trash: 'M4 6h16M9 6V3h6v3M6 6l1 14h10l1-14M10 10v6m4-6v6',
  eye: 'M2 12q10-13 20 0-10 13-20 0M12 9.5a2.5 2.5 0 1 0 .01 0',
  hide: 'M2 12q10-13 20 0-10 13-20 0M12 9.5a2.5 2.5 0 1 0 .01 0M4 20 20 4',
  pause: 'M9 5v14M15 5v14',
  play: 'M7 4l12 8-12 8z',
  link: 'M9 3v5m6-5v5M6 8h12v3a6 6 0 0 1-12 0zM12 17v4',
}
export function icon(name) {
  const ns = 'http://www.w3.org/2000/svg'
  const el = document.createElementNS(ns, 'svg')
  el.setAttribute('viewBox', '0 0 24 24')
  el.setAttribute('class', 'icon ' + name)
  el.setAttribute('aria-hidden', 'true')
  const path = document.createElementNS(ns, 'path')
  path.setAttribute('d', paths[name] || paths.more)
  el.append(path)
  return el
}
export function el(tag, cls = '', text = '') {
  const element = document.createElement(tag)
  if (cls) element.className = cls
  if (text) element.textContent = text
  return element
}
export function button(name, label, action) {
  const b = el('button', 'icon-btn')
  b.title = label
  b.setAttribute('aria-label', label)
  b.append(icon(name))
  b.onmousedown = (e) => e.preventDefault()
  b.onclick = (e) => {
    e.stopPropagation()
    action(e)
  }
  return b
}
