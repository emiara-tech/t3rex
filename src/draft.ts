// The service is the sole writer. Allow one outstanding write per composer,
// coalescing typing while fsync or a remote transport is slow.
export class DraftBuffer {
  value: string
  stored: string
  writing?: string
  failure?: string

  constructor(text: string) {
    this.value = this.stored = text
  }

  get dirty() {
    return this.writing != null || this.value !== this.stored
  }

  edit(text: string) {
    this.value = text
    if (text === this.stored) this.failure = undefined
  }

  next() {
    if (this.writing != null || !this.dirty || this.failure) return
    this.writing = this.value
    return { text: this.value, base: this.stored }
  }

  // The writer may already have appended one or more shell handoffs. Never
  // allow an older acknowledgement to replace changes made during the write.
  saved(merged?: string) {
    const sent = this.writing
    if (sent == null) return
    this.writing = undefined
    this.failure = undefined
    this.stored = merged ?? sent
    if (this.value === sent) this.value = this.stored
    else if (merged != null) this.appendFrom(merged, sent)
  }

  failed(message: string, stored = this.stored) {
    this.writing = undefined
    this.stored = stored
    this.failure = this.value === stored ? undefined : message
  }

  refresh(text: string, reconnected = false) {
    if (this.writing != null && !reconnected) return
    if (
      this.writing != null &&
      text !== this.stored &&
      (text === this.writing || (this.writing && appended(text, this.writing)))
    ) {
      this.saved(text)
      return
    }
    const base = this.stored
    const edited = this.dirty
    this.writing = undefined
    this.stored = text
    if (!edited || text === this.value) {
      this.value = text
      this.failure = undefined
    } else if (text !== base) this.appendFrom(text, base)
  }

  // On an incompatible write keep both versions available for explicit review.
  private appendFrom(current: string, original: string) {
    if (current === original || this.value === current) return
    if (appended(current, original)) {
      const suffix = original ? current.slice(original.length + 2) : current
      this.value = this.value ? this.value + '\n\n' + suffix : suffix
    } else {
      this.failure = 'The saved draft changed while disconnected. Compare both versions before saving.'
    }
  }
}

function appended(current: string, original: string) {
  return current !== original && (!original || current.startsWith(original + '\n\n'))
}
