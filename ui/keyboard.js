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
