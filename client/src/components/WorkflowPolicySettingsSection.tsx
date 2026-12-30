import { useEffect, useState } from 'react'
import { ChevronDown, ChevronRight, GitBranch, RotateCcw, Save, ShieldCheck } from 'lucide-react'
import { getWorkflowPolicy, resetWorkflowPolicy, saveWorkflowPolicy, errorText } from '../api/client'
import type { WorkflowPolicy } from '../types'
import { SelectDropdown } from './SelectDropdown'

type Props = {
  reloadKey: number
  onNotify: (message: string, tone: 'ok' | 'err') => void
  onPolicyChanged?: () => void
}

const WEEKDAY_OPTIONS = [
  { value: '1', label: 'Thứ Hai (T2)' },
  { value: '2', label: 'Thứ Ba (T3)' },
  { value: '3', label: 'Thứ Tư (T4)' },
  { value: '4', label: 'Thứ Năm (T5)' },
  { value: '5', label: 'Thứ Sáu (T6)' },
  { value: '6', label: 'Thứ Bảy (T7)' },
  { value: '0', label: 'Chủ Nhật (CN)' },
]

export function WorkflowPolicySettingsSection({ reloadKey, onNotify, onPolicyChanged }: Props) {
  const [policy, setPolicy] = useState<WorkflowPolicy | null>(null)
  const [prefixesText, setPrefixesText] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [resetting, setResetting] = useState(false)
  const [showAdvancedWhenDisabled, setShowAdvancedWhenDisabled] = useState(false)

  useEffect(() => {
    let active = true
    setLoading(true)
    void getWorkflowPolicy()
      .then((res) => {
        if (!active) return
        setPolicy(res.policy)
        setPrefixesText(res.policy.branches.allowedPrefixes.join(', '))
      })
      .catch((err) => {
        if (active) onNotify(errorText(err), 'err')
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [reloadKey, onNotify])

  async function persistPolicy(next: WorkflowPolicy, successMsg: string) {
    setSaving(true)
    try {
      const allowedPrefixes = prefixesText
        .split(',')
        .map((item) => item.trim().toLowerCase())
        .filter(Boolean)
      const payload: WorkflowPolicy = {
        ...next,
        branches: {
          ...next.branches,
          allowedPrefixes: allowedPrefixes.length > 0 ? allowedPrefixes : next.branches.allowedPrefixes,
        },
      }
      const res = await saveWorkflowPolicy(payload)
      setPolicy(res.policy)
      setPrefixesText(res.policy.branches.allowedPrefixes.join(', '))
      window.dispatchEvent(new CustomEvent('workflow-policy-updated', { detail: res.policy }))
      onNotify(successMsg, 'ok')
      onPolicyChanged?.()
    } catch (err) {
      onNotify(errorText(err), 'err')
    } finally {
      setSaving(false)
    }
  }

  async function handleReset() {
    if (resetting) return
    setResetting(true)
    try {
      const res = await resetWorkflowPolicy()
      setPolicy(res.policy)
      setPrefixesText(res.policy.branches.allowedPrefixes.join(', '))
      window.dispatchEvent(new CustomEvent('workflow-policy-updated', { detail: res.policy }))
      onNotify('Đã đặt lại Workflow Policy về mặc định chuẩn', 'ok')
      onPolicyChanged?.()
    } catch (err) {
      onNotify(errorText(err), 'err')
    } finally {
      setResetting(false)
    }
  }

  if (loading && !policy) {
    return (
      <section className="panel p-4">
        <p className="text-[12.5px] text-[#71717A] dark:text-zinc-400">Đang tải cấu hình Enterprise Workflow Policy...</p>
      </section>
    )
  }

  if (!policy) return null

  const showDetails = policy.enabled || showAdvancedWhenDisabled

  return (
    <div className="space-y-4">
      <section className="panel space-y-3 p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex items-center gap-2">
              <ShieldCheck size={17} strokeWidth={1.6} className="text-[#111111] dark:text-zinc-100" />
              <h3 className="text-[14px] font-semibold text-[#111111] dark:text-zinc-100">
                Enterprise Dev Workflow &amp; Git Guardrails
              </h3>
            </div>
            <p className="text-[12px] leading-relaxed text-[#71717A] dark:text-zinc-400">
              Khi bật, Task Pack bổ sung thanh quy trình 7 bước, khóa tạo nhánh sạch từ{' '}
              <code className="font-mono text-[11px]">{policy.branches.staging}</code> / Prod tag, chống nhiễm{' '}
              <code className="font-mono text-[11px]">{policy.branches.develop}</code>, và sinh nháp Deployment Manifest.
              Tắt để giữ giao diện tối giản hoàn toàn như v1.2.14.
            </p>
          </div>

          <label className="inline-flex shrink-0 cursor-pointer items-center gap-2 rounded-full border border-[#E4E4E7] bg-[#FAFAFA] px-3 py-1.5 text-[12px] font-medium text-[#111111] dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100">
            <input
              type="checkbox"
              checked={policy.enabled}
              disabled={saving}
              onChange={(event) => {
                const updated = { ...policy, enabled: event.target.checked }
                setPolicy(updated)
                void persistPolicy(
                  updated,
                  event.target.checked
                    ? 'Đã bật Enterprise Workflow Policy trên Task Pack'
                    : 'Đã tắt Enterprise Workflow Policy (giữ giao diện tối giản)',
                )
              }}
              className="h-3.5 w-3.5 accent-[#111111] dark:accent-zinc-100"
            />
            <span>{policy.enabled ? 'Đang bật' : 'Đang tắt'}</span>
          </label>
        </div>

        {!policy.enabled ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-dashed border-[#E4E4E7] bg-[#FAFAFA] px-3 py-2 text-[12px] text-[#52525B] dark:border-zinc-800 dark:bg-zinc-900/50 dark:text-zinc-400">
            <span>Progressive Disclosure: các quy tắc nhánh, tag và lịch cutoff đang thu gọn cho đến khi bạn bật Policy.</span>
            <button
              type="button"
              onClick={() => setShowAdvancedWhenDisabled((prev) => !prev)}
              className="btn btn-xs btn-ghost inline-flex items-center gap-1"
            >
              {showAdvancedWhenDisabled ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
              <span>{showAdvancedWhenDisabled ? 'Thu gọn cấu hình' : 'Xem cấu hình trước'}</span>
            </button>
          </div>
        ) : null}
      </section>

      {showDetails ? (
        <div className="space-y-4">
          {/* Branches & Tags */}
          <section className="panel space-y-3 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <GitBranch size={15} strokeWidth={1.6} className="text-[#52525B] dark:text-zinc-400" />
                <h4 className="text-[13px] font-semibold text-[#111111] dark:text-zinc-100">
                  Quy ước Nhánh Git &amp; Tag phát hành
                </h4>
              </div>
              <button
                type="button"
                onClick={() =>
                  setPolicy({
                    ...policy,
                    profileName: 'Diverged Develop (Cherry-Pick -dev + Draft Staging MR)',
                    workflowMode: 'diverged_dev_draft',
                    mrTitleFormat: 'dash',
                    branches: {
                      ...policy.branches,
                      defaultFeaturePrefix: 'feature',
                      defaultBugfixPrefix: 'bugfix',
                      devBranchSuffix: '-dev',
                      stagingConflictSuffix: '-staging',
                    },
                  })
                }
                className="btn btn-xs btn-soft"
              >
                Áp dụng mẫu Diverged Develop (-dev + Draft STG)
              </button>
            </div>

            <div className="grid gap-3 sm:grid-cols-3">
              <div className="space-y-1 text-[12px]">
                <span className="block font-medium text-[#3F3F46] dark:text-zinc-300">Chế độ Quy trình</span>
                <SelectDropdown
                  value={policy.workflowMode ?? 'standard'}
                  onChange={(val) =>
                    setPolicy({
                      ...policy,
                      workflowMode: val === 'diverged_dev_draft' ? 'diverged_dev_draft' : 'standard',
                    })
                  }
                  options={[
                    { value: 'standard', label: 'Standard Enterprise Workflow' },
                    { value: 'diverged_dev_draft', label: 'Diverged Develop (Cherry-Pick -dev + Draft MR)' },
                  ]}
                />
              </div>
              <div className="space-y-1 text-[12px]">
                <span className="block font-medium text-[#3F3F46] dark:text-zinc-300">Định dạng Tiêu đề MR / Commit</span>
                <SelectDropdown
                  value={policy.mrTitleFormat ?? 'bracket'}
                  onChange={(val) =>
                    setPolicy({
                      ...policy,
                      mrTitleFormat: val === 'dash' ? 'dash' : 'bracket',
                    })
                  }
                  options={[
                    { value: 'bracket', label: '[KEY] Summary' },
                    { value: 'dash', label: '[KEY] - Summary' },
                  ]}
                />
              </div>
              <label className="space-y-1 text-[12px]">
                <span className="font-medium text-[#3F3F46] dark:text-zinc-300">Tên Profile</span>
                <input
                  value={policy.profileName}
                  onChange={(e) => setPolicy({ ...policy, profileName: e.target.value })}
                  className="field"
                />
              </label>
              <label className="space-y-1 text-[12px]">
                <span className="font-medium text-[#3F3F46] dark:text-zinc-300">Nhánh Develop</span>
                <input
                  value={policy.branches.develop}
                  onChange={(e) =>
                    setPolicy({ ...policy, branches: { ...policy.branches, develop: e.target.value } })
                  }
                  className="field font-mono"
                />
              </label>
              <label className="space-y-1 text-[12px]">
                <span className="font-medium text-[#3F3F46] dark:text-zinc-300">Nhánh Staging (Gốc tạo task)</span>
                <input
                  value={policy.branches.staging}
                  onChange={(e) =>
                    setPolicy({ ...policy, branches: { ...policy.branches, staging: e.target.value } })
                  }
                  className="field font-mono"
                />
              </label>
              <label className="space-y-1 text-[12px]">
                <span className="font-medium text-[#3F3F46] dark:text-zinc-300">Nhánh Production</span>
                <input
                  value={policy.branches.production}
                  onChange={(e) =>
                    setPolicy({ ...policy, branches: { ...policy.branches, production: e.target.value } })
                  }
                  className="field font-mono"
                />
              </label>
              <label className="space-y-1 text-[12px]">
                <span className="font-medium text-[#3F3F46] dark:text-zinc-300">Prefix Feature mặc định</span>
                <input
                  value={policy.branches.defaultFeaturePrefix}
                  onChange={(e) =>
                    setPolicy({
                      ...policy,
                      branches: { ...policy.branches, defaultFeaturePrefix: e.target.value },
                    })
                  }
                  className="field font-mono"
                />
              </label>
              <label className="space-y-1 text-[12px]">
                <span className="font-medium text-[#3F3F46] dark:text-zinc-300">Prefix Bugfix mặc định</span>
                <input
                  value={policy.branches.defaultBugfixPrefix}
                  onChange={(e) =>
                    setPolicy({
                      ...policy,
                      branches: { ...policy.branches, defaultBugfixPrefix: e.target.value },
                    })
                  }
                  className="field font-mono"
                />
              </label>
              <label className="space-y-1 text-[12px]">
                <span className="font-medium text-[#3F3F46] dark:text-zinc-300">Hậu tố nhánh Conflict</span>
                <input
                  value={policy.branches.conflictSuffix}
                  onChange={(e) =>
                    setPolicy({ ...policy, branches: { ...policy.branches, conflictSuffix: e.target.value } })
                  }
                  className="field font-mono"
                />
              </label>
              <label className="space-y-1 text-[12px]">
                <span className="font-medium text-[#3F3F46] dark:text-zinc-300">Hậu tố dựng nhánh sạch</span>
                <input
                  value={policy.branches.cleanRebuildSuffix}
                  onChange={(e) =>
                    setPolicy({
                      ...policy,
                      branches: { ...policy.branches, cleanRebuildSuffix: e.target.value },
                    })
                  }
                  className="field font-mono"
                />
              </label>
              <label className="space-y-1 text-[12px]">
                <span className="font-medium text-[#3F3F46] dark:text-zinc-300">Hậu tố nhánh Cherry-pick DEV</span>
                <input
                  value={policy.branches.devBranchSuffix ?? '-dev'}
                  onChange={(e) =>
                    setPolicy({
                      ...policy,
                      branches: { ...policy.branches, devBranchSuffix: e.target.value },
                    })
                  }
                  className="field font-mono"
                />
              </label>
              <label className="space-y-1 text-[12px]">
                <span className="font-medium text-[#3F3F46] dark:text-zinc-300">Hậu tố nhánh Conflict Staging</span>
                <input
                  value={policy.branches.stagingConflictSuffix ?? '-staging'}
                  onChange={(e) =>
                    setPolicy({
                      ...policy,
                      branches: { ...policy.branches, stagingConflictSuffix: e.target.value },
                    })
                  }
                  className="field font-mono"
                />
              </label>
              <label className="space-y-1 text-[12px]">
                <span className="font-medium text-[#3F3F46] dark:text-zinc-300">Prefixes cho phép</span>
                <input
                  value={prefixesText}
                  onChange={(e) => setPrefixesText(e.target.value)}
                  placeholder="feat, fix, feature, bugfix, hotfix"
                  className="field font-mono"
                />
              </label>
              <label className="space-y-1 text-[12px] sm:col-span-2">
                <span className="font-medium text-[#3F3F46] dark:text-zinc-300">Regex QC Tag</span>
                <input
                  value={policy.tags.qcPattern}
                  onChange={(e) => setPolicy({ ...policy, tags: { ...policy.tags, qcPattern: e.target.value } })}
                  className="field font-mono"
                />
              </label>
              <label className="space-y-1 text-[12px]">
                <span className="font-medium text-[#3F3F46] dark:text-zinc-300">Regex Prod Tag</span>
                <input
                  value={policy.tags.prodPattern}
                  onChange={(e) =>
                    setPolicy({ ...policy, tags: { ...policy.tags, prodPattern: e.target.value } })
                  }
                  className="field font-mono"
                />
              </label>
            </div>
          </section>

          {/* Jira statuses & Schedule */}
          <section className="panel space-y-3 p-4">
            <h4 className="text-[13px] font-semibold text-[#111111] dark:text-zinc-100">
              Trạng thái Jira &amp; Lịch Cutoff Staging / Release
            </h4>
            <div className="grid gap-3 sm:grid-cols-4">
              <label className="space-y-1 text-[12px]">
                <span className="font-medium text-[#3F3F46] dark:text-zinc-300">Story: In Review</span>
                <input
                  value={policy.jiraStatuses.story.inReview}
                  onChange={(e) =>
                    setPolicy({
                      ...policy,
                      jiraStatuses: {
                        ...policy.jiraStatuses,
                        story: { ...policy.jiraStatuses.story, inReview: e.target.value },
                      },
                    })
                  }
                  className="field"
                />
              </label>
              <label className="space-y-1 text-[12px]">
                <span className="font-medium text-[#3F3F46] dark:text-zinc-300">Story: Ready for Staging</span>
                <input
                  value={policy.jiraStatuses.story.readyForStaging ?? 'Ready for Staging'}
                  onChange={(e) =>
                    setPolicy({
                      ...policy,
                      jiraStatuses: {
                        ...policy.jiraStatuses,
                        story: { ...policy.jiraStatuses.story, readyForStaging: e.target.value },
                      },
                    })
                  }
                  className="field"
                />
              </label>
              <label className="space-y-1 text-[12px]">
                <span className="font-medium text-[#3F3F46] dark:text-zinc-300">Story: On Staging</span>
                <input
                  value={policy.jiraStatuses.story.onStaging}
                  onChange={(e) =>
                    setPolicy({
                      ...policy,
                      jiraStatuses: {
                        ...policy.jiraStatuses,
                        story: { ...policy.jiraStatuses.story, onStaging: e.target.value },
                      },
                    })
                  }
                  className="field"
                />
              </label>
              <label className="space-y-1 text-[12px]">
                <span className="font-medium text-[#3F3F46] dark:text-zinc-300">Story: Ready for Prod</span>
                <input
                  value={policy.jiraStatuses.story.readyForProd}
                  onChange={(e) =>
                    setPolicy({
                      ...policy,
                      jiraStatuses: {
                        ...policy.jiraStatuses,
                        story: { ...policy.jiraStatuses.story, readyForProd: e.target.value },
                      },
                    })
                  }
                  className="field"
                />
              </label>
              <label className="space-y-1 text-[12px]">
                <span className="font-medium text-[#3F3F46] dark:text-zinc-300">Hotfix Issue Type</span>
                <input
                  value={policy.jiraStatuses.hotfixIssueType}
                  onChange={(e) =>
                    setPolicy({
                      ...policy,
                      jiraStatuses: { ...policy.jiraStatuses, hotfixIssueType: e.target.value },
                    })
                  }
                  className="field"
                />
              </label>

              <div className="space-y-1 text-[12px]">
                <span className="block font-medium text-[#3F3F46] dark:text-zinc-300">Ngày Cutoff Staging</span>
                <SelectDropdown
                  value={String(policy.schedule.stagingCutoffDay)}
                  onChange={(val) =>
                    setPolicy({
                      ...policy,
                      schedule: { ...policy.schedule, stagingCutoffDay: Number.parseInt(val, 10) },
                    })
                  }
                  options={WEEKDAY_OPTIONS}
                />
              </div>
              <label className="space-y-1 text-[12px]">
                <span className="font-medium text-[#3F3F46] dark:text-zinc-300">Giờ Cutoff (HH:MM)</span>
                <input
                  value={`${String(policy.schedule.stagingCutoffHour).padStart(2, '0')}:${String(policy.schedule.stagingCutoffMinute).padStart(2, '0')}`}
                  onChange={(e) => {
                    const match = /^(\d{1,2}):(\d{1,2})$/.exec(e.target.value.trim())
                    if (!match) return
                    const hh = Math.min(23, Math.max(0, Number.parseInt(match[1], 10)))
                    const mm = Math.min(59, Math.max(0, Number.parseInt(match[2], 10)))
                    setPolicy({
                      ...policy,
                      schedule: { ...policy.schedule, stagingCutoffHour: hh, stagingCutoffMinute: mm },
                    })
                  }}
                  className="field font-mono"
                />
              </label>
              <label className="space-y-1 text-[12px]">
                <span className="font-medium text-[#3F3F46] dark:text-zinc-300">Timezone</span>
                <input
                  value={policy.schedule.timezone}
                  onChange={(e) =>
                    setPolicy({ ...policy, schedule: { ...policy.schedule, timezone: e.target.value } })
                  }
                  className="field font-mono"
                />
              </label>
              <label className="space-y-1 text-[12px]">
                <span className="font-medium text-[#3F3F46] dark:text-zinc-300">Cảnh báo Commit cũ (ngày)</span>
                <input
                  type="number"
                  min={1}
                  max={90}
                  value={policy.approvals.maxCommitAgeWarningDays}
                  onChange={(e) =>
                    setPolicy({
                      ...policy,
                      approvals: {
                        ...policy.approvals,
                        maxCommitAgeWarningDays: Math.max(1, Number.parseInt(e.target.value || '14', 10)),
                      },
                    })
                  }
                  className="field font-mono"
                />
              </label>
            </div>

            <div className="flex flex-wrap gap-4 pt-1 text-[12px] text-[#3F3F46] dark:text-zinc-300">
              <label className="inline-flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={policy.approvals.requireRollbackForMigration}
                  onChange={(e) =>
                    setPolicy({
                      ...policy,
                      approvals: { ...policy.approvals, requireRollbackForMigration: e.target.checked },
                    })
                  }
                  className="h-3.5 w-3.5 accent-[#111111] dark:accent-zinc-100"
                />
                <span>Bắt buộc Rollback Plan khi có Migration</span>
              </label>
              <label className="inline-flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={policy.schedule.blockOnStagingCutoff}
                  onChange={(e) =>
                    setPolicy({
                      ...policy,
                      schedule: { ...policy.schedule, blockOnStagingCutoff: e.target.checked },
                    })
                  }
                  className="h-3.5 w-3.5 accent-[#111111] dark:accent-zinc-100"
                />
                <span>Chặn cứng bước Staging khi quá Cutoff</span>
              </label>
            </div>

            <div className="space-y-3 border-t border-[#EBEBEB] pt-3 dark:border-zinc-800">
              <div className="rounded-[10px] border border-[#E4E4E7] bg-[#FAFAFA] p-3 dark:border-zinc-800 dark:bg-zinc-900/60">
                <label className="inline-flex cursor-pointer items-center gap-2 text-[12px] font-medium text-[#111111] dark:text-zinc-100">
                  <input
                    type="checkbox"
                    checked={Boolean(policy.stgFreeze?.manualOverride)}
                    onChange={(e) =>
                      setPolicy({
                        ...policy,
                        stgFreeze: {
                          manualOverride: e.target.checked,
                          reason: policy.stgFreeze?.reason ?? '',
                        },
                      })
                    }
                    className="h-3.5 w-3.5 accent-[#111111] dark:accent-zinc-100"
                  />
                  <span>Bật STG Freeze thủ công (Tạm khóa đẩy MR lên Staging)</span>
                </label>
                {policy.stgFreeze?.manualOverride ? (
                  <label className="mt-2 block space-y-1 text-[12px]">
                    <span className="text-[#52525B] dark:text-zinc-400">Lý do STG Freeze (hiển thị trong Pre-Staging Gatekeeper)</span>
                    <input
                      value={policy.stgFreeze?.reason ?? ''}
                      onChange={(e) =>
                        setPolicy({
                          ...policy,
                          stgFreeze: {
                            manualOverride: true,
                            reason: e.target.value,
                          },
                        })
                      }
                      placeholder="VD: Đang chốt sprint Staging hoặc bảo trì môi trường QA"
                      className="field"
                    />
                  </label>
                ) : null}
              </div>

              <label className="block space-y-1 text-[12px]">
                <span className="font-medium text-[#3F3F46] dark:text-zinc-300">
                  GitLab Base URL (Dùng cho GitLab PAT Connector &amp; tạo MR Mục 5.6)
                </span>
                <input
                  value={policy.gitlab.baseUrl}
                  onChange={(e) =>
                    setPolicy({ ...policy, gitlab: { ...policy.gitlab, baseUrl: e.target.value } })
                  }
                  placeholder="https://gitlab.example.com"
                  className="field font-mono"
                />
              </label>
            </div>
          </section>

          {/* Automation Level & Live Task Radar (v1.3.2) */}
          <section className="panel space-y-3 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-[13px] font-semibold text-[#111111] dark:text-zinc-100">
                Tự động hóa &amp; Live Task Radar
              </h4>
              <span className="text-[11px] text-[#71717A] dark:text-zinc-500">
                Worktree Auto-Safe (v1.4.0 — sắp ra mắt)
              </span>
            </div>
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="space-y-1 text-[12px]">
                <span className="block font-medium text-[#3F3F46] dark:text-zinc-300">Mức độ tự động hóa</span>
                <SelectDropdown
                  value={policy.automationLevel ?? 'copilot'}
                  onChange={(val) =>
                    setPolicy({
                      ...policy,
                      automationLevel: val === 'smart_auto' ? 'smart_auto' : 'copilot',
                    })
                  }
                  options={[
                    { value: 'copilot', label: 'Copilot (Chỉ đọc khi quét)' },
                    { value: 'smart_auto', label: 'Smart Auto (Tự kiểm ngầm, không tự ghi)' },
                  ]}
                />
              </div>
              <label className="space-y-1 text-[12px]">
                <span className="font-medium text-[#3F3F46] dark:text-zinc-300">Cảnh báo Draft MR cũ (ngày)</span>
                <input
                  type="number"
                  min={1}
                  max={60}
                  value={policy.radar?.staleDraftWarningDays ?? 5}
                  onChange={(e) =>
                    setPolicy({
                      ...policy,
                      radar: {
                        artifactPollEnabled: policy.radar?.artifactPollEnabled ?? true,
                        artifactPollIntervalMs: policy.radar?.artifactPollIntervalMs ?? 2500,
                        staleDraftWarningDays: Math.min(60, Math.max(1, Number.parseInt(e.target.value, 10) || 5)),
                        autoFetchOnStatusChange: policy.radar?.autoFetchOnStatusChange ?? false,
                        autoRecheckOnCommit: policy.radar?.autoRecheckOnCommit ?? true,
                      },
                    })
                  }
                  className="field font-mono"
                />
              </label>
              <div className="space-y-2 pt-4 text-[12px]">
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={policy.radar?.artifactPollEnabled ?? true}
                    onChange={(e) =>
                      setPolicy({
                        ...policy,
                        radar: {
                          artifactPollEnabled: e.target.checked,
                          artifactPollIntervalMs: policy.radar?.artifactPollIntervalMs ?? 2500,
                          staleDraftWarningDays: policy.radar?.staleDraftWarningDays ?? 5,
                          autoFetchOnStatusChange: policy.radar?.autoFetchOnStatusChange ?? false,
                          autoRecheckOnCommit: policy.radar?.autoRecheckOnCommit ?? true,
                        },
                      })
                    }
                  />
                  <span>Tự quét bằng chứng AI (.ai/tasks/)</span>
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={policy.radar?.autoFetchOnStatusChange ?? false}
                    onChange={(e) =>
                      setPolicy({
                        ...policy,
                        radar: {
                          artifactPollEnabled: policy.radar?.artifactPollEnabled ?? true,
                          artifactPollIntervalMs: policy.radar?.artifactPollIntervalMs ?? 2500,
                          staleDraftWarningDays: policy.radar?.staleDraftWarningDays ?? 5,
                          autoFetchOnStatusChange: e.target.checked,
                          autoRecheckOnCommit: policy.radar?.autoRecheckOnCommit ?? true,
                        },
                      })
                    }
                  />
                  <span>Tự git fetch khi đổi trạng thái (Smart Auto)</span>
                </label>
              </div>
            </div>
          </section>

          <div className="flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              disabled={saving || resetting}
              onClick={() => void handleReset()}
              className="btn btn-sm btn-ghost inline-flex items-center gap-1.5"
            >
              <RotateCcw size={13.5} strokeWidth={1.5} />
              <span>{resetting ? 'Đang đặt lại...' : 'Khôi phục mặc định'}</span>
            </button>
            <button
              type="button"
              disabled={saving || resetting}
              onClick={() => void persistPolicy(policy, 'Đã lưu cấu hình Workflow Policy')}
              className="btn btn-sm btn-primary inline-flex items-center gap-1.5"
            >
              <Save size={13.5} strokeWidth={1.6} />
              <span>{saving ? 'Đang lưu...' : 'Lưu Workflow Policy'}</span>
            </button>
          </div>
        </div>
      ) : null}
    </div>
  )
}
