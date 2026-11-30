import type { Options, Rules, TypeRule, Result, Profile } from './repository'

export type RankingDraft = { mapping_version: string; rules: Rules }

// readRankingDraft 同时读取带映射版本的新草稿和原有的裸规则草稿。
export function readRankingDraft(value: unknown): RankingDraft | undefined {
  if (!value || typeof value !== 'object') return undefined
  const stored = value as Partial<RankingDraft & Rules>
  const rules = stored.rules || stored
  if (rules.schema_version !== 1) return undefined
  return { rules, mapping_version: typeof stored.mapping_version === 'string' ? stored.mapping_version : '' }
}

// rankingMappingNotice 在旧草稿缺少映射版本或映射升级时要求重新核对类型设置。
export function rankingMappingNotice(saved: RankingDraft | undefined, version: string, options: Options): string {
  if (!saved || saved.mapping_version && saved.mapping_version === version) return ''
  const previous = new Set((saved.rules.course_types || []).map(t => t.course_type || ''))
  const current = new Set((options.course_types || []).map(t => t.course_type || ''))
  const removed = [...previous].filter(t => !current.has(t)).map(t => t || '类型待确认')
  const added = [...current].filter(t => !previous.has(t)).map(t => t || '类型待确认')
  return ['课程分类规则已更新，请重新核对参与课程、类型权重和学分上限',
    removed.length ? `原分类 ${removed.join('、')}` : '',
    added.length ? `新增分类 ${added.join('、')}` : '',
  ].filter(Boolean).join('。')
}

// 后端省略的空字符串和历史草稿中的空类型键对应同一个「类型待确认」。
export function reconcileRankingTypes(previous: TypeRule[] | undefined, options: Options['course_types']): TypeRule[] {
  return (options || []).map(option => {
    const key = option.course_type || ''
    const saved = previous?.find(type => (type.course_type || '') === key)
    return saved ? { ...saved, course_type: key } : {
      course_type: key,
      enabled: key ? option.default_enabled : false,
      selection: 'all',
      boundary: 'partial',
      weight: '0',
    }
  })
}

export function restoreRankingRules(saved: Rules | undefined | null, options: Options, fallback: Rules): Rules {
  const original = saved?.schema_version === 1 ? saved : options.defaults || fallback
  const rules = original.attempts ? { ...original, attempts: selectAttemptPreset(original.attempts, original.attempts.preset || 'current') } : original
  return options.course_types ? { ...rules, course_types: reconcileRankingTypes(rules.course_types, options.course_types) } : rules
}

// reconcileRankingScope 仅保留本次可见范围内的单课选择与类型关系。
export function reconcileRankingScope(rules: Rules, options: Options, visibleCourseKeys: string[]): Rules {
  const types = new Set((options.course_types || []).map(t => t.course_type || ''))
  const courses = new Set(visibleCourseKeys)
  return {
    ...rules,
    course_types: reconcileRankingTypes(rules.course_types, options.course_types),
    excluded_course_keys: rules.excluded_course_keys?.filter(key => courses.has(key)),
    type_overrides: rules.type_overrides?.filter(o => courses.has(o.course_key || '') && types.has(o.course_type || '')),
    type_merges: flattenTypeMerges(rules.type_merges?.filter(m => types.has(m.target_type || '')).map(m => ({ ...m, source_types: m.source_types?.filter(t => types.has(t)) })).filter(m => m.source_types?.length)),
  }
}

export function selectAttemptPreset(attempts: Rules['attempts'], preset: string): Rules['attempts'] {
  // 每次修读最多补考一次，旧字段统一为兼容值，旧草稿不再恢复多次补考策略。
  if (preset !== 'custom') return { ...attempts, preset, multiple_makeups: 'latest' }
  return {
    ...attempts,
    preset,
    makeup: attempts?.makeup || 'original',
    retake: attempts?.retake || 'first',
    improvement: attempts?.improvement || 'ignore',
    multiple_makeups: 'latest',
  }
}

// validSpecificTerm 只允许明确的具体学期，研究生不提供短学期选项。
export function validSpecificTerm(code: string, educationLevel: string): boolean {
  const match = /^(\d{4})-(\d{4})-([123])$/.exec(code)
  return !!match && Number(match[2]) === Number(match[1]) + 1 &&
    !(educationLevel === 'graduate' && match[3] === '1')
}

// rankingAcademicYears 包含序号未知的有效学年，排除无效学期记录。
export function rankingAcademicYears(options: Options, educationLevel: string): string[] {
  return [...new Set((options.terms || []).filter(t => {
    const code = t.term_code || ''
    if (validSpecificTerm(code, educationLevel)) return true
    const unknown = /^(\d{4})-(\d{4})-None$/.exec(code)
    return !!unknown && Number(unknown[2]) === Number(unknown[1]) + 1
  }).map(t => (t.term_code || '').slice(0, 9)))].sort()
}

// latestOwnPeriod 默认选中本人最近的有效成绩学期，研究生排除短学期。
export function latestOwnPeriod(options: Options, educationLevel: string): Rules['period'] {
  const terms = (options.terms || []).filter(t => t.own_has_grades && validSpecificTerm(t.term_code || '', educationLevel))
    .map(t => t.term_code as string).sort().reverse()
  return { mode: 'terms', term_codes: terms.slice(0, 1), academic_years: [] }
}

// incompletePeriod 表示用户还在选择范围，原已确认规则应保留到范围选完。
export function incompletePeriod(period: Rules['period']): boolean {
  return period?.mode === 'terms' ? !period.term_codes?.length : period?.mode === 'academic_years' ? !period.academic_years?.length : false
}

// resolvedType 返回合并链的终点；循环关系返回 undefined。
export function resolvedType(merges: Rules['type_merges'], source: string): string | undefined {
  const edges = new Map<string, string>()
  for (const merge of merges || []) for (const from of merge.source_types || []) edges.set(from, merge.target_type || '')
  const seen = new Set<string>()
  let current = source
  while (edges.has(current)) {
    if (seen.has(current)) return undefined
    seen.add(current)
    current = edges.get(current)!
  }
  return current
}

// flattenTypeMerges 把合法合并收敛到终点，失效或循环的旧配置由用户重新设置。
export function flattenTypeMerges(merges: Rules['type_merges']): NonNullable<Rules['type_merges']> {
  const sources = new Set((merges || []).flatMap(m => m.source_types || []))
  return [...sources].flatMap(source => {
    const target = resolvedType(merges, source)
    return target !== undefined && target !== source ? [{ source_types: [source], target_type: target }] : []
  })
}

export type StoredProfileTask = { id?: string; creationKey?: string; user: number; identityScopeToken: string }

// restoreProfileTask 通过持久身份作用域恢复任务，进程内版本仅用于请求回包保护。
export function restoreProfileTask(value: unknown, user: number, identityScopeToken: string): StoredProfileTask | undefined {
  if (!value || typeof value !== 'object' || !identityScopeToken) return undefined
  const stored = value as Partial<StoredProfileTask>
  if (stored.user !== user || stored.identityScopeToken !== identityScopeToken) return undefined
  if (typeof stored.id === 'string' && stored.id) return { id: stored.id, user, identityScopeToken }
  return typeof stored.creationKey === 'string' && !!stored.creationKey && stored.creationKey.length <= 128
    ? { creationKey: stored.creationKey, user, identityScopeToken } : undefined
}

export function hasCourseLimit(type: TypeRule): boolean {
  return Number(type.credit_limit) > 0 || (Number.isInteger(type.max_courses) && Number(type.max_courses) > 0)
}

// effectiveTypeRules 只返回合并终点的配置，源类型不会重复占用权重。
export function effectiveTypeRules(rules: Rules): TypeRule[] {
  const sources = new Set((rules.type_merges || []).flatMap(m => m.source_types || []))
  return (rules.course_types || []).filter(t => !sources.has(t.course_type || ''))
}

// distributeRankingTypeWeights 仅在主动分配时更新有效类型，按名称稳定分摊四位小数尾差。
export function distributeRankingTypeWeights(rules: Rules): Rules {
  if (rules.aggregation !== 'by_type') return rules
  const keys = effectiveTypeRules(rules).filter(type => type.enabled).map(type => type.course_type || '').sort()
  if (!keys.length) return rules
  const units = 1000000
  const share = Math.floor(units / keys.length)
  const remainder = units % keys.length
  const allocated = new Map(keys.map((key, index) => [key, share + (index >= keys.length - remainder ? 1 : 0)]))
  return { ...rules, course_types: rules.course_types?.map(type => {
    const value = allocated.get(type.course_type || '')
    return value === undefined ? type : { ...type, weight: (value / 10000).toFixed(4).replace(/\.?0+$/, '') }
  }) }
}

// rankingTypeWeightError 与 RPC 使用相同容差，提交前明确显示合计与差额。
export function rankingTypeWeightError(rules: Rules): string | undefined {
  if (rules.aggregation !== 'by_type') return undefined
  const weights = effectiveTypeRules(rules).filter(type => type.enabled).map(type => Number(type.weight || 0))
  if (weights.some(weight => !Number.isFinite(weight) || weight < 0 || weight > 100)) return '每个参与类型的权重需为 0% 至 100%'
  // 与服务端使用同一累加顺序并补偿舍入误差，恰在容差边界时也能稳定判定。
  weights.sort((a, b) => a - b)
  let total = 0
  let correction = 0
  for (const weight of weights) {
    const adjusted = weight - correction
    const next = total + adjusted
    correction = (next - total) - adjusted
    total = next
  }
  if (total >= 99.999999 && total <= 100.000001) return undefined
  const difference = total - 100
  const display = (value: number) => value.toFixed(10).replace(/\.?0+$/, '')
  return `类型权重合计 ${display(total)}%，${difference < 0 ? '还差' : '超出'} ${display(Math.abs(difference))}%，需合计 100%`
}

// selectRankingPeriod 暂存尚未完成的范围选择，保留之前确认的整份课程规则。
export function selectRankingPeriod(rules: Rules, period: Rules['period']): { rules: Rules; pending?: Rules['period'] } {
  return incompletePeriod(period) ? { rules, pending: period } : { rules: { ...rules, period } }
}

// displayRankingScore 保留真实零分，缺少有效分数时展示对应的说明。
export function displayRankingScore(score: string | null | undefined, unavailable: string): string {
  return score === undefined || score === null || score === '' ? unavailable : score
}


// displayCourseContribution 只在本人有有效总分且课程计入时展示贡献，兼容旧回执。
export function displayCourseContribution(result: Result, course: NonNullable<Result['courses']>[number]): string {
  if (result.outcome === 'not_eligible' || !result.total_score || !course.included) return '—'
  return displayRankingScore(course.contribution, '—')
}

// sanitizeRankingPeriod 移除历史草稿中当前学历不支持的统计期，合法空范围继续留待用户选择。
export function sanitizeRankingPeriod(period: Rules['period'], educationLevel: string): Rules['period'] {
  if (!period) return period
  if (period.mode === 'terms') return { ...period, term_codes: (period.term_codes || []).filter(code => validSpecificTerm(code, educationLevel)) }
  if (period.mode === 'academic_years') return { ...period, academic_years: (period.academic_years || []).filter(year => {
    const match = /^(\d{4})-(\d{4})$/.exec(year)
    return !!match && Number(match[2]) === Number(match[1]) + 1
  }) }
  return period
}


// sameStudentProfile 比较实际学籍字段，重复采集的新观测时间不使既有结果失效。
export function sameStudentProfile(first: Profile | undefined, next: Profile): boolean {
  const fields: Array<keyof Profile> = ['available', 'provider', 'education_level', 'student_no', 'college', 'class_name', 'major', 'education_type', 'grade', 'student_origin']
  return !!first && fields.every(field => first[field] === next[field])
}

// sameStudentIdentity 将身份变化与同一身份的学籍字段更新区分开。
export function sameStudentIdentity(first: Profile | undefined, next: Profile): boolean {
  return !!first && first.provider === next.provider && first.education_level === next.education_level && first.student_no === next.student_no
}
