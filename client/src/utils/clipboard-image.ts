import { uploadNoteAttachment } from '../api/client'
import type { NoteAttachmentUploadResult } from '../types'

const SUPPORTED_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/webp'])
const MAX_CLIENT_IMAGE_BYTES = 5 * 1024 * 1024

export function findClipboardImageFile(data: DataTransfer | null | undefined): File | null {
  if (!data) return null
  if (data.items && data.items.length > 0) {
    for (let i = 0; i < data.items.length; i += 1) {
      const item = data.items[i]
      if (!item || item.kind !== 'file') continue
      const mime = (item.type || '').toLowerCase()
      if (!SUPPORTED_IMAGE_TYPES.has(mime)) continue
      const file = item.getAsFile()
      if (file) return file
    }
  }
  if (data.files && data.files.length > 0) {
    for (let i = 0; i < data.files.length; i += 1) {
      const file = data.files[i]
      if (!file) continue
      if (SUPPORTED_IMAGE_TYPES.has((file.type || '').toLowerCase())) {
        return file
      }
    }
  }
  return null
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result)
      else reject(new Error('Không đọc được dữ liệu ảnh từ clipboard'))
    }
    reader.onerror = () => reject(new Error('Lỗi đọc ảnh từ clipboard'))
    reader.readAsDataURL(file)
  })
}

export async function uploadClipboardImage(
  file: File,
  options: { noteId?: string | null; alt?: string } = {},
): Promise<NoteAttachmentUploadResult> {
  if (file.size > MAX_CLIENT_IMAGE_BYTES) {
    throw new Error('Ảnh vượt quá giới hạn tối đa 5MB')
  }
  const dataUrl = await readFileAsDataUrl(file)
  const mimeType = file.type.toLowerCase() === 'image/jpg' ? 'image/jpeg' : file.type.toLowerCase()
  return uploadNoteAttachment({
    noteId: options.noteId ?? null,
    mimeType,
    dataBase64: dataUrl,
    alt: options.alt || file.name.replace(/\.[^.]+$/, '') || 'screenshot',
  })
}
