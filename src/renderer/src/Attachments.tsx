import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { FileText, X } from 'lucide-react'
import { type Message, SHOWN_IMAGES, type Upload } from '../../shared/types.ts'
import { api } from './api.ts'
import { onMac } from './platform.ts'

/** Models refuse larger images, or make them smaller themselves. */
const MAX_SIDE = 2000
const MAX_IMAGE = 3_500_000
const MAX_FILE = 20_000_000

/** Gets a file ready for the chat. Agents read it where it is, so only an image or a file without a path is read here. */
export async function prepare(file: File): Promise<Upload> {
  const bytes = async (blob: Blob): Promise<Uint8Array<ArrayBuffer>> => new Uint8Array(await blob.arrayBuffer())
  const path = window.bridge.pathOf(file)
  if (!isImage(file.type)) {
    if (file.size > MAX_FILE) throw new Error(`"${file.name}" is larger than 20 MB.`)
    // A folder fails here too.
    const data = await bytes(path ? file.slice(0, 1) : file).catch(() => { throw new Error(`"${file.name}" could not be read. Attach files, not folders.`) })
    return { name: file.name, mime: file.type || 'application/octet-stream', path, data: path ? undefined : data }
  }
  const image = await createImageBitmap(file).catch(() => { throw new Error(`"${file.name}" could not be read as an image.`) })
  const scale = Math.min(1, MAX_SIDE / Math.max(image.width, image.height))
  if (scale === 1 && file.size <= MAX_IMAGE) return { name: file.name, mime: file.type, path, data: await bytes(file) }
  const canvas = new OffscreenCanvas(Math.round(image.width * scale), Math.round(image.height * scale))
  const context = canvas.getContext('2d')!
  context.fillStyle = '#fff' // JPEG has no transparency.
  context.fillRect(0, 0, canvas.width, canvas.height)
  context.drawImage(image, 0, 0, canvas.width, canvas.height)
  const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.9 })
  const data = await bytes(blob)
  return path ? { name: file.name, mime: file.type, path, data, smaller: true } : { name: file.name.replace(/\.\w+$/, '') + '.jpg', mime: 'image/jpeg', path, data }
}

function Thumbnail({ name, mime, read }: { name: string; mime: string; read(): Promise<Uint8Array<ArrayBuffer>> }) {
  const [url, setUrl] = useState<string>()
  useEffect(() => {
    let made: string | undefined, gone = false
    read().then((data) => { if (!gone) setUrl(made = URL.createObjectURL(new Blob([data], { type: mime }))) }, () => {})
    return () => { gone = true; if (made) URL.revokeObjectURL(made) }
  }, [])
  return <img src={url} alt={name} />
}

const isImage = (mime: string): boolean => SHOWN_IMAGES.includes(mime)

/** A click shows the image as large as the window allows. */
export function Picture(image: { name: string; mime: string; read(): Promise<Uint8Array<ArrayBuffer>> }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [large, setLarge] = useState(false)
  useEffect(() => { if (large) dialog.current?.showModal() }, [large])
  return (
    <>
      <button type="button" className="image" title={`Enlarge ${image.name}`} onClick={() => setLarge(true)}><Thumbnail {...image} /></button>
      {/* In the body, so that the styles of a thumbnail do not reach it. Escape closes only the image, and not the panel behind it. */}
      {large && createPortal(
        <dialog ref={dialog} className="lightbox" aria-label={image.name} onClose={() => setLarge(false)} onClick={() => dialog.current?.close()}
          onKeyDown={(e) => { if (e.key === 'Escape') e.stopPropagation() }}>
          <Thumbnail {...image} />
          <p>{image.name}<button type="button" className="icon" aria-label="Close" title="Close (Esc)"><X size={17} /></button></p>
        </dialog>,
        document.body
      )}
    </>
  )
}

/** Files that wait in the composer. */
export function Uploads({ files, onRemove }: { files: Upload[]; onRemove(file: Upload): void }) {
  if (!files.length) return null
  return (
    <div className="attachments">
      {files.map((f, i) => (
        <span key={`${f.name}${f.data?.length}${i}`} className={isImage(f.mime) ? 'image' : 'file'} title={f.name}>
          {isImage(f.mime) ? <Thumbnail name={f.name} mime={f.mime} read={async () => f.data!} /> : <><FileText size={16} /><span className="ellipsis">{f.name}</span></>}
          <button type="button" className="remove" aria-label={`Remove ${f.name}`} title="Remove" onClick={() => onRemove(f)}><X size={12} /></button>
        </span>
      ))}
    </div>
  )
}

/** Files of a message. A click enlarges an image, opens a PDF, and shows any other file in its folder. */
export function Sent({ message, attempt }: { message: Message; attempt(action: () => Promise<unknown>): Promise<void> }) {
  if (!message.attachments.length) return null
  return (
    <div className="attachments">
      {message.attachments.map((a, i) => (isImage(a.mime)
        ? <Picture key={a.path} name={a.name} mime={a.mime} read={() => api.readAttachment(message.id, i)} />
        : (
          <button key={a.path} className="file" title={a.mime === 'application/pdf' ? `Open ${a.name}` : `Show ${a.name} in ${onMac ? 'Finder' : 'its folder'}`} onClick={() => attempt(() => api.openAttachment(message.id, i))}>
            <FileText size={16} /><span className="ellipsis">{a.name}</span>
          </button>
        )))}
    </div>
  )
}
