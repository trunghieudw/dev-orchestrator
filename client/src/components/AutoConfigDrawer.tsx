import { Settings } from 'lucide-react'
import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { errorText, getDailyConfig, putDailyConfig } from '../api/client'
import type { DailyConfig } from '../types'
import { DatePicker } from './DatePicker'
import { SelectDropdown } from './SelectDropdown'

const DAY_LABELS = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7']

type Props = {
  onClose: () => void
  onSaved: () => void
  onNotify: (message: string, tone: 'ok' | 'err') => void
}

type WorkBlockDraft = {
  clientKey: string
  start: string
  end: string
}

type ConfigDraft = Omit<DailyConfig, 'workBlocks'> & {
  workBlocks: WorkBlockDraft[]
}

let blockSeq = 0
function nextBlockKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  blockSeq += 1
  return `block-${Date.now()}-${blockSeq}`
}

export function AutoConfigDrawer({ onClose, onSaved, onNotify }: Props) {
  const [config, setConfig] = useState<ConfigDraft | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [skipDate, setSkipDate] = useState('')

  useEffect(() => {
    let cancelled = false
    void getDailyConfig()
      .then((data) => {
        if (!cancelled) {
          setConfig({
            ...data,
            workBlocks: data.workBlocks.map((block) => ({
              clientKey: nextBlockKey(),
              start: block.start,
              end: block.end,
            })),
          })
        }
      })
      .catch((loadError: unknown) => onNotify(errorText(loadError), 'err'))
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [onNotify])

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape' && !saving) onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose, saving])

  function patch(partial: Partial<ConfigDraft>) {
    setConfig((current) => (current ? { ...current, ...partial } : current))
  }

  async function save() {
    if (!config) return
    if (!(config.dailyTargetHours > 0)) {
      onNotify('Mục tiêu giờ phải lớn hơn 0', 'err')
      return
    }
    if (config.workBlocks.some((block) => block.end <= block.start)) {
      onNotify('Khung giờ kết thúc phải sau giờ bắt đầu', 'err')
      return
    }
    const fixedTasks = config.fixedTasks.filter((task) => task.issueKey.trim() || task.comment.trim())
    for (const task of fixedTasks) {
      if (!/^[A-Z][A-Z0-9]+-\d+$/.test(task.issueKey.trim().toUpperCase())) {
        onNotify('Mã task cố định không hợp lệ', 'err')
        return
      }
      if (!(task.minutes > 0)) {
        onNotify('Số phút task cố định phải lớn hơn 0', 'err')
        return
      }
    }
    const fallback = config.fallbackTaskKey.trim().toUpperCase()
    if (fallback && !/^[A-Z][A-Z0-9]+-\d+$/.test(fallback)) {
      onNotify('fallbackTaskKey không hợp lệ', 'err')
      return
    }
    setSaving(true)
    try {
      await putDailyConfig({
        ...config,
        workBlocks: config.workBlocks.map(({ start, end }) => ({ start, end })),
        fallbackTaskKey: fallback,
        fixedTasks: fixedTasks.map((task) => ({ ...task, issueKey: task.issueKey.trim().toUpperCase() })),
      })
      onNotify('Đã lưu cấu hình', 'ok')
      onSaved()
    } catch (saveError) {
      onNotify(errorText(saveError), 'err')
    } finally {
      setSaving(false)
    }
  }

  return createPortal(
    <div className="drawer-backdrop" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Cấu hình Auto 9h"
        className="drawer"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex shrink-0 items-center justify-between border-b border-[var(--line)] px-4 py-3">
          <h2 className="section-title flex items-center gap-2">
            <Settings size={18} strokeWidth={1.5} className="text-[#52525B]" />
            Cấu hình Auto 9h
          </h2>
          <button type="button" onClick={onClose} className="btn btn-ghost">
            Đóng
          </button>
        </div>
        {loading || !config ? (
          <p className="meta px-4 py-4">Đang tải cấu hình...</p>
        ) : (
          <div className="scroll-stable min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-4 text-[13px]">
            <label className="label">
              Mục tiêu (giờ)
              <input
                type="number"
                min={0.25}
                max={24}
                step={0.25}
                value={config.dailyTargetHours}
                onChange={(event) => patch({ dailyTargetHours: Number(event.target.value) })}
                className="field mt-1"
              />
            </label>
            <div>
              <div className="label">Khung giờ làm việc</div>
              <div className="mt-1 space-y-1">
                {config.workBlocks.map((block, index) => (
                  <div key={block.clientKey} className="flex items-center gap-2">
                    <input
                      type="time"
                      value={block.start}
                      aria-label={`Giờ bắt đầu khung ${index + 1}`}
                      onChange={(event) =>
                        patch({
                          workBlocks: config.workBlocks.map((item, itemIndex) => (itemIndex === index ? { ...item, start: event.target.value } : item)),
                        })
                      }
                      className="field w-auto"
                    />
                    <span className="meta">→</span>
                    <input
                      type="time"
                      value={block.end}
                      aria-label={`Giờ kết thúc khung ${index + 1}`}
                      onChange={(event) =>
                        patch({
                          workBlocks: config.workBlocks.map((item, itemIndex) => (itemIndex === index ? { ...item, end: event.target.value } : item)),
                        })
                      }
                      className="field w-auto"
                    />
                    <button
                      type="button"
                      disabled={config.workBlocks.length <= 1}
                      onClick={() => patch({ workBlocks: config.workBlocks.filter((_, itemIndex) => itemIndex !== index) })}
                      className="btn btn-ghost btn-xs text-bad"
                    >
                      Xóa
                    </button>
                  </div>
                ))}
              </div>
              <button
                type="button"
                onClick={() =>
                  patch({
                    workBlocks: [...config.workBlocks, { clientKey: nextBlockKey(), start: '18:00', end: '19:00' }],
                  })
                }
                className="btn btn-ghost btn-xs mt-1"
              >
                Thêm khung
              </button>
            </div>
            <label className="check">
              <input type="checkbox" checked={config.autoEnabled} onChange={(event) => patch({ autoEnabled: event.target.checked })} />
              Bật lịch tự động
            </label>
            <div className="label">
              Chế độ
              <SelectDropdown
                value={config.autoMode}
                onChange={(val) => patch({ autoMode: val as DailyConfig['autoMode'] })}
                variant="field"
                ariaLabel="Chế độ lịch tự động"
                className="mt-1"
                options={[
                  { value: 'remind_only', label: 'Chỉ nhắc — không ghi Jira' },
                  { value: 'auto_submit', label: 'Tự ghi Jira' },
                ]}
              />
            </div>
            <p className="meta">
              Mặc định chỉ nhắc. Tự ghi bỏ qua ngày nghỉ, ngày trong danh sách bỏ qua, và ngày không có commit, timer hoặc worklog nếu bật yêu cầu hoạt động.
            </p>
            <label className="label">
              Giờ kích hoạt
              <input
                type="time"
                value={config.triggerTime}
                onChange={(event) => patch({ triggerTime: event.target.value })}
                className="field mt-1"
              />
            </label>
            <div>
              <div className="label">Ngày làm việc</div>
              <div className="mt-1 flex flex-wrap gap-2">
                {DAY_LABELS.map((label, index) => (
                  <label key={label} className="check text-xs">
                    <input
                      type="checkbox"
                      checked={config.workDays.includes(index)}
                      onChange={(event) => {
                        const workDays = event.target.checked
                          ? [...config.workDays, index].sort((left, right) => left - right)
                          : config.workDays.filter((day) => day !== index)
                        patch({ workDays })
                      }}
                    />
                    {label}
                  </label>
                ))}
              </div>
            </div>
            <label className="check">
              <input
                type="checkbox"
                checked={config.requireActivityForAutoSubmit}
                onChange={(event) => patch({ requireActivityForAutoSubmit: event.target.checked })}
              />
              Chỉ tự ghi khi có hoạt động trong ngày
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={config.respectRemainingEstimate}
                onChange={(event) => patch({ respectRemainingEstimate: event.target.checked })}
              />
              Không vượt remaining estimate
            </label>
            <div className="label">
              Cách trừ estimate
              <SelectDropdown
                value={config.defaultAdjustEstimate}
                onChange={(val) => patch({ defaultAdjustEstimate: val as DailyConfig['defaultAdjustEstimate'] })}
                variant="field"
                ariaLabel="Cách trừ estimate"
                className="mt-1"
                options={[
                  { value: 'auto', label: 'auto — tự trừ' },
                  { value: 'leave', label: 'leave — giữ nguyên' },
                  { value: 'new', label: 'new — đặt mới' },
                ]}
              />
            </div>
            <label className="label">
              Task dự phòng khi vượt estimate
              <input
                value={config.fallbackTaskKey}
                onChange={(event) => patch({ fallbackTaskKey: event.target.value.toUpperCase() })}
                placeholder="ACME-1042"
                className="field mt-1 font-mono uppercase"
              />
            </label>
            <label className="label">
              Git author
              <input
                value={config.gitAuthor}
                onChange={(event) => patch({ gitAuthor: event.target.value })}
                placeholder="Trống = git config user.email"
                className="field mt-1"
              />
            </label>
            <div>
              <div className="label">Task cố định mỗi ngày</div>
              <div className="mt-1 space-y-2">
                {config.fixedTasks.map((task, index) => (
                  <div key={`fixed-${index}`} className="grid grid-cols-[1fr_4.5rem_auto] gap-1">
                    <input
                      value={task.issueKey}
                      onChange={(event) =>
                        patch({
                          fixedTasks: config.fixedTasks.map((item, itemIndex) =>
                            itemIndex === index ? { ...item, issueKey: event.target.value.toUpperCase() } : item,
                          ),
                        })
                      }
                      placeholder="ACME-1042"
                      className="field font-mono text-xs uppercase"
                    />
                    <input
                      type="number"
                      min={1}
                      value={task.minutes}
                      onChange={(event) =>
                        patch({
                          fixedTasks: config.fixedTasks.map((item, itemIndex) =>
                            itemIndex === index ? { ...item, minutes: Number(event.target.value) } : item,
                          ),
                        })
                      }
                      className="field text-xs"
                    />
                    <button
                      type="button"
                      onClick={() => patch({ fixedTasks: config.fixedTasks.filter((_, itemIndex) => itemIndex !== index) })}
                      className="btn btn-ghost btn-xs text-bad"
                    >
                      Xóa
                    </button>
                    <input
                      value={task.comment}
                      onChange={(event) =>
                        patch({
                          fixedTasks: config.fixedTasks.map((item, itemIndex) => (itemIndex === index ? { ...item, comment: event.target.value } : item)),
                        })
                      }
                      placeholder="Mô tả"
                      className="field col-span-3 text-xs"
                    />
                  </div>
                ))}
              </div>
              <button
                type="button"
                onClick={() => patch({ fixedTasks: [...config.fixedTasks, { issueKey: '', minutes: 30, comment: '' }] })}
                className="btn btn-ghost btn-xs mt-1"
              >
                Thêm task cố định
              </button>
            </div>
            <div>
              <div className="label">Ngày bỏ qua</div>
              <div className="mt-1 flex items-center gap-2">
                <DatePicker
                  value={skipDate}
                  onChange={setSkipDate}
                  variant="field"
                  placeholder="Chọn ngày nghỉ"
                  allowClear
                />
                <button
                  type="button"
                  onClick={() => {
                    if (!skipDate || config.skipDates.includes(skipDate)) return
                    patch({ skipDates: [...config.skipDates, skipDate].sort() })
                    setSkipDate('')
                  }}
                  className="btn btn-xs"
                >
                  Thêm
                </button>
              </div>
              <div className="mt-1 flex flex-wrap gap-1">
                {config.skipDates.map((item) => (
                  <button
                    key={item}
                    type="button"
                    onClick={() => patch({ skipDates: config.skipDates.filter((value) => value !== item) })}
                    className="inline-flex h-[22px] items-center rounded-full border border-[#e4e4e7] bg-white px-2.5 text-[12px] font-medium text-[#3f3f46] tabular-nums hover:bg-[#f4f4f5]"
                  >
                    {item} ×
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}
        {config ? (
          <div className="action-bar px-4 py-2">
            <button type="button" disabled={saving || loading} onClick={() => void save()} className="btn btn-primary w-full">
              {saving ? 'Đang lưu...' : 'Lưu cấu hình'}
            </button>
          </div>
        ) : null}
      </div>
    </div>,
    document.body,
  )
}
