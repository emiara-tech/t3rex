// GTK's simple input method can commit text without composition events.
// Return then has keyCode 13 on keydown, but the actual character on
// keypress. Let WebKit deliver that character before deciding to submit.
export const composing = (e) => e.isComposing || (e.type === 'keydown' && e.keyCode === 229)

export const awaitCharacter = (e) =>
  navigator.platform.startsWith('Linux') &&
  !e.metaKey &&
  !e.ctrlKey &&
  !e.altKey &&
  (e.key === 'Enter' || e.key.length === 1)

export function onReturn(field, accept) {
  function handle(e) {
    if (e.key !== 'Enter' || e.defaultPrevented || composing(e)) return
    if (awaitCharacter(e) ? e.type === 'keypress' && e.charCode === 13 : e.type === 'keydown') accept(e)
  }
  field.addEventListener('keydown', handle)
  field.addEventListener('keypress', handle)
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
  if (!document.execCommand('insertText', false, data)) {
    field.setRangeText(data, field.selectionStart, field.selectionEnd, 'end')
    field.dispatchEvent(
      new InputEvent('input', { data, bubbles: true, composed: true, inputType: 'insertText' }),
    )
  }
}
