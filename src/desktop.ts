// Rust's UTF-8 strings cannot represent unpaired UTF-16 code units. A
// provider can emit one anywhere in a JSON frame, including a field name.
// JSON.stringify escapes only unpaired surrogates. Consume escaped backslashes
// in pairs so literal examples such as "\\ud800" stay exactly as written.
export function desktopJson(value: object) {
  const raw = JSON.stringify(value)
  if (!/\\u[dD][89a-fA-F]/.test(raw)) return raw
  return raw.replace(/\\\\|\\u[dD][89a-fA-F][\da-fA-F]{2}/g, (part) =>
    part.length === 2 ? part : '\ufffd',
  )
}
