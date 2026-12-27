import { EditHistory } from '../src/editHistory.ts'
import { awaitCharacter, composing } from './keyboard.js'

const histories = new WeakMap()
const pending = new WeakMap()
function editor(target) {
  return (
    (target instanceof HTMLTextAreaElement ||
      (target instanceof HTMLInputElement && ['search', 'text'].includes(target.type))) &&
    !target.readOnly &&
    !target.disabled &&
    !target.closest('.xterm')
  )
}
function snapshot(field) {
  return {
    text: field.value,
    start: field.selectionStart,
    end: field.selectionEnd,
    direction: field.selectionDirection,
  }
}

function replay(field, redo) {
  const target = histories.get(field)?.replay(snapshot(field), redo)
  if (!target) return
  field.value = target.text
  field.setSelectionRange(target.start, target.end, target.direction)
  field.dispatchEvent(
    new InputEvent('input', {
      bubbles: true,
      composed: true,
      inputType: redo ? 'historyRedo' : 'historyUndo',
    }),
  )
}

// Keyboard commands apply to the editor that actually owns the caret,
// including in a pane's shadow tree. Preserve terminal control sequences.
export function editShortcut(e, mac) {
  if (composing(e) || e.altKey || !(mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey))
    return false
  const key = e.key.toLowerCase()
  if (key !== 'z' && (mac || e.shiftKey || key !== 'y')) return false
  const field = e.composedPath()[0]
  if (!editor(field)) return false
  replay(field, key === 'y' || e.shiftKey)
  return true
}

function remember(field) {
  pending.set(field, snapshot(field))
}

export function resetEditing(field) {
  histories.delete(field)
  pending.delete(field)
}

export function installEditing() {
  window.addEventListener(
    'beforeinput',
    (e) => {
      // WebKit's Edit menu can target the *last* field edited even when
      // another tab is open. Route native commands by focus as well.
      if (e.inputType === 'historyUndo' || e.inputType === 'historyRedo') {
        if (!e.cancelable) return
        e.preventDefault()
        const root = document.activeElement
        const field = root?.shadowRoot?.activeElement ?? root
        if (editor(field)) replay(field, e.inputType === 'historyRedo')
        return
      }
      const field = e.composedPath()[0]
      if (editor(field)) remember(field)
    },
    true,
  )
  window.addEventListener(
    'input',
    (e) => {
      const field = e.composedPath()[0]
      const before = pending.get(field)
      pending.delete(field)
      if (!before || !editor(field) || e.inputType?.startsWith('history')) return
      let history = histories.get(field)
      if (!history) {
        history = new EditHistory()
        histories.set(field, history)
      }
      history.record(before, snapshot(field), e.inputType, performance.now())
    },
    true,
  )
}

export function commitCharacter(e) {
  if (e.key !== 'Enter' || e.charCode === 13 || composing(e) || !awaitCharacter(e)) return
  const field = e.composedPath()[0]
  if (
    !(field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement) ||
    field.closest('.xterm') ||
    field.readOnly ||
    field.selectionStart == null
  )
    return
  // WebKit would insert a line break for this keypress. Use the editor
  // command to preserve undo, selection and the usual input event.
  e.preventDefault()
  if (e.charCode < 32 || e.charCode === 127) return
  const data = String.fromCodePoint(e.charCode)
  remember(field)
  if (!document.execCommand('insertText', false, data)) {
    field.setRangeText(data, field.selectionStart, field.selectionEnd, 'end')
    field.dispatchEvent(
      new InputEvent('input', { data, bubbles: true, composed: true, inputType: 'insertText' }),
    )
  }
}
