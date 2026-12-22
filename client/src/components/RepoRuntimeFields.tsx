import { ChevronDown, Loader2, Sparkles } from 'lucide-react'
import { useState } from 'react'
import { detectSetupRepoRuntime, errorText } from '../api/client'
import type {
  DotnetStartupCandidate,
  MobilePlatform,
  MobileUiTestTool,
  RepoMobileRuntimeConfig,
  RepoRuntimeConfig,
  RepoRuntimeRole,
} from '../types'
import { repoRuntimeCompleteness } from '../utils/repo-form'
import { SelectDropdown } from './SelectDropdown'
import { StatusBadge } from './StatusBadge'

type Props = {
  repoPath: string
  value?: RepoRuntimeConfig
  onChange: (next: RepoRuntimeConfig | undefined) => void
  onNotify?: (message: string, tone: 'ok' | 'err') => void
  collapsible?: boolean
  defaultOpen?: boolean
  idPrefix: string
}

const ROLE_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: '', label: 'Tự suy luận' },
  { value: 'backend', label: 'Backend (BE / API)' },
  { value: 'frontend', label: 'Frontend (FE / Web)' },
  { value: 'fullstack', label: 'Fullstack' },
  { value: 'mobile', label: 'Mobile (Flutter / RN / MAUI)' },
  { value: 'other', label: 'Khác' },
]

const MOBILE_PLATFORM_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: 'android', label: 'Android Emulator' },
  { value: 'ios', label: 'iOS Simulator' },
  { value: 'both', label: 'Android & iOS' },
]

const MOBILE_UI_TOOL_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: 'maestro', label: 'Maestro (YAML)' },
  { value: 'integration_test', label: 'flutter integration_test' },
  { value: 'uiautomator', label: 'adb + uiautomator' },
  { value: 'none', label: 'Không dùng driver' },
]

export function RepoRuntimeFields({
  repoPath,
  value,
  onChange,
  onNotify,
  collapsible = true,
  defaultOpen = false,
  idPrefix,
}: Props) {
  const [open, setOpen] = useState(!collapsible || defaultOpen)
  const [detecting, setDetecting] = useState(false)
  const [detectNote, setDetectNote] = useState<string | null>(null)
  const [detectError, setDetectError] = useState<string | null>(null)
  const [candidates, setCandidates] = useState<DotnetStartupCandidate[]>([])

  const completeness = repoRuntimeCompleteness(value)
  const healthInvalid = Boolean(
    value?.healthUrl?.trim() && !/^https?:\/\/\S+$/i.test(value.healthUrl.trim()),
  )

  function patch(partial: Partial<RepoRuntimeConfig>) {
    const merged: RepoRuntimeConfig = {
      ...(value ?? {}),
      ...partial,
    }
    const cleaned: RepoRuntimeConfig = {}
    if (merged.role) cleaned.role = merged.role
    if (merged.stack) cleaned.stack = merged.stack
    if (merged.packageManager) cleaned.packageManager = merged.packageManager
    if (merged.startupProjectPath !== undefined) cleaned.startupProjectPath = merged.startupProjectPath
    if (merged.launchProfile !== undefined) cleaned.launchProfile = merged.launchProfile
    if (merged.proxyConfigPath !== undefined) cleaned.proxyConfigPath = merged.proxyConfigPath
    if (typeof merged.hasUnitTests === 'boolean') cleaned.hasUnitTests = merged.hasUnitTests
    if (merged.buildCmd !== undefined) cleaned.buildCmd = merged.buildCmd
    if (merged.testCmd !== undefined) cleaned.testCmd = merged.testCmd
    if (merged.startCmd !== undefined) cleaned.startCmd = merged.startCmd
    if (merged.healthUrl !== undefined) cleaned.healthUrl = merged.healthUrl
    if (typeof merged.readyTimeoutSec === 'number' && Number.isFinite(merged.readyTimeoutSec)) {
      cleaned.readyTimeoutSec = merged.readyTimeoutSec
    }
    if (merged.notes !== undefined) cleaned.notes = merged.notes
    if (merged.mobile && Object.keys(merged.mobile).length > 0) cleaned.mobile = merged.mobile
    onChange(Object.keys(cleaned).length > 0 ? cleaned : undefined)
  }

  function patchMobile(partial: Partial<RepoMobileRuntimeConfig>) {
    const nextMobile: RepoMobileRuntimeConfig = {
      ...(value?.mobile ?? {}),
      ...partial,
    }
    patch({ mobile: nextMobile })
  }

  async function handleDetect() {
    if (detecting) return
    setDetecting(true)
    setDetectNote(null)
    setDetectError(null)
    try {
      const result = await detectSetupRepoRuntime(repoPath)
      if (!result.exists || !result.detected) {
        setCandidates([])
        const msg = result.message || 'Không tự nhận diện được lệnh runtime từ repo này.'
        setDetectError(msg)
        onNotify?.(msg, 'err')
        return
      }
      setCandidates(Array.isArray(result.candidates) ? result.candidates : [])
      const next: RepoRuntimeConfig = {
        role: result.detected.role ?? value?.role,
        stack: result.detected.stack ?? value?.stack,
        packageManager: result.detected.packageManager ?? value?.packageManager,
        startupProjectPath: result.detected.startupProjectPath ?? value?.startupProjectPath,
        launchProfile: result.detected.launchProfile ?? value?.launchProfile,
        proxyConfigPath: result.detected.proxyConfigPath ?? value?.proxyConfigPath,
        hasUnitTests: result.detected.hasUnitTests ?? value?.hasUnitTests,
        buildCmd: result.detected.buildCmd ?? value?.buildCmd ?? '',
        testCmd: result.detected.hasUnitTests === false ? '' : (result.detected.testCmd ?? value?.testCmd ?? ''),
        startCmd: result.detected.startCmd ?? value?.startCmd ?? '',
        healthUrl: result.detected.healthUrl ?? value?.healthUrl ?? '',
        readyTimeoutSec: result.detected.readyTimeoutSec ?? value?.readyTimeoutSec ?? 30,
        notes: result.detected.notes ?? value?.notes,
        mobile: result.detected.mobile
          ? {
              ...(value?.mobile ?? {}),
              ...result.detected.mobile,
            }
          : value?.mobile,
      }
      onChange(next)
      const note = result.message || `Đã nhận diện từ ${result.source ?? 'manifest'}.`
      setDetectNote(note)
      onNotify?.(note, 'ok')
    } catch (err) {
      const msg = errorText(err)
      setDetectError(msg)
      onNotify?.(msg, 'err')
    } finally {
      setDetecting(false)
    }
  }

  const badge =
    completeness === 'complete' ? (
      <StatusBadge tone="success">Đủ Build/Test/Start</StatusBadge>
    ) : completeness === 'partial' ? (
      <StatusBadge tone="warning">Cấu hình một phần</StatusBadge>
    ) : (
      <StatusBadge tone="neutral">AI tự dò</StatusBadge>
    )

  const body = (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <p className="text-[11.5px] text-[#71717A] dark:text-zinc-400">
            Dùng để <span className="font-mono">kickoff-prompt.md</span> tự chỉ dẫn AI build, bật BE→FE và kiểm tra healthcheck.
          </p>
          {value?.stack ? (
            <span className="rounded-full border border-[#E4E4E7] bg-white px-2 py-0.5 font-mono text-[10.5px] text-[#52525B] dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-300">
              {value.stack}
            </span>
          ) : null}
          {value?.hasUnitTests === false ? (
            <StatusBadge tone="warning">Chưa có unit test</StatusBadge>
          ) : null}
        </div>
        <button
          type="button"
          disabled={detecting || !repoPath.trim()}
          onClick={() => void handleDetect()}
          className="btn btn-xs btn-soft shrink-0"
          title="Đọc chỉ-đọc pubspec.yaml / angular.json / package.json / *.csproj / *.sln / pom.xml / build.gradle"
        >
          {detecting ? <Loader2 size={12} className="animate-spin" /> : <Sparkles size={12} strokeWidth={1.5} />}
          <span>Tự nhận diện</span>
        </button>
      </div>

      {detectNote ? (
        <p className="rounded-[10px] border border-[#BBF7D0] bg-[#F0FDF4] px-2.5 py-1.5 text-[11.5px] text-[#166534] dark:border-emerald-500/30 dark:bg-emerald-950/30 dark:text-emerald-300">
          {detectNote}
        </p>
      ) : null}
      {detectError ? (
        <p className="rounded-[10px] border border-[#FECACA] bg-[#FEF2F2] px-2.5 py-1.5 text-[11.5px] text-[#B91C1C] dark:border-red-500/30 dark:bg-red-950/30 dark:text-red-300">
          {detectError}
        </p>
      ) : null}

      {candidates.length > 1 ? (
        <label className="block text-[11.5px] text-[#52525B] dark:text-zinc-400">
          <span className="mb-1 block">Startup Project (.NET)</span>
          <SelectDropdown
            value={value?.startupProjectPath ?? candidates[0]?.projectPath ?? ''}
            onChange={(selectedPath) => {
              const hit = candidates.find((item) => item.projectPath === selectedPath)
              if (!hit) return
              patch({
                startupProjectPath: hit.projectPath,
                launchProfile: hit.launchProfile,
                startCmd: hit.startCmd,
                healthUrl: hit.healthUrl ?? value?.healthUrl ?? '',
              })
            }}
            variant="field"
            ariaLabel="Chọn startup project .NET"
            options={candidates.map((item) => ({
              value: item.projectPath,
              label: `${item.name}${item.launchProfile ? ` (${item.launchProfile})` : ''} — ${item.projectPath}`,
            }))}
          />
        </label>
      ) : null}

      <div className="grid gap-2 sm:grid-cols-[1fr_130px]">
        <label className="block text-[11.5px] text-[#52525B] dark:text-zinc-400">
          <span className="mb-1 block">Vai trò (BE/FE)</span>
          <SelectDropdown
            value={value?.role ?? ''}
            onChange={(val) => patch({ role: (val || undefined) as RepoRuntimeRole | undefined })}
            variant="field"
            ariaLabel="Vai trò repo cho AI Runtime"
            options={ROLE_OPTIONS.map((opt) => ({ value: opt.value, label: opt.label }))}
          />
        </label>
        <label className="block text-[11.5px] text-[#52525B] dark:text-zinc-400">
          <span className="mb-1 block">Timeout (giây)</span>
          <input
            id={`${idPrefix}-timeout`}
            type="number"
            min={5}
            max={180}
            value={value?.readyTimeoutSec ?? ''}
            onChange={(event) => {
              const raw = event.target.value.trim()
              if (!raw) {
                patch({ readyTimeoutSec: undefined })
                return
              }
              const parsed = Number(raw)
              if (Number.isFinite(parsed)) {
                patch({ readyTimeoutSec: Math.round(parsed) })
              }
            }}
            placeholder="30"
            className="field tabular-nums text-[12px]"
          />
        </label>
      </div>

      <div className="grid gap-2 sm:grid-cols-2">
        <label className="block text-[11.5px] text-[#52525B] dark:text-zinc-400">
          <span className="mb-1 block">Lệnh Build</span>
          <input
            id={`${idPrefix}-build`}
            value={value?.buildCmd ?? ''}
            onChange={(event) => patch({ buildCmd: event.target.value })}
            placeholder="vd: npm run build / dotnet build"
            spellCheck={false}
            className="field font-mono text-[12px]"
          />
        </label>
        <label className="block text-[11.5px] text-[#52525B] dark:text-zinc-400">
          <span className="mb-1 block">Lệnh Unit Test</span>
          <input
            id={`${idPrefix}-test`}
            value={value?.testCmd ?? ''}
            onChange={(event) => patch({ testCmd: event.target.value })}
            placeholder="vd: npm test / dotnet test"
            spellCheck={false}
            className="field font-mono text-[12px]"
          />
        </label>
      </div>

      <div className="grid gap-2 sm:grid-cols-2">
        <label className="block text-[11.5px] text-[#52525B] dark:text-zinc-400">
          <span className="mb-1 block">Lệnh Start Local</span>
          <input
            id={`${idPrefix}-start`}
            value={value?.startCmd ?? ''}
            onChange={(event) => patch({ startCmd: event.target.value })}
            placeholder="vd: npm run dev"
            spellCheck={false}
            className="field font-mono text-[12px]"
          />
        </label>
        <label className="block text-[11.5px] text-[#52525B] dark:text-zinc-400">
          <span className="mb-1 block">Health / App URL</span>
          <input
            id={`${idPrefix}-health`}
            value={value?.healthUrl ?? ''}
            onChange={(event) => patch({ healthUrl: event.target.value })}
            placeholder="vd: http://127.0.0.1:3456/api/health"
            spellCheck={false}
            className={`field font-mono text-[12px] ${healthInvalid ? 'field-bad' : ''}`}
          />
        </label>
      </div>
      {healthInvalid ? (
        <p className="text-[11px] text-[#B91C1C] dark:text-red-400">Health URL cần bắt đầu bằng http:// hoặc https://</p>
      ) : null}

      <label className="block text-[11.5px] text-[#52525B] dark:text-zinc-400">
        <span className="mb-1 block">Ghi chú Runtime (tùy chọn — proxy / env / PowerShell)</span>
        <input
          id={`${idPrefix}-notes`}
          value={value?.notes ?? ''}
          onChange={(event) => patch({ notes: event.target.value })}
          placeholder="vd: $env:BROWSER='none' hoặc Proxy http://localhost:5000"
          className="field text-[12px]"
        />
      </label>

      {value?.role === 'mobile' ? (
        <div className="space-y-2 rounded-[10px] border border-[#E4E4E7] bg-white p-2.5 dark:border-zinc-800 dark:bg-zinc-950">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11.5px] font-medium text-[#27272A] dark:text-zinc-200">
              Cấu hình Mobile (Android Emulator &amp; Visual Audit)
            </span>
            {value.stack ? (
              <span className="rounded-full border border-[#E4E4E7] bg-[#F5F5F5] px-2 py-0.5 font-mono text-[10.5px] text-[#52525B] dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300">
                {value.stack}
              </span>
            ) : null}
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="block text-[11px] text-[#52525B] dark:text-zinc-400">
              <span className="mb-1 block">Nền tảng</span>
              <SelectDropdown
                value={value.mobile?.platform ?? 'android'}
                onChange={(val) => patchMobile({ platform: val as MobilePlatform })}
                variant="field"
                ariaLabel="Nền tảng Mobile"
                options={MOBILE_PLATFORM_OPTIONS.map((opt) => ({ value: opt.value, label: opt.label }))}
              />
            </label>
            <label className="block text-[11px] text-[#52525B] dark:text-zinc-400">
              <span className="mb-1 block">Công cụ UI Test</span>
              <SelectDropdown
                value={value.mobile?.uiTestTool ?? 'maestro'}
                onChange={(val) => patchMobile({ uiTestTool: val as MobileUiTestTool })}
                variant="field"
                ariaLabel="Công cụ UI Test Mobile"
                options={MOBILE_UI_TOOL_OPTIONS.map((opt) => ({ value: opt.value, label: opt.label }))}
              />
            </label>
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="block text-[11px] text-[#52525B] dark:text-zinc-400">
              <span className="mb-1 block">AVD Name (máy ảo)</span>
              <input
                id={`${idPrefix}-avd`}
                value={value.mobile?.avdName ?? ''}
                onChange={(event) => patchMobile({ avdName: event.target.value })}
                placeholder="vd: Pixel_7_API_34"
                spellCheck={false}
                className="field font-mono text-[11.5px]"
              />
            </label>
            <label className="block text-[11px] text-[#52525B] dark:text-zinc-400">
              <span className="mb-1 block">App / Package ID</span>
              <input
                id={`${idPrefix}-appid`}
                value={value.mobile?.appId ?? ''}
                onChange={(event) => patchMobile({ appId: event.target.value })}
                placeholder="vd: com.acme.mobile"
                spellCheck={false}
                className="field font-mono text-[11.5px]"
              />
            </label>
          </div>
          <label className="block text-[11px] text-[#52525B] dark:text-zinc-400">
            <span className="mb-1 block">ADB Reverse Ports (phẩy giữa các cổng, vd: 5000, 3456)</span>
            <input
              id={`${idPrefix}-ports`}
              value={(value.mobile?.reversePorts ?? []).join(', ')}
              onChange={(event) => {
                const nums = event.target.value
                  .split(',')
                  .map((item) => Number(item.trim()))
                  .filter((num) => Number.isInteger(num) && num >= 1 && num <= 65535)
                patchMobile({ reversePorts: nums.length > 0 ? [...new Set(nums)] : undefined })
              }}
              placeholder="Để trống sẽ tự lấy cổng từ repo Backend đã chọn"
              spellCheck={false}
              className="field font-mono text-[11.5px]"
            />
          </label>
        </div>
      ) : null}
    </div>
  )

  if (!collapsible) {
    return body
  }

  return (
    <div className="rounded-[10px] border border-[#EBEBEB] bg-[#FAFAFA] px-3 py-2 dark:border-zinc-800 dark:bg-zinc-900/70">
      <button
        type="button"
        onClick={() => setOpen((cur) => !cur)}
        aria-expanded={open}
        className="flex w-full min-w-0 items-center justify-between gap-2 text-left"
      >
        <span className="flex min-w-0 items-center gap-1.5 text-[12px] font-medium text-[#27272A] dark:text-zinc-200">
          <ChevronDown
            size={13.5}
            strokeWidth={1.5}
            className={`shrink-0 text-[#71717A] transition-transform ${open ? '' : '-rotate-90'}`}
          />
          <span className="truncate">Cấu hình Tự Start &amp; Tự Test (cho AI Prompt)</span>
        </span>
        <span className="shrink-0">{badge}</span>
      </button>
      {open ? <div className="mt-2.5 border-t border-[#EBEBEB] pt-2.5 dark:border-zinc-800">{body}</div> : null}
    </div>
  )
}
