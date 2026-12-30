import { useCallback, useEffect, useRef, useState } from 'react'
import { getPipelineRadar, getPipelineSummary, refreshPipelineTask } from '../api/client'
import { PIPELINE_CUSTOM_EVENT } from '../live-sync'
import type { PipelineRadarResponse, PipelineSummaryResponse, PipelineTaskRow } from '../types'

const DEBOUNCE_RELOAD_MS = 400

export function usePipelineSummary(enabled: boolean): {
  summary: PipelineSummaryResponse | null
  refresh: () => void
} {
  const [summary, setSummary] = useState<PipelineSummaryResponse | null>(null)
  const timerRef = useRef<number | null>(null)

  const load = useCallback(async () => {
    if (!enabled) {
      setSummary(null)
      return
    }
    try {
      const next = await getPipelineSummary()
      setSummary(next)
    } catch {
      // Silent degrade when backend unavailable
    }
  }, [enabled])

  useEffect(() => {
    void load()
    if (!enabled) return
    const onPipelineEvent = () => {
      if (timerRef.current != null) window.clearTimeout(timerRef.current)
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null
        void load()
      }, DEBOUNCE_RELOAD_MS)
    }
    window.addEventListener(PIPELINE_CUSTOM_EVENT, onPipelineEvent)
    return () => {
      window.removeEventListener(PIPELINE_CUSTOM_EVENT, onPipelineEvent)
      if (timerRef.current != null) {
        window.clearTimeout(timerRef.current)
        timerRef.current = null
      }
    }
  }, [enabled, load])

  return { summary, refresh: () => void load() }
}

export function usePipelineRadar(enabled: boolean): {
  radar: PipelineRadarResponse | null
  loading: boolean
  error: string | null
  refreshingKey: string | null
  reload: (opts?: { refresh?: boolean; fetch?: boolean }) => Promise<void>
  refreshOne: (issueKey: string, opts?: { fetch?: boolean }) => Promise<PipelineTaskRow | null>
} {
  const [radar, setRadar] = useState<PipelineRadarResponse | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [refreshingKey, setRefreshingKey] = useState<string | null>(null)
  const debounceRef = useRef<number | null>(null)

  const reload = useCallback(
    async (opts?: { refresh?: boolean; fetch?: boolean }) => {
      if (!enabled) {
        setRadar(null)
        return
      }
      setLoading(true)
      setError(null)
      try {
        const next = await getPipelineRadar(opts)
        setRadar(next)
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Không tải được dữ liệu Live Task Radar.')
      } finally {
        setLoading(false)
      }
    },
    [enabled],
  )

  const refreshOne = useCallback(
    async (issueKey: string, opts?: { fetch?: boolean }) => {
      setRefreshingKey(issueKey)
      try {
        const res = await refreshPipelineTask(issueKey, opts)
        await reload({ refresh: false })
        return res.row
      } catch (err) {
        setError(err instanceof Error ? err.message : `Không làm mới được ${issueKey}.`)
        return null
      } finally {
        setRefreshingKey(null)
      }
    },
    [reload],
  )

  useEffect(() => {
    void reload()
    if (!enabled) return
    const onPipelineEvent = () => {
      if (debounceRef.current != null) window.clearTimeout(debounceRef.current)
      debounceRef.current = window.setTimeout(() => {
        debounceRef.current = null
        void reload({ refresh: false })
      }, DEBOUNCE_RELOAD_MS)
    }
    window.addEventListener(PIPELINE_CUSTOM_EVENT, onPipelineEvent)
    return () => {
      window.removeEventListener(PIPELINE_CUSTOM_EVENT, onPipelineEvent)
      if (debounceRef.current != null) {
        window.clearTimeout(debounceRef.current)
        debounceRef.current = null
      }
    }
  }, [enabled, reload])

  return { radar, loading, error, refreshingKey, reload, refreshOne }
}
