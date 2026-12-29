import { randomUUID } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import type { Attachment, Upload } from '../shared/types.ts'

/** macOS removes these files soon, such as a screenshot dragged from its preview. */
const isTemporary = (path: string): boolean => [tmpdir(), '/tmp'].some((folder) => existsSync(folder) && realpathSync(path).startsWith(realpathSync(folder) + sep))

/**
 * Files that the user sent in the chat, and images that an agent read. An agent gets the user's own file, not a copy.
 * Copies are only for files that have no lasting place. They stay outside the project, so that no commit takes them.
 */
export class Attachments {
  private root: string

  constructor(root: string) {
    this.root = root
  }

  private folder(conversationId: number): string {
    return join(this.root, String(conversationId))
  }

  save(conversationId: number, uploads: Upload[]): Attachment[] {
    if (uploads.length) mkdirSync(this.folder(conversationId), { recursive: true })
    return uploads.map(({ name, mime, path, data, smaller }) => {
      const copy = join(this.folder(conversationId), `${randomUUID().slice(0, 8)}-${name.replace(/[^\p{L}\p{N}._-]+/gu, '-').slice(-80)}`)
      if (!path) {
        writeFileSync(copy, data!)
        return { name, mime, path: copy }
      }
      const lasting = !isTemporary(path)
      if (!lasting) copyFileSync(path, copy)
      const file = { name, mime, path: lasting ? path : copy }
      if (!smaller) return file
      writeFileSync(`${copy}.small.jpg`, data!)
      return { ...file, smaller: `${copy}.small.jpg` }
    })
  }

  remove(conversationId: number): void {
    rmSync(this.folder(conversationId), { recursive: true, force: true })
  }
}
