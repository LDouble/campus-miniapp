import type { Rules } from './repository'

// rankingCoursesScopeKey 使用实际人群和规范化统计期隔离已确认的课程范围。
export function rankingCoursesScopeKey(groupKey: string, period: Rules['period']): string {
  if (!groupKey || !period) throw new Error('排名范围信息不完整，请重新加载')
  const values = period.mode === 'terms' ? period.term_codes || [] : period.mode === 'academic_years' ? period.academic_years || [] : []
  return JSON.stringify([groupKey, period.mode, [...new Set(values)].sort()])
}

// needsCoursesConfirmation 对旧草稿和变化后的范围要求明确确认；首次计算本身确认首次看到的范围。
export function needsCoursesConfirmation(previous: unknown, current: string, legacyDraft: boolean, lastSeen?: { version: string; needsPrompt: boolean }): boolean {
  if (typeof previous === 'string' && previous) return previous !== current
  return legacyDraft || !!lastSeen?.needsPrompt || (!!lastSeen && lastSeen.version !== current)
}
