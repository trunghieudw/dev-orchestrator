// State machine thuần cho nút Im lặng (DND) nhanh ở Sidebar: optimistic toggle, rollback, bỏ phản hồi cũ.
// Không phụ thuộc React/DOM để test bằng node:test.
import { buildDndTogglePatch } from './jira-sync-settings'
import type { JiraSyncConfig, JiraSyncConfigPatch } from './types'

export type QuickDndState = {
  /** Bản cấu hình đã xác nhận gần nhất (từ server hoặc CustomEvent của Settings). */
  config: JiraSyncConfig | null
  /** Giá trị đang hiển thị; khác `config.dnd` khi đang chờ request. */
  dnd: boolean | null
  /** Id request đang chờ; null khi rảnh. */
  pendingId: number | null
  /** Id cấp cho request kế tiếp (tăng dần). */
  nextId: number
  error: string | null
  /** Không đọc được cấu hình (vd. storage guard) → ẩn nút thay vì hiện control hỏng. */
  unavailable: boolean
}

export type QuickDndAction =
  | { type: 'loaded'; config: JiraSyncConfig }
  | { type: 'load_failed' }
  | { type: 'resolved'; requestId: number; config: JiraSyncConfig }
  | { type: 'rejected'; requestId: number; message: string }
  | { type: 'external'; config: JiraSyncConfig }
  | { type: 'clear_error' }

export type QuickDndRequest = { id: number; patch: JiraSyncConfigPatch }

export const QUICK_DND_ERROR_MS = 4_000

export function initialQuickDndState(): QuickDndState {
  return { config: null, dnd: null, pendingId: null, nextId: 1, error: null, unavailable: false }
}

/** Nút chỉ hiện khi đã biết cấu hình. */
export function isQuickDndVisible(state: QuickDndState): boolean {
  return state.dnd !== null && !state.unavailable
}

/**
 * Bấm nút: lật ngay trên UI và trả về request cần gửi.
 * Bỏ qua (request = null) khi chưa có cấu hình hoặc đang có request chờ (double click).
 */
export function beginQuickDndToggle(state: QuickDndState): { state: QuickDndState; request: QuickDndRequest | null } {
  if (!state.config || state.pendingId !== null) return { state, request: null }
  const patch = buildDndTogglePatch(state.config)
  const id = state.nextId
  return {
    state: { ...state, dnd: Boolean(patch.dnd), pendingId: id, nextId: id + 1, error: null },
    request: { id, patch },
  }
}

export function reduceQuickDnd(state: QuickDndState, action: QuickDndAction): QuickDndState {
  switch (action.type) {
    case 'loaded':
      // Event từ Settings đến trước GET ban đầu thì event mới hơn, giữ nguyên.
      if (state.config) return state
      return { ...state, config: action.config, dnd: action.config.dnd, unavailable: false }
    case 'load_failed':
      if (state.config) return state
      return { ...state, unavailable: true }
    case 'resolved':
      if (state.pendingId !== action.requestId) return state
      return { ...state, config: action.config, dnd: action.config.dnd, pendingId: null, error: null }
    case 'rejected':
      if (state.pendingId !== action.requestId) return state
      return { ...state, dnd: state.config ? state.config.dnd : null, pendingId: null, error: action.message }
    case 'external':
      // Đang chờ request của chính nút này: chỉ cập nhật bản đã xác nhận, giữ giá trị optimistic và request đang chờ.
      // Server xử lý request theo thứ tự đến, nên phản hồi của request đang chờ mới phản ánh trạng thái sau cùng.
      if (state.pendingId !== null) return { ...state, config: action.config, unavailable: false }
      return { ...state, config: action.config, dnd: action.config.dnd, unavailable: false }
    case 'clear_error':
      return state.error === null ? state : { ...state, error: null }
    default:
      return state
  }
}

export function quickDndLabel(dnd: boolean): string {
  return dnd ? 'Đang im lặng · bấm để bật lại thông báo' : 'Im lặng: tắt thông báo Windows'
}
