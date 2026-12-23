/** Agents get briefs in sections such as <goal>. For the user, a pair of tags on their own lines becomes a heading. */
export function sectionsToHeadings(text: string): string {
  const lines = text.split('\n')
  let fence = ''
  let open: { name: string; at: number } | null = null
  for (const [i, line] of lines.entries()) {
    const mark = /^ {0,3}(`{3,}|~{3,})(.*)/.exec(line)
    if (mark && !fence) fence = mark[1]
    else if (mark && mark[1].startsWith(fence) && !mark[2].trim()) fence = ''
    if (mark || fence) continue
    const [, slash, name] = /^ {0,3}<(\/?)([a-z][\w-]*)>\s*$/i.exec(line) ?? []
    if (!name) continue
    if (!slash) open ??= { name, at: i }
    else if (open?.name === name) {
      const title = name.replace(/[_-]+/g, ' ')
      // The empty lines end a paragraph or a list next to the tag.
      lines[open.at] = `\n## ${title[0].toUpperCase()}${title.slice(1)}\n`
      lines[i] = '\n'
      open = null
    }
  }
  return lines.join('\n')
}
