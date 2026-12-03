export type PostWorklogHandoffKind = 'done' | 'review'

export interface TransitionCandidate {
  id: string
  name: string
  toName: string
  toCategory: 'todo' | 'inprogress' | 'done' | 'unknown'
}

export interface PostWorklogRule {
  kind: PostWorklogHandoffKind
  targetLabel: string
  transitionId: string | null
  transitionName: string | null
  assignToReporter: boolean
}

const SUBTASK_PATTERN = /sub-?task|subtask/i
const DONE_PATTERN = /\b(done|resolved|closed)\b|hoàn\s*thành|đã\s*xong/i
const REVIEW_PATTERN = /chờ\s*kiểm|kiểm\s*thử|in\s*review|ready\s*for\s*(qa|test)|\bqa\b|\btesting\b/i

function pickTransition(
  transitions: TransitionCandidate[],
  kind: PostWorklogHandoffKind,
): TransitionCandidate | null {
  if (kind === 'done') {
    return (
      transitions.find((item) => DONE_PATTERN.test(item.toName)) ??
      transitions.find((item) => DONE_PATTERN.test(item.name)) ??
      transitions.find((item) => item.toCategory === 'done') ??
      null
    )
  }

  return (
    transitions.find((item) => REVIEW_PATTERN.test(item.toName)) ??
    transitions.find((item) => REVIEW_PATTERN.test(item.name)) ??
    null
  )
}

/**
 * Determine the recommended post-logwork transition and reporter re-assignment rule
 * based on Jira issue type:
 * - Sub-task -> Done (no re-assign)
 * - Bug / US / Task (and other non-subtask issues) -> Chờ kiểm + assign back to reporter
 */
export function resolvePostWorklogRule(input: {
  issueType?: string | null
  subtask?: boolean
  transitions?: TransitionCandidate[]
}): PostWorklogRule {
  const issueType = (input.issueType ?? '').trim()
  const isSubtask = Boolean(input.subtask) || SUBTASK_PATTERN.test(issueType)
  const transitions = input.transitions ?? []

  if (isSubtask) {
    const matched = pickTransition(transitions, 'done')
    return {
      kind: 'done',
      targetLabel: matched?.toName || 'Done',
      transitionId: matched?.id ?? null,
      transitionName: matched?.name ?? null,
      assignToReporter: false,
    }
  }

  const matched = pickTransition(transitions, 'review')
  return {
    kind: 'review',
    targetLabel: matched?.toName || 'Chờ kiểm',
    transitionId: matched?.id ?? null,
    transitionName: matched?.name ?? null,
    assignToReporter: true,
  }
}

/**
 * Format seconds as Jira minute string (e.g. `90m`), never using `1d` so Jira
 * does not apply an unexpected hours-per-day multiplier.
 */
export function formatMinutesForJira(seconds: number): string {
  const minutes = Math.max(1, Math.ceil(seconds / 60))
  return `${minutes}m`
}

export function shouldAutoSetEstimate(originalEstimateSeconds: number | null | undefined): boolean {
  return !originalEstimateSeconds || originalEstimateSeconds <= 0
}
