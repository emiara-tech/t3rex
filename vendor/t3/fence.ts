const CODE_FENCE_LANGUAGE_REGEX = /(?:^|\s)language-([^\s]+)/;

/** The fence's own language, which the block's label names. */
export function extractFenceLanguage(className: string | undefined): string {
  const match = className?.match(CODE_FENCE_LANGUAGE_REGEX);
  return match?.[1] ?? "text";
}

export function highlighterLanguageOf(language: string): string {
  // Shiki doesn't bundle a gitignore grammar; ini is a close match.
  return language === "gitignore" ? "ini" : language;
}

const FENCE_TITLE_ATTR_REGEX =
  /(?:^|\s)(?:title|file(?:name)?)=(?:"(?!\s*")([^"]+)"|'(?!\s*')([^']+)'|([^\s"']\S*))/i;
const FENCE_FILENAME_TOKEN_REGEX = /^(?:\/|(?:\.{1,2}\/)*)[\w@][\w@./-]*\.[A-Za-z0-9]+$/;

export function extractFenceTitle(meta: string | undefined): string | null {
  if (!meta) return null;
  const attrMatch = FENCE_TITLE_ATTR_REGEX.exec(meta);
  const attrTitle = attrMatch?.[1] ?? attrMatch?.[2] ?? attrMatch?.[3];
  if (attrTitle) return attrTitle;
  return meta.split(/\s+/).find((candidate) => FENCE_FILENAME_TOKEN_REGEX.test(candidate)) ?? null;
}
