// A WebKit document has one native undo stack. Independent panes share the
// document, so an undo in one composer could otherwise edit an unrelated one.
export type TextState = {
  text: string
  start: number
  end: number
  direction: string
}

const characterLimit = 1024 * 1024
const stepLimit = 80
const grouping = new Set(['insertText', 'deleteContentBackward', 'deleteContentForward'])

export class EditHistory {
  private past: TextState[] = []
  private future: TextState[] = []
  private current?: TextState
  private type?: string
  private time = 0

  private add(stack: TextState[], value: TextState) {
    stack.push(value)
    let total = 0
    for (let i = stack.length - 1; i >= 0; i--) {
      total += stack[i].text.length
      if (total > characterLimit || stack.length - i > stepLimit) {
        stack.splice(0, i + 1)
        break
      }
    }
  }

  private check(text: string) {
    // A handoff, successful submission, or server refresh can replace the text
    // without an editing event. Never undo across that boundary.
    if (this.current?.text !== text) {
      this.past = []
      this.future = []
      this.type = undefined
    }
  }

  record(before: TextState, after: TextState, type: string, time: number) {
    this.check(before.text)
    if (before.text === after.text) return
    const continued =
      this.type === type &&
      (type === 'insertCompositionText' ||
        (grouping.has(type) &&
          time - this.time < 900 &&
          before.start === before.end &&
          before.start === this.current?.start &&
          before.end === this.current.end))
    if (!continued) this.add(this.past, before)
    this.current = after
    this.future = []
    this.type = type
    this.time = time
  }

  replay(from: TextState, redo: boolean) {
    this.check(from.text)
    const target = (redo ? this.future : this.past).pop()
    if (!target) return
    this.add(redo ? this.past : this.future, from)
    this.type = undefined
    this.current = target
    return target
  }
}
