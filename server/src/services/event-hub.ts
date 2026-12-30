export const SERVER_EVENT_NAMES = [
  'jira:sync-events',
  'jira:sync-status',
  'pipeline:snapshot-updated',
  'pipeline:artifact-ready',
] as const
export type ServerEventName = (typeof SERVER_EVENT_NAMES)[number]

export type ServerEventListener = (event: ServerEventName, data: unknown) => void

/** Pub/sub trong tiến trình cho SSE; không giữ lịch sử, mỗi subscriber tự dọn khi đóng kết nối. */
export class EventHub {
  private readonly listeners = new Set<ServerEventListener>()

  subscribe(listener: ServerEventListener): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  publish(event: ServerEventName, data: unknown): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(event, data)
      } catch {
        // Một client lỗi không được làm hỏng các client khác.
      }
    }
  }

  listenerCount(): number {
    return this.listeners.size
  }
}

export const eventHub = new EventHub()

/** Định dạng một SSE frame; JSON.stringify không sinh xuống dòng thô nên an toàn trong một dòng `data:`. */
export function formatSseFrame(event: ServerEventName, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data ?? null)}\n\n`
}
