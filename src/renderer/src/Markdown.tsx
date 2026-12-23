import { memo } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { sectionsToHeadings } from './sections.ts'

export const Markdown = memo(({ text }: { text: string }) => (
  <div className="markdown">
    <ReactMarkdown remarkPlugins={[remarkGfm]} components={{ a: (p) => <a href={p.href} target="_blank" rel="noreferrer">{p.children}</a> }}>
      {sectionsToHeadings(text)}
    </ReactMarkdown>
  </div>
))
