import { randomUUID } from 'node:crypto'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Attachment, Upload } from '../shared/types.ts'

/** Files that the user sent in the chat. They stay outside the project, so that no commit takes them. */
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
    return uploads.map(({ name, mime, data }) => {
      const path = join(this.folder(conversationId), `${randomUUID().slice(0, 8)}-${name.replace(/[^\p{L}\p{N}._-]+/gu, '-').slice(-80)}`)
      writeFileSync(path, data)
      return { name, mime, path }
    })
  }

  remove(conversationId: number): void {
    rmSync(this.folder(conversationId), { recursive: true, force: true })
  }
}
