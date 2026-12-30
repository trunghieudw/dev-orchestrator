import { useState } from 'react'
import { AlertTriangle, Check, CheckCircle2, ChevronDown, ChevronRight, GitBranch, RefreshCw, ShieldAlert } from 'lucide-react'
import type { PreflightChipAction, TaskWorkflowState } from '../types'

export type ActionReviewDrawerTab = 'execute' | 'manifest' | 'git'

type Props = {
  state: TaskWorkflowState | null
  loading?: boolean
  busyPrimary?: boolean
  onRunPrimaryAction: () => void
  onOpenDrawer: (tab: ActionReviewDrawerTab, focusAction?: PreflightChipAction) => void
  onRefresh: () => void
}

export function TaskWorkflowBar({
  state,
  loading = false,
  busyPrimary = false,
  onRunPrimaryAction,
  onOpenDrawer,
  onRefresh,
}: Props) {
  const [showGreenChips, setShowGreenChips] = useState(false)

  if (!state || !state.enabled) return null

  const passChips = state.chips.filter((c) => c.severity === 'pass')
  const alertChips = state.chips.filter((c) => c.severity !== 'pass')
  const next = state.nextBestAction

  const primaryBtnClass =
    next?.tone === 'danger'
      ? 'btn btn-sm bg-rose-700 text-white hover:bg-rose-800 border-rose-700'
      : next?.tone === 'warning'
        ? 'btn btn-sm bg-amber-600 text-white hover:bg-amber-700 border-amber-600'
        : next?.tone === 'success'
          ? 'btn btn-sm bg-emerald-700 text-white hover:bg-emerald-800 border-emerald-700'
          : 'btn btn-sm btn-primary'

  function handleChipClick(action?: PreflightChipAction) {
    if (!action) return
    if (
      action === 'start_task' ||
      action === 'complete_subtask' ||
      action === 'complete_subtask_and_handoff_us' ||
      action === 'handoff_qc' ||
      action === 'create_dev_mr' ||
      action === 'create_stg_mr' ||
      action === 'promote_staging' ||
      action === 'open_gitlab_mr' ||
      action === 'configure_gitlab'
    ) {
      onOpenDrawer('execute', action)
      return
    }
    if (action === 'review_manifest') {
      onOpenDrawer('manifest', action)
      return
    }
    onOpenDrawer('git', action)
  }

  return (
    <section
      aria-label="Enterprise Workflow Bar"
      className="panel space-y-2.5 border-[#E4E4E7] bg-[#FAFAFA] px-3.5 py-2.5 dark:border-zinc-800 dark:bg-zinc-900/75"
    >
      {/* Hàng 1: 7-Step Compact Read-Only Strip + Drawer links */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1 text-[11.5px]">
          <span className="mr-1 inline-flex items-center gap-1 font-medium text-[#52525B] dark:text-zinc-400">
            <GitBranch size={13} strokeWidth={1.6} />
            <span>
              {state.entityKind === 'subtask' ? 'Sub-task' : 'US'}
              {state.currentStatus ? ` · ${state.currentStatus}` : ''}:
            </span>
          </span>
          {state.steps.map((step, idx) => {
            const isDone = step.status === 'done'
            const isCurrent = step.status === 'current'
            const isBlocked = step.status === 'blocked'
            return (
              <span key={step.id} className="inline-flex items-center gap-1">
                {idx > 0 ? <span className="text-[#D4D4D8] dark:text-zinc-600">/</span> : null}
                <span
                  title={step.detail ? `${step.label}: ${step.detail}` : step.label}
                  className={
                    isBlocked
                      ? 'inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-semibold text-rose-700 bg-rose-50 dark:bg-rose-950/50 dark:text-rose-300'
                      : isDone
                        ? 'inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-medium text-emerald-700 bg-emerald-50 dark:bg-emerald-950/40 dark:text-emerald-300'
                        : isCurrent
                          ? 'inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-semibold text-[#111111] bg-[#EAEAEA] dark:bg-zinc-800 dark:text-zinc-100'
                          : 'inline-flex items-center gap-1 rounded px-1 py-0.5 text-[#71717A] dark:text-zinc-500'
                  }
                >
                  {isDone ? <Check size={11} strokeWidth={2} /> : null}
                  {isBlocked ? <AlertTriangle size={11} strokeWidth={2} /> : null}
                  <span>{step.label}</span>
                </span>
              </span>
            )
          })}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            disabled={loading}
            onClick={onRefresh}
            title="Làm mới trạng thái Workflow, Sub-task Gate & Git Guardrails"
            className="btn btn-xs btn-ghost inline-flex items-center gap-1"
          >
            <RefreshCw size={12} strokeWidth={1.6} className={loading ? 'animate-spin' : ''} />
            <span>Quét lại</span>
          </button>
          <button
            type="button"
            onClick={() => onOpenDrawer('execute')}
            className="btn btn-xs btn-soft"
          >
            Dry-Run &amp; Bàn giao
          </button>
          <button
            type="button"
            onClick={() => onOpenDrawer('manifest')}
            className="btn btn-xs btn-ghost"
          >
            Manifest &amp; Git
          </button>
        </div>
      </div>

      {/* Hàng 2: Silent Guardrails + Single Next Best Action */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#EBEBEB] pt-2 dark:border-zinc-800">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
          {passChips.length > 0 ? (
            <button
              type="button"
              onClick={() => setShowGreenChips((v) => !v)}
              className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-[11px] font-medium text-emerald-700 hover:bg-emerald-100 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-300"
            >
              <CheckCircle2 size={11.5} strokeWidth={1.8} />
              <span>{passChips.length} chốt đạt</span>
              {showGreenChips ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
            </button>
          ) : null}

          {alertChips.map((chip) => (
            <button
              key={chip.id}
              type="button"
              title={chip.message}
              onClick={() => handleChipClick(chip.action)}
              className={
                chip.severity === 'fail'
                  ? 'inline-flex items-center gap-1 rounded-full border border-rose-200 bg-rose-50 px-2.5 py-0.5 text-[11px] font-medium text-rose-700 hover:bg-rose-100 dark:border-rose-900/60 dark:bg-rose-950/50 dark:text-rose-300'
                  : 'inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 text-[11px] font-medium text-amber-800 hover:bg-amber-100 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-300'
              }
            >
              <ShieldAlert size={11.5} strokeWidth={1.7} />
              <span>{chip.label}</span>
              {chip.actionLabel ? <span className="underline">· {chip.actionLabel}</span> : null}
            </button>
          ))}

          {showGreenChips
            ? passChips.map((chip) => (
                <button
                  key={chip.id}
                  type="button"
                  title={chip.message}
                  onClick={() => handleChipClick(chip.action)}
                  className="inline-flex items-center gap-1 rounded-full border border-[#E4E4E7] bg-white px-2 py-0.5 text-[11px] text-[#52525B] hover:bg-[#F4F4F5] dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
                >
                  <Check size={10.5} strokeWidth={2} className="text-emerald-600" />
                  <span>{chip.label}</span>
                </button>
              ))
            : null}
        </div>

        {next ? (
          <button
            type="button"
            disabled={busyPrimary || next.disabled}
            onClick={onRunPrimaryAction}
            title={next.description}
            className={`${primaryBtnClass} shrink-0`}
          >
            <span>{busyPrimary ? 'Đang xử lý...' : next.label}</span>
          </button>
        ) : null}
      </div>
    </section>
  )
}
