import { useEffect, useRef, useState } from 'react'
import Taro, { useDidHide, useDidShow, useUnload } from '@tarojs/taro'
import { Button, Picker, Switch, Text, View } from '@tarojs/components'
import { KeyboardSafeInput } from '../../../components/keyboard-safe-input'
import CustomNavbar from '../../../components/custom-navbar'
import { createIdempotencyKey, isApiError } from '../../../api/client'
import { getActiveAcademicUserId, loadAcademicCredential, getCredentialRevision, subscribeAcademicCredential } from '../../../api/academic-credential'
import { getCachedPageUserId, getPageSessionGeneration, subscribePageCacheScope } from '../../../state/page-cache'
import {
  rankingRepository,
  type Candidate,
  type Course,
  type Options,
  type Profile,
  type Result,
  type Rules,
  type TypeRule,
} from './repository'
import { readRankingDraft, rankingMappingNotice, type RankingDraft, reconcileRankingScope, restoreRankingRules, selectAttemptPreset, resolvedType, flattenTypeMerges, restoreProfileTask, hasCourseLimit, type StoredProfileTask, effectiveTypeRules, validSpecificTerm, rankingAcademicYears, selectRankingPeriod, displayRankingScore, incompletePeriod, displayCourseContribution, sanitizeRankingPeriod, sameStudentProfile, sameStudentIdentity, rankingTypeWeightError, distributeRankingTypeWeights } from './draft'
import { readStableRankingScope } from './scope'
import { rankingCoursesScopeKey, needsCoursesConfirmation } from './confirmation'
import { rankingClassTree, rankingClassYears } from './class-tree'
import './index.scss'

const attemptChoices = [
  ['current', '按教务当前记录'],
  ['first', '按第一次成绩'],
  ['replace_failed', '挂科后用新成绩，刷分不算'],
  ['makeup_pass_line', '补考过了按及格分，刷分不算'],
  ['improve_average', '通过后刷分取平均'],
  ['latest', '按最近一次成绩'],
  ['highest', '按最高一次成绩'],
  ['custom', '自定义'],
]
const exemptionChoices = [
  ['ignore', '不计入计算'],
  ['fixed_90', '按 90 分计算'],
  ['population_highest', '取所选人群最高分'],
  ['course_term_highest', '取同学期同一门课最高分'],
]
const initialRules: Rules = {
  schema_version: 1,
  period: { mode: 'terms', term_codes: [], academic_years: [] },
  course_types: [],
  excluded_course_keys: [],
  attempts: { preset: 'current' },
  grade_levels: 'convert',
  binary_grades: 'ignore',
  exemption: 'fixed_90',
  aggregation: 'combined',
  weighting: 'credit',
}
const outcomeMessages: Record<string, string> = {
  not_eligible: '本人未满足本次排名条件，请查看课程明细',
  insufficient_participants: '本次有效参评人数不足，暂不展示名次',
  insufficient_courses: '本次有效课程不足，暂不展示名次',
}
type ActualMajorSelection = Awaited<ReturnType<typeof rankingRepository.actualMajor>>['selection']

const message = (error: unknown) =>
  error instanceof Error ? error.message : '暂时无法完成，请稍后重试'
function Select({
  label,
  choices,
  value,
  onChange,
  disabled,
}: {
  label: string
  choices: string[][]
  value?: string
  onChange: (v: string) => void
  disabled?: boolean
}) {
  return (
    <Picker
      disabled={disabled}
      mode='selector'
      range={choices.map((c) => c[1])}
      value={Math.max(
        0,
        choices.findIndex((c) => c[0] === value),
      )}
      onChange={(e) => onChange(choices[Number(e.detail.value)][0])}
    >
      <View className='ranking-row'>
        <Text>{label}</Text>
        <Text>{choices.find((c) => c[0] === value)?.[1] || '请选择'} ›</Text>
      </View>
    </Picker>
  )
}
export default function RankingPage() {
  const [profile, setProfileState] = useState<Profile>()
  const profileRef = useRef<Profile>()
  const setProfile = (next: Profile | undefined) => { profileRef.current = next; setProfileState(next) }
  const [pendingProfileUpdate, setPendingProfileUpdate] = useState<Profile>()
  const identityMismatch = useRef(false)
  const [identityRequiresVerification, setIdentityRequiresVerification] = useState(false)
  const [profileTask, setProfileTask] = useState<StoredProfileTask & { revision: number }>()
  const [profileIncomplete, setProfileIncomplete] = useState(false)
  const [trainingNotEligible, setTrainingNotEligible] = useState(false)
  const [courseConfirmation, setCourseConfirmation] = useState<{ key: string; memoryKey: string; version: string; needsPrompt: boolean }>()
  const legacyDrafts = useRef(new Set<string>())
  const seenCourseScopes = useRef(new Map<string, { version: string; needsPrompt: boolean }>())
  const [options, setOptions] = useState<Options>()
  const [rules, setRules] = useState<Rules>(initialRules)
  const [pendingPeriod, setPendingPeriod] = useState<Rules['period']>()
  const [periodDraft, setPeriodDraft] = useState<Rules['period']>()
  const [expandedSection, setExpandedSection] = useState<'population' | 'period' | 'courses' | 'scoring'>('period')
  const [showResultCourses, setShowResultCourses] = useState(false)
  const [expandedResultCourse, setExpandedResultCourse] = useState('')
  const [resultCourseFilter, setResultCourseFilter] = useState<'included' | 'excluded' | 'review'>('included')
  const [scope, setScope] = useState('enrollment')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [result, setResultState] = useState<Result>()
  const resultRef = useRef<Result>()
  const setResult = (next: Result | undefined) => { resultRef.current = next; setResultState(next) }
  const [panel, setPanel] = useState<'main' | 'type' | 'courses' | 'major'>(
    'main',
  )
  const [typeDraft, setTypeDraft] = useState<TypeRule>()
  const [typeAdvanced, setTypeAdvanced] = useState(false)
  const editorScope = useRef<{ courses?: string; view?: string }>()
  const majorRevision = useRef('0')
  const actualSelectionLoaded = useRef(false)
  const [mergeTarget, setMergeTarget] = useState('')
  const [courseOverrides, setCourseOverrides] = useState<NonNullable<Rules['type_overrides']>>([])
  const [courses, setCourses] = useState<Course[]>([])
  const [excluded, setExcluded] = useState<string[]>([])
  const [query, setQuery] = useState('')
  const [majorQuery, setMajorQuery] = useState('')
  const [majorYear, setMajorYear] = useState('')
  const [expandedCollege, setExpandedCollege] = useState('')
  const [typeQuery, setTypeQuery] = useState('')
  const [majorSelection, setMajorSelectionState] = useState<ActualMajorSelection>()
  const majorSelectionRef = useRef<ActualMajorSelection>()
  const setMajorSelection = (next: ActualMajorSelection) => { majorSelectionRef.current = next; setMajorSelectionState(next) }
  const [candidates, setCandidates] = useState<Candidate[]>([])
  const [majorLoading, setMajorLoading] = useState(false)
  const candidateCache = useRef<{ identity: number; token: string; data: Candidate[] }>()
  const candidatePending = useRef<{ identity: number; token: string; promise: Promise<void> }>()
  const periodTimer = useRef<ReturnType<typeof setTimeout>>()
  const [refreshing, setRefreshing] = useState(false)
  const [scopeReady, setScopeReady] = useState(false)
  const [advanced, setAdvanced] = useState(false)
  const activeCalculation = useRef<number>()
  const resumeCalculation = useRef<() => void>()
  const pageUser = useRef<number>()
  const sessionGeneration = useRef(getPageSessionGeneration())
  const revision = useRef(-1)
  const serial = useRef(0)
  const pendingLoad = useRef<{ scope: string; period?: Rules['period']; reset: boolean }>({ scope: 'enrollment', reset: true })
  const alive = useRef(true)
  const mappingDraft = useRef<{ key: string; version: string; pending: boolean }>()
  const [mappingNotice, setMappingNotice] = useState('')
  const draftKey = (kind = scope) => {
    const user = getActiveAcademicUserId()
    if (!user || user !== getCachedPageUserId() || sessionGeneration.current !== getPageSessionGeneration()) return ''
    const credential = loadAcademicCredential(user)
    return credential.identityScopeToken ? `academic.ranking.v1.${user}.${credential.identityScopeToken}.${kind}` : ''
  }
  const identityToken = (user = getActiveAcademicUserId()) => {
    if (!user || user !== getCachedPageUserId() || sessionGeneration.current !== getPageSessionGeneration()) return ''
    try { return loadAcademicCredential(user).identityScopeToken || '' } catch { return '' }
  }
  const profileTaskKey = (user: number, token: string) => token ? `academic.ranking.profile-task.${user}.${token}` : ''
  const clearProfileTask = (task: StoredProfileTask) => {
    const key = profileTaskKey(task.user, task.identityScopeToken)
    setProfileTask(undefined)
    // 服务端终态已经确认，尽力删除旧记录的失败不能阻断本次任务结束。
    try { if (key) Taro.removeStorageSync(key) } catch { /* 下次读取旧任务仍只查询状态，不重新创建。 */ }
  }
  const pageSessionCurrent = () => sessionGeneration.current === getPageSessionGeneration() &&
    !!pageUser.current && pageUser.current === getCachedPageUserId() && pageUser.current === getActiveAcademicUserId()
  const currentRequest = (request: number, identity: number) =>
    alive.current && request === serial.current && identity === getCredentialRevision() && pageSessionCurrent()
  const resetPlatformSession = () => {
    serial.current++
    activeCalculation.current = undefined
    resumeCalculation.current?.()
    resumeCalculation.current = undefined
    sessionGeneration.current = getPageSessionGeneration()
    pageUser.current = undefined
    revision.current = -1
    identityMismatch.current = false
    mappingDraft.current = undefined
    majorRevision.current = '0'
    pendingLoad.current = { scope: 'enrollment', reset: true }
    legacyDrafts.current.clear()
    seenCourseScopes.current.clear()
    setIdentityRequiresVerification(false)
    setOptions(undefined)
    setProfile(undefined)
    setPendingProfileUpdate(undefined)
    setResult(undefined)
    setRules(initialRules)
    setPendingPeriod(undefined)
    setPeriodDraft(undefined)
    setExpandedSection('period')
    setShowResultCourses(false)
    setExpandedResultCourse('')
    setTypeDraft(undefined)
    setTypeAdvanced(false)
    setCourses([])
    setExcluded([])
    setCourseOverrides([])
    actualSelectionLoaded.current = false
    candidateCache.current = undefined
    candidatePending.current = undefined
    setMajorLoading(false)
    setRefreshing(false)
    clearTimeout(periodTimer.current)
    setScopeReady(false)
    setCandidates([])
    setMajorSelection(undefined)
    setExpandedCollege('')
    setMajorQuery('')
    setMajorYear('')
    setCourseConfirmation(undefined)
    setProfileTask(undefined)
    setProfileIncomplete(false)
    setTrainingNotEligible(false)
    setMappingNotice('')
    setTypeQuery('')
    setScope('enrollment')
    setPanel('main')
    setBusy(false)
    setError('登录会话已变化，请返回成绩页后重新进入排名')
  }
  useEffect(() => {
    const checkIdentity = () => {
      if (sessionGeneration.current !== getPageSessionGeneration() ||
          pageUser.current !== undefined && (pageUser.current !== getCachedPageUserId() ||
            pageUser.current !== getActiveAcademicUserId() || revision.current !== getCredentialRevision())) resetPlatformSession()
    }
    const unsubscribeSession = subscribePageCacheScope(checkIdentity)
    const unsubscribeCredential = subscribeAcademicCredential(checkIdentity)
    return () => { unsubscribeSession(); unsubscribeCredential() }
    // 订阅读取实时身份与稳定ref，清屏不能等待didShow或教务凭据重新加载。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const rejectChangedIdentity = () => {
    identityMismatch.current = true
    setIdentityRequiresVerification(true)
    serial.current++
    setOptions(undefined)
    setProfile(undefined)
    setPendingProfileUpdate(undefined)
    setResult(undefined)
    setTypeDraft(undefined)
    setTypeAdvanced(false)
    setPeriodDraft(undefined)
    setExpandedSection('period')
    setShowResultCourses(false)
    setExpandedResultCourse('')
    setCourses([])
    setExcluded([])
    setCourseOverrides([])
    actualSelectionLoaded.current = false
    candidateCache.current = undefined
    candidatePending.current = undefined
    setMajorLoading(false)
    setRefreshing(false)
    clearTimeout(periodTimer.current)
    setScopeReady(false)
    setCandidates([])
    setMajorSelection(undefined)
    setExpandedCollege('')
    setMajorQuery('')
    setMajorYear('')
    setCourseConfirmation(undefined)
    setProfileTask(undefined)
    setPendingPeriod(undefined)
    setPanel('main')
    activeCalculation.current = undefined
    legacyDrafts.current.clear()
    seenCourseScopes.current.clear()
    setBusy(false)
    setError('教务身份已变化，请重新验证绑定')
  }
  const refreshProfile = () => {
    if (busy || profileTask || !pageSessionCurrent()) return
    const identity = getCredentialRevision()
    const user = getActiveAcademicUserId()
    const token = identityToken(user)
    const key = profileTaskKey(user, token)
    if (!key) { setError('请重新验证教务绑定后更新学籍信息'); return }
    try {
      // 创建前先持久化同一幂等键，后台、卸载或丢失创建响应时仍能恢复原任务。
      const stored = { creationKey: createIdempotencyKey('ranking-profile'), user, identityScopeToken: token }
      Taro.setStorageSync(key, stored)
      setProfileTask({ ...stored, revision: identity })
      setError('学籍获取中，请稍候')
    } catch (e) { setError(message(e)) }
  }
  const invalidate = () => {
    serial.current++
    setResult(undefined)
    setError('')
  }
  const saveRules = (key: string, next: Rules, confirmMapping = false) => {
    if (!key || mappingDraft.current?.pending && !confirmMapping) return
    try {
      Taro.setStorageSync(key, { mapping_version: mappingDraft.current?.version || '', rules: next } satisfies RankingDraft)
    } catch { throw new Error('设置未保存，请检查设备存储空间后重试') }
  }
  const change = (next: Rules, changingPeriod = false) => {
    if (busy) return false
    if (!scopeReady && !changingPeriod) {
      setError('正在更新排名范围，请稍后再修改计分规则')
      return false
    }
    try {
      // 先保存再发布配置，写入失败时保留原规则和编辑草稿。
      saveRules(draftKey(), next)
    } catch {
      setError('设置未保存，请检查设备存储空间后重试')
      return false
    }
    invalidate()
    setRules(next)
    return true
  }
  const load = async (
    nextScope = scope,
    period?: Rules['period'],
    reset = false,
    minimumObservedAt?: string,
    quiet = false,
    refreshIdentity = false,
  ) => {
    if (identityMismatch.current) return false
    if (!pageSessionCurrent()) return false
    const request = ++serial.current
    const identity = getCredentialRevision()
    pendingLoad.current = { scope: nextScope, period, reset }
    if (!quiet) setCourseConfirmation(undefined)
    setScopeReady(false)
    setResult(undefined)
    if (!quiet) setPeriodDraft(undefined)
    setRefreshing(true)
    if (!quiet) setBusy(true)
    setError('')
    setProfileIncomplete(false)
    setTrainingNotEligible(false)
    setPendingProfileUpdate(undefined)
    try {
      const credential = loadAcademicCredential(getActiveAcademicUserId())
      const key = draftKey(nextScope)
      const stored = key ? readRankingDraft(Taro.getStorageSync<unknown>(key)) : undefined
      const saved = reset ? stored?.rules : undefined
      if (reset && saved?.schema_version === 1 && key) legacyDrafts.current.add(key)
      const requestedPeriod = period ?? (reset ? saved?.period : rules.period)
      const selectedPeriod = sanitizeRankingPeriod(requestedPeriod, credential.educationLevel)
      const removedPeriods = (requestedPeriod?.term_codes?.length || 0) > (selectedPeriod?.term_codes?.length || 0) ||
        (requestedPeriod?.academic_years?.length || 0) > (selectedPeriod?.academic_years?.length || 0)
      // 首屏三路同时开始；切换统计期和人群复用已验证学籍，回前台才静默核对身份。
      const needsProfile = !profileRef.current || !!minimumObservedAt || refreshIdentity
      const profileSession = getPageSessionGeneration()
      const profileUser = getActiveAcademicUserId()
      const identityScopeCurrent = () => alive.current && pageSessionCurrent() && profileSession === getPageSessionGeneration() &&
        profileUser === getActiveAcademicUserId() && identity === getCredentialRevision() &&
        credential.identityScopeToken === identityToken() && !identityMismatch.current
      const [own, stable, actual] = await Promise.all([
        needsProfile ? rankingRepository.profile(identityScopeCurrent).then(freshProfile => {
          // 身份校验不被本地规则与范围操作取消，远端换绑必须持续清除旧身份视图。
          if (identityScopeCurrent()) {
            const changed = freshProfile.available && (credential.studentNo.trim() !== freshProfile.student_no || credential.educationLevel !== freshProfile.education_level)
            if (changed || profileRef.current && !sameStudentIdentity(profileRef.current, freshProfile)) {
              rejectChangedIdentity()
              throw new Error('教务身份已变化，请重新验证绑定')
            }
            // 学籍可用性独立发布，选项接口失败时仍保留更新学籍与重试入口。
            setProfile(freshProfile)
          }
          return freshProfile
        }) : Promise.resolve(profileRef.current!),
        readStableRankingScope(
          rankingRepository, nextScope, selectedPeriod, credential.educationLevel,
          (data, effectivePeriod) => reset ? restoreRankingRules(saved, incompletePeriod(effectivePeriod) ? { ...data, course_types: undefined } : data, initialRules) : rules,
          () => currentRequest(request, identity),
        ),
        credential.educationLevel === 'undergraduate' && (needsProfile || !actualSelectionLoaded.current)
          ? rankingRepository.actualMajor(() => currentRequest(request, identity)).then(selection => {
            if (currentRequest(request, identity)) {
              actualSelectionLoaded.current = true
              setMajorSelection(selection.selection)
              majorRevision.current = String(selection.selection?.revision || 0)
            }
            return selection
          }).catch(e => {
            if (currentRequest(request, identity)) actualSelectionLoaded.current = false
            // 学籍范围不依赖实际专业，可选并行请求失败不能阻断本人班级配置。
            if (nextScope === 'actual_major') throw e
            return undefined
          }) : Promise.resolve(undefined),
      ])
      if (!currentRequest(request, identity)) return false
      const boundIdentityChanged = own.available && (credential.studentNo.trim() !== own.student_no ||
        credential.educationLevel !== own.education_level)
      if (boundIdentityChanged || profileRef.current && !sameStudentIdentity(profileRef.current, own)) {
        rejectChangedIdentity()
        return false
      }
      setProfile(own)
      if (!own.available) { setOptions(undefined); return false }
      if (minimumObservedAt && (!own.observed_at || Date.parse(own.observed_at) < Date.parse(minimumObservedAt))) {
        setError('学籍归档处理中，请稍候')
        return false
      }
      const { options: data, period: effectivePeriod, previous, keys } = stable
      const unfinished = incompletePeriod(effectivePeriod)
      if (unfinished) {
        if (!currentRequest(request, identity)) return false
        setOptions(data)
        setPendingPeriod(effectivePeriod)
        setExpandedSection('period')
        setRules(previous)
        if (actual) { setMajorSelection(actual.selection); majorRevision.current = String(actual.selection?.revision || 0) }
        setScopeReady(true)
        if (removedPeriods) setError('已移除不支持的统计期，请重新选择范围')
        return true
      }
      if (!currentRequest(request, identity)) return false
      const mappingVersion = data.versions?.mapping_version || ''
      const existingDraft = mappingDraft.current?.key === key ? mappingDraft.current : undefined
      const previousDraft = reset ? stored : existingDraft ? { mapping_version: existingDraft.version, rules } : undefined
      const notice = rankingMappingNotice(previousDraft, mappingVersion, data)
      const pendingMigration = !!notice || !!existingDraft?.pending
      mappingDraft.current = { key, version: mappingVersion, pending: pendingMigration }
      setMappingNotice(notice || (pendingMigration ? mappingNotice : ''))
      const coursesVersion = data.visible_courses_version
      if (!coursesVersion) throw new Error('可见课程范围版本缺失，请重新加载')
      const scopeKey = rankingCoursesScopeKey(data.population?.group_key || '', effectivePeriod)
      const confirmationKey = key ? `${key}.visible-courses.${encodeURIComponent(scopeKey)}` : ''
      const memoryKey = `${key || `${getActiveAcademicUserId()}.${identity}.${nextScope}`}.${scopeKey}`
      const confirmed = confirmationKey ? Taro.getStorageSync<unknown>(confirmationKey) : undefined
      const needsPrompt = pendingMigration || needsCoursesConfirmation(confirmed, coursesVersion, legacyDrafts.current.has(key), seenCourseScopes.current.get(memoryKey))
      const next = reconcileRankingScope({ ...previous, period: effectivePeriod }, data, keys)
      saveRules(key, next)
      // 编辑快照属于打开时的课程范围，范围更新后必须重新打开编辑。
      const editingScopeChanged = (panel === 'type' || panel === 'courses') &&
        !!editorScope.current && (editorScope.current.courses !== coursesVersion ||
          editorScope.current.view !== data.versions?.view_version)
      if (editingScopeChanged) {
        setPanel('main')
        setTypeDraft(undefined)
        setCourses([])
        setExcluded([])
        setCourseOverrides([])
        setError('课程范围已更新，尚未保存的编辑已放弃，请重新选择课程')
      }
      setResult(undefined)
      if (actual) { setMajorSelection(actual.selection); majorRevision.current = String(actual.selection?.revision || 0) }
      setScopeReady(true)
      setOptions(data)
      seenCourseScopes.current.set(memoryKey, { version: coursesVersion, needsPrompt })
      setCourseConfirmation({ key: confirmationKey, memoryKey, version: coursesVersion, needsPrompt })
      setRules(next)
      if ((previous.excluded_course_keys?.length || 0) !== (next.excluded_course_keys?.length || 0) ||
          (previous.type_overrides?.length || 0) !== (next.type_overrides?.length || 0) ||
          (previous.type_merges?.flatMap(m => m.source_types || []).length || 0) !== (next.type_merges?.flatMap(m => m.source_types || []).length || 0)) {
        setError('已移除当前范围中不再可见的课程设置，请确认后计算')
      }
      if (removedPeriods) setError('已移除不支持的统计期，请确认范围后计算')
      return true
    } catch (e) {
      if (currentRequest(request, identity)) {
        setError(message(e))
        const incomplete = isApiError(e) && e.statusCode === 422 && e.code === 'ranking_profile_incomplete'
        const trainingExcluded = isApiError(e) && e.statusCode === 422 && e.code === 'ranking_training_not_eligible'
        setProfileIncomplete(incomplete)
        setTrainingNotEligible(trainingExcluded)
        // 本次新学籍已经归档但资料仍不足时，任务已完成，由用户决定后续更新。
        if (minimumObservedAt && (incomplete || trainingExcluded) && profileTask) clearProfileTask(profileTask)
      }
      return false
    } finally {
      if (currentRequest(request, identity)) { setBusy(false); setRefreshing(false) }
    }
  }
  useDidShow(() => {
    alive.current = true
    if (sessionGeneration.current !== getPageSessionGeneration() ||
        pageUser.current !== undefined && pageUser.current !== getCachedPageUserId()) resetPlatformSession()
    const user = getActiveAcademicUserId()
    if (!user || user !== getCachedPageUserId()) {
      resetPlatformSession()
      return
    }
    resumeCalculation.current?.()
    resumeCalculation.current = undefined
    const identity = getCredentialRevision()
    const token = identityToken(user)
    const key = profileTaskKey(user, token)
    const stored = restoreProfileTask(key ? Taro.getStorageSync(key) : null, user, token)
    const task = stored ? { ...stored, revision: identity } : undefined
    if (task) setProfileTask(task)
    if (revision.current !== identity || pageUser.current !== user) {
      pageUser.current = user
      revision.current = identity
      identityMismatch.current = false
      setIdentityRequiresVerification(false)
      serial.current++
      setOptions(undefined)
      setProfile(undefined)
      setPendingProfileUpdate(undefined)
      setResult(undefined)
      setRules(initialRules)
      setPendingPeriod(undefined)
      setPeriodDraft(undefined)
      setExpandedSection('period')
      setShowResultCourses(false)
      setExpandedResultCourse('')
      setTypeDraft(undefined)
      setTypeAdvanced(false)
      setCourses([])
      setExcluded([])
      setCourseOverrides([])
      setPanel('main')
      actualSelectionLoaded.current = false
      candidateCache.current = undefined
      candidatePending.current = undefined
      setMajorLoading(false)
      setRefreshing(false)
      clearTimeout(periodTimer.current)
      setScopeReady(false)
      setCandidates([])
      setMajorSelection(undefined)
      setExpandedCollege('')
      setMajorQuery('')
      setMajorYear('')
      setCourseConfirmation(undefined)
      activeCalculation.current = undefined
      legacyDrafts.current.clear()
      seenCourseScopes.current.clear()
      setProfileTask(task)
      setTypeQuery('')
      majorRevision.current = '0'
      setScope('enrollment')
      void load('enrollment', undefined, true)
    } else if (activeCalculation.current !== undefined) {
      // 同一身份从后台回到页面时，继续等待已经提交的计算结果。
      return
    } else if (resultRef.current) {
      // 返回同一身份的结果页时保留已完成的计算，只检查学籍是否需要用户刷新。
      const request = ++serial.current
      setBusy(false)
      void rankingRepository.profile(() => currentRequest(request, identity)).then(refreshed => {
        if (!currentRequest(request, identity)) return
        if (!sameStudentIdentity(profile, refreshed)) { rejectChangedIdentity(); return }
        if (sameStudentProfile(profile, refreshed)) setProfile(refreshed)
        else setPendingProfileUpdate(refreshed)
      }).catch(e => { if (currentRequest(request, identity)) setError(message(e)) })
    } else if (options) {
      void load(scope, rules.period, false, undefined, true, true)
    } else {
      const pending = pendingLoad.current
      void load(pending.scope, pending.period, pending.reset)
    }
  })
  useEffect(() => {
    if (!profileTask) return
    const taskSession = getPageSessionGeneration()
    let canceled = false
    let timer: ReturnType<typeof setTimeout>
    const current = () => !canceled && alive.current &&
      taskSession === getPageSessionGeneration() &&
      pageSessionCurrent() &&
      profileTask.revision === getCredentialRevision() && profileTask.user === getActiveAcademicUserId() &&
      profileTask.identityScopeToken === identityToken(profileTask.user) && !identityMismatch.current
    const poll = async () => {
      if (!current()) return
      try {
        if (!profileTask.id) {
          if (!profileTask.creationKey) { clearProfileTask(profileTask); return }
          const key = profileTaskKey(profileTask.user, profileTask.identityScopeToken)
          if (!key) {
            setProfileTask(undefined)
            setError('请重新验证教务绑定后更新学籍信息')
            return
          }
          const accepted = await rankingRepository.refreshProfile(profileTask.creationKey, current)
          if (!current()) return
          if (typeof accepted.task_id !== 'string' || !accepted.task_id.trim()) throw new Error('学籍任务信息不完整，请稍后重试')
          const stored = { id: accepted.task_id, user: profileTask.user, identityScopeToken: profileTask.identityScopeToken }
          Taro.setStorageSync(key, stored)
          setProfileTask({ ...stored, revision: profileTask.revision })
          return
        }
        const task = await rankingRepository.profileTask(profileTask.id, current)
        if (!current()) return
        if (task.state === 'succeeded' && (panel !== 'main' || activeCalculation.current !== undefined)) {
          timer = setTimeout(() => void poll(), 2000)
          return
        }
        if (task.state === 'succeeded' && resultRef.current) {
          const refreshed = await rankingRepository.profile(current)
          if (!current()) return
          if (activeCalculation.current !== undefined || !resultRef.current) {
            timer = setTimeout(() => void poll(), 2000)
            return
          }
          if (!sameStudentIdentity(profileRef.current, refreshed)) { rejectChangedIdentity(); return }
          if (refreshed.available && refreshed.observed_at && Date.parse(refreshed.observed_at) >= Date.parse(task.created_at)) {
            clearProfileTask(profileTask)
            if (sameStudentProfile(profileRef.current, refreshed)) setProfile(refreshed)
            else setPendingProfileUpdate(refreshed)
            return
          }
          timer = setTimeout(() => void poll(), 2000)
          return
        }
        if (task.state === 'succeeded') {
          if (await load(scope, pendingLoad.current.scope === scope ? pendingLoad.current.period : undefined, true, task.created_at)) {
            if (!current()) return
            clearProfileTask(profileTask)
            return
          }
        } else if (['failed', 'canceled', 'needs_attention'].includes(task.state)) {
          clearProfileTask(profileTask)
          setError('学籍获取未完成，请重试或重新验证教务绑定')
          return
        }
      } catch (e) {
        if (current()) {
          setError(message(e))
          if (isApiError(e) && (e.statusCode === 404 || !profileTask.id && e.statusCode >= 400 && e.statusCode < 500)) {
            clearProfileTask(profileTask)
            return
          }
        }
      }
      if (current()) timer = setTimeout(() => void poll(), 2000)
    }
    timer = setTimeout(() => void poll(), 500)
    return () => { canceled = true; clearTimeout(timer) }
    // 每个任务固定使用发起时的身份，学籍刷新本身不重启并取消正在完成的任务。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profileTask, scope, rules.period, panel])
  useDidHide(() => {
    alive.current = false
    clearTimeout(periodTimer.current)
    // 已提交的计算继续使用原请求。其余页面读取仍在隐藏时失效。
    if (activeCalculation.current !== serial.current) serial.current++
  })
  useUnload(() => {
    alive.current = false
    clearTimeout(periodTimer.current)
    serial.current++
    activeCalculation.current = undefined
    resumeCalculation.current?.()
    resumeCalculation.current = undefined
  })
  const saveMajor = async (target: string) => {
    if (busy || !pageSessionCurrent()) return
    const identity = getCredentialRevision()
    const request = ++serial.current
    setBusy(true)
    try {
      const saved = await rankingRepository.saveMajor(target, majorRevision.current, () => currentRequest(request, identity))
      if (!currentRequest(request, identity)) return
      majorRevision.current = String(saved.selection?.revision || 0)
      setMajorSelection(saved.selection)
      actualSelectionLoaded.current = true
      setPanel('main')
      setPendingPeriod(undefined)
      invalidate()
      setBusy(false)
      if (scope === 'actual_major') await load('actual_major', undefined, true, undefined, true)
    } catch (e) {
      if (!currentRequest(request, identity)) return
      const refreshed = await Promise.all([rankingRepository.actualMajor(() => currentRequest(request, identity)), rankingRepository.candidates(() => currentRequest(request, identity))]).catch(() => null)
      if (!currentRequest(request, identity)) return
      if (refreshed) {
        actualSelectionLoaded.current = true
        candidateCache.current = { identity, token: identityToken(), data: refreshed[1].candidates || [] }
        majorRevision.current = String(refreshed[0].selection?.revision || 0)
        setMajorSelection(refreshed[0].selection)
        setCandidates(refreshed[1].candidates || [])
      }
      setError(`${message(e)}，请确认最新选择后重试`)
    } finally { if (currentRequest(request, identity)) setBusy(false) }
  }
  const loadCandidates = (): Promise<void> => {
    const identity = getCredentialRevision()
    const token = identityToken()
    if (!pageSessionCurrent() || !token) return Promise.resolve()
    if (candidateCache.current?.identity === identity && candidateCache.current.token === token) {
      setCandidates(candidateCache.current.data)
      setExpandedCollege(candidateCache.current.data.find(c => c.group_key === majorSelectionRef.current?.target_group_key)?.college?.trim() || '')
      return Promise.resolve()
    }
    if (candidatePending.current?.identity === identity && candidatePending.current.token === token) return candidatePending.current.promise
    const session = getPageSessionGeneration()
    const current = () => alive.current && pageSessionCurrent() && getPageSessionGeneration() === session &&
      identity === getCredentialRevision() && token === identityToken() && !identityMismatch.current
    setMajorLoading(true)
    const promise = rankingRepository.candidates(current).then(data => {
      if (!current()) return
      const next = data.candidates || []
      candidateCache.current = { identity, token, data: next }
      setCandidates(next)
      setExpandedCollege(next.find(c => c.group_key === majorSelectionRef.current?.target_group_key)?.college?.trim() || '')
    }).finally(() => {
      if (candidatePending.current?.promise === promise) candidatePending.current = undefined
      if (current()) setMajorLoading(false)
    })
    candidatePending.current = { identity, token, promise }
    return promise
  }
  useEffect(() => {
    if (!options || profile?.education_level !== 'undergraduate') return
    const timer = setTimeout(() => { void loadCandidates().catch(() => undefined) }, 300)
    return () => clearTimeout(timer)
    // 缓存按教务身份隔离，范围更新后复用候选；预热失败由用户打开面板时重试。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [options, profile?.education_level])
  const openMajorPanel = async () => {
    if (busy || !pageSessionCurrent()) return
    setPanel('major')
    setMajorQuery('')
    setMajorYear('')
    setError('')
    const identity = getCredentialRevision()
    const token = identityToken()
    try { await loadCandidates() } catch (e) {
      if (alive.current && pageSessionCurrent() && identity === getCredentialRevision() && token === identityToken()) setError(message(e))
    }
  }
  const majorGroups = rankingClassTree(candidates, majorQuery, majorYear)
  const majorYears = rankingClassYears(candidates)
  const completeMajorGroups = rankingClassTree(candidates)
  const updateType = (key: keyof TypeRule, value: string | number | boolean) =>
    setTypeDraft((d) => d && { ...d, [key]: value === '' && (key === 'credit_limit' || key === 'contribution_limit') ? undefined : value })
  const mergedSources = new Set((rules.type_merges || []).flatMap(m => m.source_types || []))
  const effectiveTypes = effectiveTypeRules(rules)
  const calculate = async () => {
    if (busy || !scopeReady || !options || activeCalculation.current !== undefined || !pageSessionCurrent()) return
    if (pendingProfileUpdate) { setError('学籍已更新，请先刷新排名设置后重新计算'); return }
    if (pendingPeriod) { setError(pendingPeriod.mode === 'academic_years' ? '请选择学年' : '请选择学期'); return }
    const types = effectiveTypes
    if (!types.some((t) => t.enabled)) {
      setError('请至少保留一个参与类型')
      setExpandedSection('courses')
      return
    }
    if (rules.period?.mode === 'terms' && !rules.period.term_codes?.length) {
      setError('请选择学期')
      return
    }
    if (
      rules.period?.mode === 'academic_years' &&
      !rules.period.academic_years?.length
    ) {
      setError('请选择学年')
      return
    }
    const weightError = rankingTypeWeightError(rules)
    if (weightError) {
      setError(weightError)
      setExpandedSection('scoring')
      return
    }
    if (!courseConfirmation) { setError('请重新加载并确认课程范围'); return }
    const request = ++serial.current
    activeCalculation.current = request
    const identity = getCredentialRevision()
    const user = getActiveAcademicUserId()
    const session = getPageSessionGeneration()
    const ownsCalculation = () => activeCalculation.current === request && serial.current === request &&
      getCredentialRevision() === identity && getActiveAcademicUserId() === user &&
      getPageSessionGeneration() === session && getCachedPageUserId() === user
    // 只在页面可见且身份仍一致时处理确认、结果和错误。页面卸载时也会唤醒以结束请求。
    const waitForPage = async () => {
      while (ownsCalculation() && !alive.current) {
        await new Promise<void>(resolve => { resumeCalculation.current = resolve })
      }
    }
    setBusy(true)
    setError('')
    try {
      if (courseConfirmation.needsPrompt) {
        const confirmation = await Taro.showModal({ title: mappingDraft.current?.pending ? '确认课程分类设置' : '确认参与课程范围', content: mappingDraft.current?.pending ? `${mappingNotice}。确认后保存新设置并计算。` : '可见课程范围已更新，或当前偏好尚未确认过课程清单。新出现的课程默认参与，请核对课程设置后确认是否按当前范围计算。', confirmText: '确认并计算', cancelText: '返回检查' })
        await waitForPage()
        if (!ownsCalculation()) return
        if (!confirmation.confirm) { setError('课程范围尚未确认，请先核对课程设置'); return }
      }
      const confirmingMapping = !!mappingDraft.current?.pending
      if (confirmingMapping) saveRules(draftKey(), rules, true)
      if (courseConfirmation.key) Taro.setStorageSync(courseConfirmation.key, courseConfirmation.version)
      // 所有持久化完成后再发布确认状态，失败重试仍须重新确认。
      if (confirmingMapping && mappingDraft.current) {
        mappingDraft.current.pending = false
        setMappingNotice('')
      }
      legacyDrafts.current.delete(draftKey())
      seenCourseScopes.current.set(courseConfirmation.memoryKey, { version: courseConfirmation.version, needsPrompt: false })
      setCourseConfirmation({ ...courseConfirmation, needsPrompt: false })
      const data = await rankingRepository.compute(
        scope,
        rules,
        courseConfirmation.version,
        ownsCalculation,
      )
      await waitForPage()
      if (ownsCalculation()) {
        setResult(data)
        setShowResultCourses(false)
        setExpandedResultCourse('')
        try { void Promise.resolve(Taro.pageScrollTo({ scrollTop: 0, duration: 200 })).catch(() => undefined) } catch { /* 页面离开时不影响已完成的计算。 */ }
      }
    } catch (e) {
      await waitForPage()
      if (!ownsCalculation()) return
      if (isApiError(e) && e.statusCode === 409 && e.code === 'ranking_courses_changed') {
        activeCalculation.current = undefined
        const nextRequest = serial.current + 1
        if (await load(scope, rules.period)) {
          if (!currentRequest(nextRequest, identity)) return
          setCourseConfirmation(previous => {
            if (!previous) return previous
            seenCourseScopes.current.set(previous.memoryKey, { version: previous.version, needsPrompt: true })
            return { ...previous, needsPrompt: true }
          })
          setError('参与课程范围已变化，请核对后重新确认计算')
        }
        return
      }
      setError(message(e))
    } finally {
      if (activeCalculation.current === request) activeCalculation.current = undefined
      if (currentRequest(request, identity)) setBusy(false)
    }
  }
  const typeChanged = (panel === 'type' || panel === 'courses') && !!typeDraft && (
    JSON.stringify(typeDraft) !== JSON.stringify(rules.course_types?.find(t => t.course_type === typeDraft.course_type)) ||
    mergeTarget !== (rules.type_merges?.find(m => m.source_types?.includes(typeDraft.course_type || ''))?.target_type || '')
  )
  const coursesChanged = panel === 'courses' && (
    JSON.stringify([...excluded].sort()) !== JSON.stringify([...(rules.excluded_course_keys || [])].sort()) ||
    JSON.stringify(courseOverrides) !== JSON.stringify(rules.type_overrides || [])
  )
  const unsavedChanges = typeChanged || coursesChanged
  useEffect(() => {
    if (unsavedChanges && typeof Taro.enableAlertBeforeUnload === 'function') {
      Taro.enableAlertBeforeUnload({ message: '当前编辑尚未保存，离开将放弃本页修改', fail: () => undefined })
    } else if (typeof Taro.disableAlertBeforeUnload === 'function') {
      Taro.disableAlertBeforeUnload({ fail: () => undefined })
    }
    return () => {
      if (typeof Taro.disableAlertBeforeUnload === 'function') Taro.disableAlertBeforeUnload({ fail: () => undefined })
    }
  }, [unsavedChanges])
  const leavePanel = async () => {
    if (busy) return
    if (panel === 'courses' ? coursesChanged : typeChanged) {
      const request = serial.current
      const identity = getCredentialRevision()
      const confirmation = await Taro.showModal({ title: '修改尚未保存', content: '放弃本页修改并返回？', confirmText: '放弃修改', cancelText: '继续编辑' })
      if (!currentRequest(request, identity) || !confirmation.confirm) return
    }
    setPanel(panel === 'courses' ? 'type' : 'main')
  }
  const goBack = () => {
    if (panel !== 'main') { void leavePanel(); return }
    if (Taro.getCurrentPages().length > 1) void Taro.navigateBack()
    else void Taro.reLaunch({ url: '/pages/index/index' })
  }
  const returnToGrades = () => {
    const pages = Taro.getCurrentPages()
    if (pages[pages.length - 2]?.route === 'pages/academic/grades/index') void Taro.navigateBack()
    else void Taro.redirectTo({ url: '/pages/academic/grades/index' })
  }
  const reloadSettings = async () => {
    if (busy) return
    if (!pageSessionCurrent()) {
      const user = getActiveAcademicUserId()
      if (!user || user !== getCachedPageUserId()) {
        resetPlatformSession()
        return
      }
      sessionGeneration.current = getPageSessionGeneration()
      pageUser.current = user
      revision.current = getCredentialRevision()
    }
    if (unsavedChanges) {
      const request = serial.current
      const identity = getCredentialRevision()
      const confirmation = await Taro.showModal({ title: '修改尚未保存', content: '重新加载会放弃本页尚未保存的修改，是否继续？', confirmText: '放弃并加载', cancelText: '继续编辑' })
      if (!currentRequest(request, identity) || !confirmation.confirm) return
    }
    setPanel('main')
    setTypeDraft(undefined)
    const pending = pendingLoad.current
    await load(pending.scope, pending.period, pending.reset)
  }
  const openCourses = () => {
    if (!typeDraft || !pageSessionCurrent() || !scopeReady) return
    setError('')
    setCourses((options?.visible_courses || []).filter(course => course.course_type === typeDraft.course_type))
    setCourseOverrides(rules.type_overrides || [])
    setExcluded(rules.excluded_course_keys || [])
    setQuery('')
    setPanel('courses')
  }
  const visibleCourses = courses.filter((c) =>
    `${c.course_name} ${c.course_code}`.includes(query),
  )
  const savedPeriod = pendingPeriod || rules.period
  const displayPeriod = periodDraft || savedPeriod
  const periodLabel = displayPeriod?.mode === 'since_enrollment' ? '入学以来'
    : displayPeriod?.mode === 'academic_years' ? `按学年 · ${displayPeriod.academic_years?.length || 0} 个学年`
      : `按学期 · ${displayPeriod?.term_codes?.length || 0} 个学期`
  const periodDirty = !!periodDraft && JSON.stringify(periodDraft) !== JSON.stringify(savedPeriod)
  const applyPeriod = (period: Rules['period']) => {
    const selection = selectRankingPeriod(rules, period)
    if (selection.pending) {
      setPendingPeriod(selection.pending)
      return true
    }
    if (!change(selection.rules, true)) return false
    setPendingPeriod(undefined)
    clearTimeout(periodTimer.current)
    const identity = getCredentialRevision()
    const request = serial.current
    setScopeReady(false)
    periodTimer.current = setTimeout(() => {
      if (currentRequest(request, identity)) void load(scope, period, false, undefined, true)
    }, 150)
    return true
  }
  const confirmPeriod = () => {
    const next = periodDraft || savedPeriod
    if (incompletePeriod(next)) {
      setError(next?.mode === 'academic_years' ? '请至少选择一个学年' : '请至少选择一个学期')
      return
    }
    if (periodDirty && !applyPeriod(next)) return
    setError('')
    setPeriodDraft(undefined)
    setExpandedSection('courses')
  }
  const filteredResultCourses = (result?.courses || []).filter(course =>
    resultCourseFilter === 'review' ? !!course.reason?.includes('待核对')
      : resultCourseFilter === 'included' ? !!course.included
        : !course.included && !course.reason?.includes('待核对'),
  )
  const includedCount = (result?.courses || []).filter(course => course.included).length
  const reviewCount = (result?.courses || []).filter(course => course.reason?.includes('待核对')).length
  const sessionExpired = error.includes('登录会话已变化')

  return (
    <View className='ranking-page'>
      <CustomNavbar title='我的排名' showBack onBack={goBack} />
      <View className='ranking-content'>
        {error && !sessionExpired && !trainingNotEligible && !identityRequiresVerification && (
          <View className='ranking-notice'>
            <Text>{error}</Text>
            <Button className='ranking-action-link' hoverClass='none' onClick={() => setError('')}>知道了</Button>
          </View>
        )}
        {refreshing && options && <Text className='ranking-muted'>正在更新范围…</Text>}
        {!options && !profile ? (
          <View className='ranking-card ranking-state-card'>
            <Text className='ranking-state-step'>成绩排名 · {sessionExpired ? '会话已更新' : '准备中'}</Text>
            <Text className='ranking-state-title'>{sessionExpired ? '请从成绩页重新进入' : identityRequiresVerification ? '教务身份需要重新确认' : busy ? '正在读取你的学籍' : '先获取学籍，再开始排名'}</Text>
            <Text className='ranking-state-description'>{sessionExpired ? '登录会话已变化。返回成绩页后重新打开排名，就能读取当前账号的数据。' : identityRequiresVerification ? '教务身份已变化，请重新验证绑定后继续设置排名。' : busy ? '稍等片刻，正在准备可选的班级、课程和统计范围。' : '确认教务绑定后，就能按班级和课程规则试算名次。'}</Text>
            <Button
              className='ranking-action-primary'
              hoverClass='none'
              onClick={() => sessionExpired ? returnToGrades() : void Taro.navigateTo({ url: '/pages/academic-verification/index' })}
            >
              {sessionExpired ? '返回成绩页' : identityRequiresVerification ? '重新验证教务绑定' : '查看教务绑定'}
            </Button>
          </View>
        ) : !options || !profile?.available ? (
          <View className='ranking-card ranking-state-card'>
            <Text className='ranking-state-step'>成绩排名 · 学籍状态</Text>
            <Text className='ranking-state-title'>{trainingNotEligible ? '当前暂不参与排名' : profileIncomplete ? '学籍资料还不完整' : profile?.available ? '排名设置暂不可用' : '还没有当前身份的学籍信息'}</Text>
            <Text className='ranking-state-description'>{trainingNotEligible ? '进修生硕士目前不在本项排名范围内。' : profileIncomplete ? '更新学籍信息后，再来选择统计范围。' : profile?.available ? '重新加载班级和课程范围后可以继续。' : '先获取学籍信息，系统会准备对应的排名人群。'}</Text>
            {trainingNotEligible ? null : profile?.available && !profileIncomplete ? (
              <Button className='ranking-action-primary' hoverClass='none' disabled={busy} onClick={() => void reloadSettings()}>重新加载排名设置</Button>
            ) : (
              <Button className='ranking-action-primary' hoverClass='none' disabled={busy || !!profileTask} onClick={refreshProfile}>
                {profileTask ? '学籍获取中…' : profile?.available ? '更新学籍信息' : '获取学籍信息'}
              </Button>
            )}
          </View>
        ) : panel === 'main' ? (
          <>
            {!result && <View className='ranking-intro'>
              <View className='ranking-intro-top'><Text className='ranking-intro-index'>ACADEMIC  /  RANKING</Text><Text className='ranking-intro-status'>实时试算</Text></View>
              <Text className='ranking-intro-title'>看看自己的成绩排第几</Text>
              <Text className='ranking-intro-description'>先选统计范围，再按自己的课程规则计算。结果只有你能看到。</Text>
              <View className='ranking-intro-lines'><View /><View /><View /></View>
            </View>}
            {result && (
              <View className='ranking-result-card'>
                <View className='ranking-result-top'><Text className='ranking-result-caption'>本次排名</Text><Text className='ranking-result-status'>{busy ? '正在更新' : '已计算'}</Text></View>
                {result.outcome === 'ranked' ? (
                  <View className='ranking-result-rank'>
                    <Text className='ranking-result-prefix'>NO.</Text>
                    <Text className='ranking-result-number'>{result.rank}</Text>
                    <Text className='ranking-result-denominator'>/ {result.participants} 人</Text>
                  </View>
                ) : (
                  <Text className='ranking-result-reason'>{result.reason || outcomeMessages[result.outcome || ''] || '当前数据不足以展示名次'}</Text>
                )}
                <View className='ranking-result-metrics'>
                  <View><Text className='ranking-result-metric-label'>本人总分</Text><Text className='ranking-result-metric-value'>{displayRankingScore(result.outcome === 'not_eligible' ? undefined : result.total_score, '暂无法计算')}</Text></View>
                  <View><Text className='ranking-result-metric-label'>计入课程</Text><Text className='ranking-result-metric-value'>{includedCount} 门</Text></View>
                </View>
                {reviewCount > 0 && <Text className='ranking-review-note'>{reviewCount} 门课程待核对，已从本次计分中排除</Text>}
                <Text className='ranking-muted'>已采集且符合本次规则的样本 · 试算 · 数据截止 {result.data_cutoff || '待确认'}</Text>
                <Button className='ranking-result-toggle' hoverClass='none' onClick={() => setShowResultCourses(!showResultCourses)}>
                  {showResultCourses ? '收起逐课明细' : `查看逐课明细（${result.courses?.length || 0} 门）`}
                </Button>
                {showResultCourses && (
                  <View className='ranking-result-list'>
                    <View className='ranking-result-filters'>
                      {([
                        ['included', `已计入 ${includedCount}`],
                        ['excluded', `未计入 ${(result.courses?.length || 0) - includedCount - reviewCount}`],
                        ['review', `待核对 ${reviewCount}`],
                      ] as const).map(([kind, label]) => (
                        <Button key={kind} className={resultCourseFilter === kind ? 'ranking-filter ranking-filter--active' : 'ranking-filter'} hoverClass='none' onClick={() => { setResultCourseFilter(kind); setExpandedResultCourse('') }}>{label}</Button>
                      ))}
                    </View>
                    {filteredResultCourses.length === 0 && <Text className='ranking-muted'>这一类暂时没有课程</Text>}
                    {filteredResultCourses.map((course, index) => {
                      const key = `${course.course_key}-${index}`
                      return (
                        <View className='ranking-result-course' key={key}>
                          <Button className='ranking-result-course-head' hoverClass='none' onClick={() => setExpandedResultCourse(expandedResultCourse === key ? '' : key)}>
                            <View className='ranking-result-course-name'><Text>{course.course_name}</Text><Text className='ranking-muted'>{course.term_code || '学期待确认'} · {course.counted_type || '类型待确认'}</Text></View>
                            <View className='ranking-result-course-score'><Text>{course.included ? displayRankingScore(course.adopted_score, '暂无法计算') : course.reason?.includes('待核对') ? '待核对' : '未计入'}</Text><Text className='ranking-muted'>{course.included ? `${course.counted_credit || '0'} 学分` : '查看原因'} {expandedResultCourse === key ? '⌃' : '›'}</Text></View>
                          </Button>
                          {expandedResultCourse === key && <View className='ranking-result-course-detail'>
                            <Text>原始成绩 {course.original_score || '待确认'} · 原学分 {course.original_credit || '未知'}</Text>
                            <Text>采用成绩 {course.included ? displayRankingScore(course.adopted_score, '暂无法计算') : '未采用'} · 实计学分 {course.counted_credit || '0'} · 贡献 {displayCourseContribution(result, course)}</Text>
                            <Text>原始类别 {course.original_category || '待确认'} · 原始类型 {course.original_type || '待确认'}</Text>
                            <Text>计分类型 {course.counted_type || '待确认'}{course.type_basis ? ` · ${course.type_basis}` : ''}</Text>
                            {!!course.reason && <Text>{course.reason}</Text>}
                            {!!course.attempt_evidence?.length && <Text className='ranking-muted'>{course.attempt_evidence.join('；')}</Text>}
                          </View>}
                        </View>
                      )
                    })}
                  </View>
                )}
              </View>
            )}
            <View className='ranking-setup-heading'><View><Text className='ranking-setup-kicker'>CALCULATION SETTINGS</Text><Text className='ranking-setup-title'>本次计算设置</Text></View><Text className='ranking-muted'>按需调整</Text></View>
            <View className='ranking-setup-list'>
            <View className='ranking-section-card'>
              <Button className='ranking-section-head' hoverClass='none' onClick={() => setExpandedSection(expandedSection === 'period' ? 'population' : 'period')}>
                <View><Text className='ranking-section-step'>01 · 统计范围{periodDirty ? ' · 待确认' : ''}</Text><Text className='ranking-section-summary'>{periodLabel}</Text></View><Text className='ranking-section-arrow'>{expandedSection === 'period' ? '⌃' : '›'}</Text>
              </Button>
              {expandedSection === 'period' && <View className='ranking-section-body'>
                <Text className='ranking-muted'>选择多个学期或学年后，统一确认一次即可。</Text>
                <Select disabled={busy} label='按什么时间算' value={displayPeriod?.mode} choices={[[ 'terms', '按学期' ], [ 'academic_years', '按学年' ], [ 'since_enrollment', '入学以来' ]]} onChange={(mode) => setPeriodDraft({ mode, term_codes: [], academic_years: [] })} />
                {(displayPeriod?.mode === 'academic_years'
                  ? rankingAcademicYears(options, profile?.education_level || '').map(value => ({ value, label: value }))
                  : displayPeriod?.mode === 'terms'
                    ? (options.terms || []).filter(term => validSpecificTerm(term.term_code || '', profile?.education_level || '')).map(term => ({ value: term.term_code || '', label: `${term.label}${term.own_has_grades ? ' · 本人有成绩' : ''}` }))
                    : []
                ).map(item => {
                  const key = displayPeriod?.mode === 'academic_years' ? 'academic_years' : 'term_codes'
                  const selected = displayPeriod?.[key] || []
                  const active = selected.includes(item.value)
                  return <Button key={item.value} className={active ? 'ranking-period-option ranking-period-option--selected' : 'ranking-period-option'} hoverClass='none' disabled={busy} onClick={() => setPeriodDraft({ ...displayPeriod, [key]: active ? selected.filter(value => value !== item.value) : [...selected, item.value] })}>
                    <Text>{item.label}</Text><Text className='ranking-period-indicator'>{active ? '已选' : '选择'}</Text>
                  </Button>
                })}
                {incompletePeriod(displayPeriod) && <Text className='ranking-field-error'>{displayPeriod?.mode === 'academic_years' ? '请选择至少一个学年' : '请选择至少一个学期'}</Text>}
                <View className='ranking-section-actions'><Button className='ranking-action-primary' hoverClass='none' disabled={busy || incompletePeriod(displayPeriod)} onClick={confirmPeriod}>确认统计范围</Button></View>
              </View>}
            </View>
            <View className='ranking-section-card'>
              <Button className='ranking-section-head' hoverClass='none' onClick={() => setExpandedSection(expandedSection === 'population' ? 'period' : 'population')}>
                <View><Text className='ranking-section-step'>02 · 和谁比较</Text><Text className='ranking-section-summary'>{options.population?.label || '正在确认人群'}</Text></View><Text className='ranking-section-arrow'>{expandedSection === 'population' ? '⌃' : '›'}</Text>
              </Button>
              {expandedSection === 'population' && <View className='ranking-section-body'>
                {pendingProfileUpdate && <View className='ranking-inline-notice'><Text>学籍已有更新，刷新设置后再计算。</Text><Button className='ranking-action-secondary' hoverClass='none' disabled={busy} onClick={() => void reloadSettings()}>刷新设置</Button></View>}
                <Select disabled={busy} label='排名人群' value={scope} choices={profile?.education_level === 'undergraduate' ? [['enrollment', '按学籍班级'], ['actual_major', '按实际修读班级']] : [['enrollment', '按学籍排名']]} onChange={(value) => { setScope(value); setPendingPeriod(undefined); setPeriodDraft(undefined); invalidate(); void load(value, undefined, true) }} />
                {scope === 'actual_major' && <View className='ranking-inline-notice'><Text>当前选择：{majorSelection?.target_label || '同学籍班级'}{majorSelection?.target_group_key && !majorSelection.effective ? ` · ${majorSelection.reason || '当前未生效'}` : ''}</Text><Button className='ranking-action-secondary' hoverClass='none' disabled={busy} onClick={openMajorPanel}>选择班级</Button></View>}
                <View className='ranking-inline-meta'><Text>学籍更新于 {profile?.observed_at || '时间待确认'}</Text><Button className='ranking-action-link' hoverClass='none' disabled={busy || !!profileTask} onClick={refreshProfile}>{profileTask ? '获取中…' : '更新学籍'}</Button></View>
              </View>}
            </View>
            {!pendingPeriod && <>
              <View className='ranking-section-card'>
                <Button className='ranking-section-head' hoverClass='none' onClick={() => setExpandedSection(expandedSection === 'courses' ? 'period' : 'courses')}>
                  <View><Text className='ranking-section-step'>03 · 参与课程</Text><Text className='ranking-section-summary'>{effectiveTypes.filter(type => type.enabled).length} / {effectiveTypes.length} 类参与 · {(rules.excluded_course_keys || []).length} 门单独排除</Text></View><Text className='ranking-section-arrow'>{expandedSection === 'courses' ? '⌃' : '›'}</Text>
                </Button>
                {expandedSection === 'courses' && <View className='ranking-section-body'>
                  {mappingNotice && <Text className='ranking-inline-notice'>{mappingNotice}</Text>}
                  <Text className='ranking-muted'>{options.visibility_notice || '列表仅展示可单独设置的课程'}</Text>
                  <KeyboardSafeInput placeholder='搜索课程类型' value={typeQuery} onInput={event => setTypeQuery(event.detail.value)} />
                  <View className='ranking-type-list'>
                    {(rules.course_types || []).filter(type => (type.course_type || '类型待确认').includes(typeQuery)).map(type => {
                      const name = type.course_type || '类型待确认'
                      const merged = mergedSources.has(type.course_type || '')
                      const status = merged ? `合并至 ${resolvedType(rules.type_merges, type.course_type || '') || '类型待确认'}` : type.enabled ? type.selection === 'highest' ? '高分优先' : type.selection === 'earliest' ? '先修优先' : '全部计入' : '已排除'
                      const limit = !merged && type.enabled && type.selection !== 'all' ? `${type.credit_limit ? `最多 ${type.credit_limit} 学分` : ''}${type.max_courses ? `${type.credit_limit ? ' · ' : ''}最多 ${type.max_courses} 门` : ''}` : ''
                      return <Button key={type.course_type} className='ranking-type-choice' hoverClass='none' disabled={busy || !scopeReady} onClick={() => { editorScope.current = { courses: options.visible_courses_version, view: options.versions?.view_version }; setTypeDraft({ ...type }); setTypeAdvanced(false); setMergeTarget(rules.type_merges?.find(merge => merge.source_types?.includes(type.course_type || ''))?.target_type || ''); setQuery(''); setPanel('type') }}>
                        <View><Text className='ranking-type-name'>{name}</Text><Text className='ranking-muted'>{status}{limit ? ` · ${limit}` : ''}{rules.aggregation === 'by_type' && !merged && type.enabled ? ` · 权重 ${type.weight || '未设置'}%` : ''}</Text></View><Text className='ranking-section-arrow'>›</Text>
                      </Button>
                    })}
                  </View>
                </View>}
              </View>
              <View className='ranking-section-card'>
                <Button className='ranking-section-head' hoverClass='none' onClick={() => setExpandedSection(expandedSection === 'scoring' ? 'period' : 'scoring')}>
                  <View><Text className='ranking-section-step'>04 · 怎么计分</Text><Text className='ranking-section-summary'>{attemptChoices.find(choice => choice[0] === rules.attempts?.preset)?.[1] || '按教务当前记录'} · {rules.aggregation === 'by_type' ? '按类型加权' : '课程合并计算'}</Text></View><Text className='ranking-section-arrow'>{expandedSection === 'scoring' ? '⌃' : '›'}</Text>
                </Button>
                {expandedSection === 'scoring' && <View className='ranking-section-body'>
                  <Select disabled={busy || !scopeReady} label='总分方式' value={rules.aggregation} choices={[[ 'combined', '所有课程一起算' ], [ 'by_type', '按课程类型分配权重' ]]} onChange={value => change({ ...rules, aggregation: value })} />
                  {rules.aggregation === 'by_type' && <View className='ranking-inline-notice'><Text>各类型权重合计须为 100%，可在上方课程类型中逐项调整。</Text><Button className='ranking-action-secondary' hoverClass='none' disabled={busy || !scopeReady || !effectiveTypes.some(type => type.enabled)} onClick={() => { if (!busy) change(distributeRankingTypeWeights(rules)) }}>平均分配权重</Button></View>}
                  {rankingTypeWeightError(rules) && <Text className='ranking-field-error'>{rankingTypeWeightError(rules)}</Text>}
                  <Select disabled={busy || !scopeReady} label='多次考试' value={rules.attempts?.preset} choices={attemptChoices.filter(choice => options.available_attempt_presets?.includes(choice[0]) || choice[0] === 'current')} onChange={value => change({ ...rules, attempts: selectAttemptPreset(rules.attempts, value) })} />
                  {rules.attempts?.preset === 'custom' && <View className='ranking-subsection'>
                    <Text className='ranking-subsection-title'>分别处理每种情况</Text>
                    <Select disabled={busy || !scopeReady} label='补考' value={rules.attempts.makeup} choices={[[ 'original', '保留原考' ], [ 'actual', '补考实际分' ], [ 'pass_line', '补考通过按及格线' ]]} onChange={value => change({ ...rules, attempts: { ...rules.attempts, makeup: value } })} />
                    <Select disabled={busy || !scopeReady} label='重修' value={rules.attempts.retake} choices={[[ 'first', '首次' ], [ 'latest', '最近' ], [ 'highest', '最高' ], [ 'average', '各次平均' ]]} onChange={value => change({ ...rules, attempts: { ...rules.attempts, retake: value } })} />
                    <Select disabled={busy || !scopeReady} label='刷分' value={rules.attempts.improvement} choices={[[ 'ignore', '不算' ], [ 'latest', '最近' ], [ 'highest', '最高' ], [ 'average', '首次通过与刷分平均' ]]} onChange={value => change({ ...rules, attempts: { ...rules.attempts, improvement: value } })} />
                  </View>}
                  <Button className='ranking-action-link' hoverClass='none' onClick={() => setAdvanced(!advanced)}>{advanced ? '收起特殊成绩设置' : '特殊成绩与平均方式'}</Button>
                  {advanced && <View className='ranking-subsection'>
                    <Select disabled={busy || !scopeReady} label='平均方式' value={rules.weighting} choices={[[ 'credit', '按学分加权' ], [ 'equal', '每门课一样重要' ]]} onChange={value => change({ ...rules, weighting: value })} />
                    <Select disabled={busy || !scopeReady} label='五级制' value={rules.grade_levels} choices={[[ 'convert', '按小程序规则换算' ], [ 'ignore', '不计入' ]]} onChange={value => change({ ...rules, grade_levels: value })} />
                    <Select disabled={busy || !scopeReady} label='二级制' value={rules.binary_grades} choices={[[ 'ignore', '不计入' ], [ 'convert', '通过 85 分，不通过 0 分' ]]} onChange={value => change({ ...rules, binary_grades: value })} />
                    <Select disabled={busy || !scopeReady} label='免修成绩' value={rules.exemption} choices={exemptionChoices} onChange={value => change({ ...rules, exemption: value })} />
                    <Text className='ranking-muted'>选择最高分时，参照人数不足的免修课不计入。</Text>
                  </View>}
                </View>}
              </View>
            </>}
            </View>
          </>
        ) : panel === 'type' && typeDraft ? (
          <View className='ranking-card ranking-editor-card'>
            <Text className='ranking-eyebrow'>课程类型设置</Text>
            <Text className='ranking-title'>{typeDraft.course_type || '类型待确认'}</Text>
            {!typeDraft.course_type && <Text className='ranking-muted'>这些课程尚未确定计分类型，默认不参与。开启后，尚未归类的成绩会标为待核对。可在课程列表里逐门确认类型或取消课程。</Text>}
            <Select disabled={busy} label='合并到其他类型' value={mergeTarget} choices={[['', '保持独立'], ...(rules.course_types || []).filter(t => !!t.course_type && t.course_type !== typeDraft.course_type && resolvedType(rules.type_merges, t.course_type || '') !== typeDraft.course_type).map(t => [t.course_type || '', t.course_type || '类型待确认'])]} onChange={setMergeTarget} />
            {mergeTarget && <Text className='ranking-muted'>合并后使用终点类型的参与状态、权重和限额。请在终点类型中手动配置权重，合计须为 100%。</Text>}
            {!mergeTarget && <>
            <View className='ranking-row'>
              <Text>参与计算</Text>
              <Switch
                disabled={busy}
                checked={typeDraft.enabled}
                onChange={(e) => updateType('enabled', e.detail.value)}
              />
            </View>
            {typeDraft.enabled && <>
            <Select
              disabled={busy}
              label='选哪些课'
              value={typeDraft.selection}
              choices={[
                ['all', '全部计入'],
                ['highest', '高分优先'],
                ['earliest', '先修优先'],
              ]}
              onChange={(v) => updateType('selection', v)}
            />
            {typeDraft.selection !== 'all' && (
              <>
                <Text className='ranking-field-label'>最多计入学分</Text>
                <KeyboardSafeInput
                  type='digit'
                  placeholder='最多计入多少学分'
                  value={typeDraft.credit_limit}
                  onInput={(e) => updateType('credit_limit', e.detail.value)}
                />
                <Select
                  disabled={busy}
                  label='边界课程'
                  value={typeDraft.boundary}
                  choices={[
                    ['partial', '只计剩余学分'],
                    ['whole', '整门计入，允许超出'],
                  ]}
                  onChange={(v) => updateType('boundary', v)}
                />
              </>
            )}
            {rules.aggregation === 'by_type' && (
              <><Text className='ranking-field-label'>该类型的权重（%）</Text><KeyboardSafeInput
                type='digit'
                placeholder='类型权重（%）'
                value={typeDraft.weight}
                onInput={(e) => updateType('weight', e.detail.value)}
              /></>
            )}
            <Button className='ranking-action-link' hoverClass='none' onClick={() => setTypeAdvanced(!typeAdvanced)}>{typeAdvanced ? '收起更多限制' : `更多限制（已设 ${Number(!!typeDraft.min_courses) + Number(!!typeDraft.max_courses) + Number(!!typeDraft.contribution_limit)} 项）`}</Button>
            {typeAdvanced && <View className='ranking-subsection'>
              <Text className='ranking-muted'>留空表示不限制</Text>
              <Text className='ranking-field-label'>至少有几门有效课程</Text>
              <KeyboardSafeInput type='number' placeholder='填写课程门数' value={typeDraft.min_courses?.toString() || ''} onInput={e => setTypeDraft(d => d && ({...d, min_courses: e.detail.value ? Number(e.detail.value) : undefined}))} />
              {typeDraft.selection !== 'all' && <><Text className='ranking-field-label'>最多计几门课程</Text><KeyboardSafeInput type='number' placeholder='填写课程门数' value={typeDraft.max_courses?.toString() || ''} onInput={e => setTypeDraft(d => d && ({...d, max_courses: e.detail.value ? Number(e.detail.value) : undefined}))} /></>}
              {rules.aggregation === 'by_type' && <><Text className='ranking-field-label'>该类型最多贡献多少分</Text><KeyboardSafeInput type='digit' placeholder='填写分数上限' value={typeDraft.contribution_limit || ''} onInput={e => updateType('contribution_limit', e.detail.value)} /></>}
            </View>}
            </>}
            </>}
            <Button className='ranking-action-secondary' hoverClass='none' onClick={openCourses} disabled={busy}>
              逐门选择课程（独立保存）
            </Button>
            <View className='ranking-panel-actions'>
            <Button
              className='ranking-action-primary'
              hoverClass='none'
              disabled={busy || !scopeReady || !options}
              onClick={() => {
                if (busy || !scopeReady || !options) return
                if (
                  !mergeTarget && typeDraft.enabled && typeDraft.selection !== 'all' &&
                  !hasCourseLimit(typeDraft)
                ) {
                  setError('请输入大于 0 的学分上限或门数上限')
                  return
                }
                const candidateMerges = [...(rules.type_merges || []).map(m => ({ ...m, source_types: m.source_types?.filter(source => source !== (typeDraft.course_type || '')) })).filter(m => m.source_types?.length), ...(mergeTarget ? [{ source_types: [typeDraft.course_type || ''], target_type: mergeTarget }] : [])]
                if (resolvedType(candidateMerges, typeDraft.course_type || '') === undefined) {
                  setError('课程类型不能循环合并，请重新选择')
                  return
                }
                if (change({
                  ...rules,
                  type_merges: flattenTypeMerges(candidateMerges),
                  course_types: rules.course_types?.map((t) =>
                    t.course_type === typeDraft.course_type ? typeDraft : t,
                  ),
                })) setPanel('main')
              }}
            >
              保存类型设置
            </Button>
            <Button className='ranking-action-link' hoverClass='none' onClick={leavePanel}>放弃修改</Button>
            </View>
          </View>
        ) : panel === 'courses' ? (
          <View className='ranking-card ranking-editor-card'>
            <Text className='ranking-eyebrow'>逐门选择</Text>
            <Text className='ranking-title'>{typeDraft?.course_type || '类型待确认'} · 课程</Text>
            <Text className='ranking-muted'>已选 {courses.filter(course => !excluded.includes(course.course_key || '')).length} / {courses.length} 门。这里保存课程选择后，还需返回保存类型设置。</Text>
            <KeyboardSafeInput
              placeholder='搜索课程名称或代码'
              value={query}
              onInput={(e) => setQuery(e.detail.value)}
            />
            <View className='ranking-batch-actions'><Button
              className='ranking-action-secondary'
              hoverClass='none'
              disabled={!visibleCourses.length}
              onClick={() =>
                setExcluded(
                  excluded.filter(
                    (k) => !visibleCourses.some((c) => c.course_key === k),
                  ),
                )
              }
            >
              选中当前 {visibleCourses.length} 门
            </Button>
            <Button
              className='ranking-action-secondary'
              hoverClass='none'
              disabled={!visibleCourses.length}
              onClick={() =>
                setExcluded([
                  ...new Set([
                    ...excluded,
                    ...visibleCourses.map((c) => c.course_key || ''),
                  ]),
                ])
              }
            >
              取消当前 {visibleCourses.length} 门
            </Button></View>
            {!visibleCourses.length && <Text className='ranking-muted'>没有匹配的课程，请调整搜索词</Text>}
            {visibleCourses.map((c) => (
              <View key={c.course_key} className='ranking-course-edit-row'>
                <View className='ranking-course-edit-main'>
                  <Text>{c.course_name}</Text>
                  <Text className='ranking-muted'>
                    {c.course_code} {c.segment_label}
                  </Text>
                  <Select disabled={busy} label='计分类型' choices={(rules.course_types || []).map(t => [t.course_type || '', t.course_type || '类型待确认'])} value={courseOverrides.find(o => o.course_key === c.course_key)?.course_type ?? c.course_type} onChange={value => setCourseOverrides([...courseOverrides.filter(o => o.course_key !== c.course_key), { course_key: c.course_key, course_type: value }])} />
                </View>
                <Switch
                  disabled={busy}
                  checked={!excluded.includes(c.course_key || '')}
                  onChange={(e) =>
                    setExcluded(
                      e.detail.value
                        ? excluded.filter((k) => k !== c.course_key)
                        : [...excluded, c.course_key || ''],
                    )
                  }
                />
              </View>
            ))}
            <Text className='ranking-muted'>
              取消的课程对所有参评同学统一排除。
            </Text>
            <View className='ranking-panel-actions'>
            <Button
              className='ranking-action-primary'
              hoverClass='none'
              disabled={busy || !scopeReady || !options}
              onClick={() => {
                if (busy || !scopeReady || !options) return
                if (change({ ...rules, excluded_course_keys: excluded, type_overrides: courseOverrides })) setPanel('type')
              }}
            >
              保存当前类型的课程选择
            </Button>
            <Button className='ranking-action-link' hoverClass='none' onClick={leavePanel}>放弃修改</Button>
            </View>
          </View>
        ) : (
          <View className='ranking-card'>
            <KeyboardSafeInput
              placeholder='搜索学院或班级'
              value={majorQuery}
              onInput={e => {
                const value = e.detail.value
                setMajorQuery(value)
                setExpandedCollege(rankingClassTree(candidates, value, majorYear)[0]?.college || '')
              }}
            />
            <View className='ranking-year-filters'>
              {majorYears.map(year => <Button key={year.value || 'all'} hoverClass='none' disabled={busy} className={`ranking-filter ranking-year-filter${majorYear === year.value ? ' ranking-filter--active' : ''}`} onClick={() => {
                setMajorYear(year.value)
                setExpandedCollege(rankingClassTree(candidates, majorQuery, year.value)[0]?.college || '')
              }}
              >{year.label}</Button>)}
            </View>
            <Text className='ranking-muted'>可选择不同年级的班级。先展开学院，再选择班级，是否可选仍按修读课程校验。</Text>
            <Button hoverClass='none' disabled={busy} onClick={() => void saveMajor('')}>同学籍（不单独设置）{!majorSelection?.target_group_key ? ' · 当前选择' : ''}</Button>
            {majorLoading && <View className='ranking-major-skeleton' aria-label='正在加载班级'><View /><View /><View /><Text className='ranking-muted'>正在准备可选班级…</Text></View>}
            {!majorLoading && majorGroups.length === 0 && <Text className='ranking-muted'>{majorQuery.trim() || majorYear ? '没有匹配的学院或班级，请调整搜索词或年级' : candidates.length && !completeMajorGroups.length ? '班级信息暂未更新，请重新加载后再选择' : '暂无可选班级，请稍后重新加载'}</Text>}
            {majorGroups.map(({ college, classes }) => (
              <View key={college} className='ranking-college'>
                <Button hoverClass='none' className='ranking-college-toggle' disabled={busy} onClick={() => setExpandedCollege(expandedCollege === college ? '' : college)}>
                  <Text>{college}</Text><Text className='ranking-muted'>{classes.length} 个班级 · {expandedCollege === college ? '收起' : '展开'}</Text>
                </Button>
                {expandedCollege === college && <View className='ranking-class-branch'>{classes.map(c => (
                  <View key={c.group_key} className='ranking-class-node'>
                    <Button hoverClass='none' className={majorSelection?.target_group_key === c.group_key ? 'ranking-class-choice ranking-class-choice--selected' : 'ranking-class-choice'} disabled={!c.eligible || busy} onClick={() => void saveMajor(c.group_key || '')}>
                      {c.class_name}{majorSelection?.target_group_key === c.group_key ? ' · 当前选择' : ''}
                    </Button>
                    {!c.eligible && <Text className='ranking-muted'>{c.reason || '当前修读记录未满足该班级的选择条件'}</Text>}
                    {!!c.own_matching_courses?.length && <Text className='ranking-muted'>本人已匹配课程：{c.own_matching_courses.join('、')}</Text>}
                  </View>
                ))}</View>}
              </View>
            ))}
            <Button hoverClass='none' disabled={busy || majorLoading} onClick={() => { candidateCache.current = undefined; void openMajorPanel() }}>重新加载班级</Button>
            <Button hoverClass='none' disabled={busy} onClick={() => setPanel('main')}>返回设置</Button>
          </View>
        )}
      </View>
      {options && profile?.available && panel === 'main' && (
        <View className='ranking-footer'>
          <Text className='ranking-muted'>{periodDirty ? '统计范围有未确认的修改' : busy && result ? '上次结果仍可查看，正在更新' : '每次成功计算计1次'}</Text>
          <Button
            hoverClass='none'
            disabled={busy || !scopeReady || !!pendingPeriod || !!pendingProfileUpdate}
            loading={busy}
            onClick={() => periodDirty ? setExpandedSection('period') : void calculate()}
          >
            {periodDirty ? '先确认统计范围' : result
              ? '按最新数据重新计算'
              : '计算排名'}
          </Button>
        </View>
      )}
    </View>
  )
}
