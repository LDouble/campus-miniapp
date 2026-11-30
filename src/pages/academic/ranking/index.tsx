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
import { rankingClassTree } from './class-tree'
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
  const editorScope = useRef<{ courses?: string; view?: string }>()
  const majorRevision = useRef('0')
  const [mergeTarget, setMergeTarget] = useState('')
  const [courseOverrides, setCourseOverrides] = useState<NonNullable<Rules['type_overrides']>>([])
  const [courses, setCourses] = useState<Course[]>([])
  const [excluded, setExcluded] = useState<string[]>([])
  const [query, setQuery] = useState('')
  const [majorQuery, setMajorQuery] = useState('')
  const [expandedCollege, setExpandedCollege] = useState('')
  const [typeQuery, setTypeQuery] = useState('')
  const [majorSelection, setMajorSelection] = useState<Awaited<ReturnType<typeof rankingRepository.actualMajor>>['selection']>()
  const [candidates, setCandidates] = useState<Candidate[]>([])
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
    setTypeDraft(undefined)
    setCourses([])
    setExcluded([])
    setCourseOverrides([])
    setCandidates([])
    setMajorSelection(undefined)
    setExpandedCollege('')
    setMajorQuery('')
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
    setCourses([])
    setExcluded([])
    setCourseOverrides([])
    setCandidates([])
    setMajorSelection(undefined)
    setExpandedCollege('')
    setMajorQuery('')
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
    setBusy(false)
    setResult(undefined)
    setError('')
  }
  const saveRules = (key: string, next: Rules, confirmMapping = false) => {
    if (!key || mappingDraft.current?.pending && !confirmMapping) return
    try {
      Taro.setStorageSync(key, { mapping_version: mappingDraft.current?.version || '', rules: next } satisfies RankingDraft)
    } catch { throw new Error('设置未保存，请检查设备存储空间后重试') }
  }
  const change = (next: Rules) => {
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
  ) => {
    if (identityMismatch.current) return false
    if (!pageSessionCurrent()) return false
    const request = ++serial.current
    const identity = getCredentialRevision()
    pendingLoad.current = { scope: nextScope, period, reset }
    setOptions(undefined)
    setCourseConfirmation(undefined)
    setResult(undefined)
    setBusy(true)
    setError('')
    setProfileIncomplete(false)
    setTrainingNotEligible(false)
    setPendingProfileUpdate(undefined)
    try {
      const own = await rankingRepository.profile(() => currentRequest(request, identity))
      if (!currentRequest(request, identity)) return false
      const credential = loadAcademicCredential(getActiveAcademicUserId())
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
      const key = draftKey(nextScope)
      const stored = key ? readRankingDraft(Taro.getStorageSync<unknown>(key)) : undefined
      const saved = reset ? stored?.rules : undefined
      if (reset && saved?.schema_version === 1 && key) legacyDrafts.current.add(key)
      const requestedPeriod = period ?? (reset ? saved?.period : rules.period)
      const selectedPeriod = sanitizeRankingPeriod(requestedPeriod, own.education_level)
      const removedPeriods = (requestedPeriod?.term_codes?.length || 0) > (selectedPeriod?.term_codes?.length || 0) ||
        (requestedPeriod?.academic_years?.length || 0) > (selectedPeriod?.academic_years?.length || 0)
      const stable = await readStableRankingScope(
        rankingRepository, nextScope, selectedPeriod, own.education_level,
        (data, effectivePeriod) => reset ? restoreRankingRules(saved, incompletePeriod(effectivePeriod) ? { ...data, course_types: undefined } : data, initialRules) : rules,
        () => currentRequest(request, identity),
      )
      const { options: data, period: effectivePeriod, previous, keys } = stable
      const actual = nextScope === 'actual_major' ? await rankingRepository.actualMajor(() => currentRequest(request, identity)) : undefined
      const unfinished = incompletePeriod(effectivePeriod)
      if (unfinished) {
        if (!currentRequest(request, identity)) return false
        setOptions(data)
        setPendingPeriod(effectivePeriod)
        setRules(previous)
        setMajorSelection(actual?.selection)
        majorRevision.current = String(actual?.selection?.revision || 0)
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
      setMajorSelection(actual?.selection)
      majorRevision.current = String(actual?.selection?.revision || 0)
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
      if (currentRequest(request, identity)) setBusy(false)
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
      setTypeDraft(undefined)
      setCourses([])
      setExcluded([])
      setCourseOverrides([])
      setPanel('main')
      setCandidates([])
      setMajorSelection(undefined)
      setExpandedCollege('')
      setMajorQuery('')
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
      void load(scope, rules.period)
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
    // 已提交的计算继续使用原请求。其余页面读取仍在隐藏时失效。
    if (activeCalculation.current !== serial.current) serial.current++
  })
  useUnload(() => {
    alive.current = false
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
      setPanel('main')
      setPendingPeriod(undefined)
      invalidate()
      await load(scope, undefined, true)
    } catch (e) {
      if (!currentRequest(request, identity)) return
      const refreshed = await Promise.all([rankingRepository.actualMajor(() => currentRequest(request, identity)), rankingRepository.candidates(() => currentRequest(request, identity))]).catch(() => null)
      if (!currentRequest(request, identity)) return
      if (refreshed) {
        majorRevision.current = String(refreshed[0].selection?.revision || 0)
        setMajorSelection(refreshed[0].selection)
        setCandidates(refreshed[1].candidates || [])
      }
      setError(`${message(e)}，请确认最新选择后重试`)
    } finally { if (currentRequest(request, identity)) setBusy(false) }
  }
  const openMajorPanel = async () => {
    if (busy || !pageSessionCurrent()) return
    const identity = getCredentialRevision()
    const request = ++serial.current
    setBusy(true)
    setError('')
    try {
      const [data, current] = await Promise.all([rankingRepository.candidates(() => currentRequest(request, identity)), rankingRepository.actualMajor(() => currentRequest(request, identity))])
      if (!currentRequest(request, identity)) return
      const next = data.candidates || []
      majorRevision.current = String(current.selection?.revision || 0)
      setMajorSelection(current.selection)
      setCandidates(next)
      setMajorQuery('')
      setExpandedCollege(next.find(c => c.group_key === current.selection?.target_group_key)?.college?.trim() || '')
      setPanel('major')
    } catch (e) {
      if (currentRequest(request, identity)) setError(message(e))
    } finally { if (currentRequest(request, identity)) setBusy(false) }
  }
  const majorGroups = rankingClassTree(candidates, majorQuery)
  const completeMajorGroups = rankingClassTree(candidates)
  const updateType = (key: keyof TypeRule, value: string | number | boolean) =>
    setTypeDraft((d) => d && { ...d, [key]: value === '' && (key === 'credit_limit' || key === 'contribution_limit') ? undefined : value })
  const mergedSources = new Set((rules.type_merges || []).flatMap(m => m.source_types || []))
  const effectiveTypes = effectiveTypeRules(rules)
  const calculate = async () => {
    if (busy || !options || activeCalculation.current !== undefined || !pageSessionCurrent()) return
    if (pendingProfileUpdate) { setError('学籍已更新，请先刷新排名设置后重新计算'); return }
    if (pendingPeriod) { setError(pendingPeriod.mode === 'academic_years' ? '请选择学年' : '请选择学期'); return }
    const types = effectiveTypes
    if (!types.some((t) => t.enabled)) {
      setError('请至少保留一个参与类型')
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
      if (ownsCalculation()) setResult(data)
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
  const openCourses = async () => {
    if (!typeDraft || !pageSessionCurrent()) return
    setBusy(true)
    setError('')
    const identity = getCredentialRevision()
    const request = ++serial.current
    try {
      const data = await rankingRepository.courses(
        scope,
        rules.period,
        typeDraft.course_type || '',
        () => currentRequest(request, identity),
      )
      if (
        alive.current &&
        identity === getCredentialRevision() &&
        request === serial.current
      ) {
        if (!data.versions?.view_version || data.versions.view_version !== options?.versions?.view_version) {
          setError('课程范围已变化，请保存或放弃本页修改后重新加载')
          return
        }
        setCourses(data.courses || []); setCourseOverrides(rules.type_overrides || [])
        setExcluded(rules.excluded_course_keys || [])
        setQuery('')
        setPanel('courses')
      }
    } catch (e) {
      if (currentRequest(request, identity)) setError(message(e))
    } finally {
      if (currentRequest(request, identity)) setBusy(false)
    }
  }
  const visibleCourses = courses.filter((c) =>
    `${c.course_name} ${c.course_code}`.includes(query),
  )
  const displayPeriod = pendingPeriod || rules.period
  const applyPeriod = (period: Rules['period']) => {
    invalidate()
    const selection = selectRankingPeriod(rules, period)
    setPendingPeriod(selection.pending)
    if (selection.pending) return
    if (change(selection.rules)) void load(scope, period)
  }

  return (
    <View className='ranking-page'>
      <CustomNavbar title='我的排名' showBack onBack={goBack} />
      <View className='ranking-content'>
        {error && !trainingNotEligible && !identityRequiresVerification && (
          <View className='ranking-notice'>
            <Text>{error}</Text>
            <Button hoverClass='none' disabled={busy} onClick={() => void reloadSettings()}>
              重新加载
            </Button>
          </View>
        )}
        {!options && !profile ? (
          <View className='ranking-card'>
            <Text>{identityRequiresVerification ? '教务身份已变化，请重新验证绑定' : busy ? '正在获取排名设置…' : '获取学籍后即可设置排名'}</Text>
            <Button
              hoverClass='none'
              onClick={() =>
                Taro.navigateTo({ url: '/pages/academic-verification/index' })
              }
            >
              查看教务绑定
            </Button>
          </View>
        ) : !options || !profile?.available ? (
          <View className='ranking-card'>
            <Text>{trainingNotEligible ? '进修生硕士不参与本项排名' : profileIncomplete ? '学籍资料不完整，请更新学籍信息后重试' : profile?.available ? '排名设置暂不可用，请重新加载' : '还没有当前身份的学籍信息'}</Text>
            {trainingNotEligible ? null : profile?.available && !profileIncomplete ? (
              <Button hoverClass='none' disabled={busy} onClick={() => void reloadSettings()}>重新加载排名设置</Button>
            ) : (
              <Button hoverClass='none' disabled={busy || !!profileTask} onClick={refreshProfile}>
                {profileTask ? '学籍获取中…' : profile?.available ? '更新学籍信息' : '获取学籍信息'}
              </Button>
            )}
          </View>
        ) : panel === 'main' ? (
          <>
            <View className='ranking-card'>
              <Text className='ranking-title'>和谁比</Text>
              <Text>{options.population?.label}</Text>
              {pendingProfileUpdate && <View className='ranking-notice'><Text>学籍已更新。本次结果基于计算时的学籍，可刷新排名设置后重新计算。</Text><Button hoverClass='none' disabled={busy} onClick={() => void reloadSettings()}>刷新排名设置</Button></View>}
              <Text className='ranking-muted'>
                学籍更新于 {profile?.observed_at || '时间待确认'}
              </Text>
              <Button hoverClass='none' disabled={busy || !!profileTask} onClick={refreshProfile}>{profileTask ? '学籍获取中…' : '更新学籍信息'}</Button>
              <Select
                disabled={busy}
                label='排名方式'
                value={scope}
                choices={
                  profile?.education_level === 'undergraduate'
                    ? [
                        ['enrollment', '按学籍排名'],
                        ['actual_major', '按实际修读排名'],
                      ]
                    : [['enrollment', '按学籍排名']]
                }
                onChange={(v) => {
                  setScope(v)
                  setPendingPeriod(undefined)
                  invalidate()
                  void load(v, undefined, true)
                }}
              />
              {scope === 'actual_major' && majorSelection?.target_group_key && (
                <Text className='ranking-muted'>实际修读班级：{majorSelection.target_label || '已保存班级'}{majorSelection.effective ? '' : ` · ${majorSelection.reason || '当前未生效，使用学籍人群'}`}</Text>
              )}
              {scope === 'actual_major' && (
                <Button
                  hoverClass='none'
                  disabled={busy}
                  onClick={openMajorPanel}
                >
                  修改修读班级
                </Button>
              )}
            </View>
            <View className='ranking-card'>
              <Text className='ranking-title'>算哪些学期</Text>
              <Select
                disabled={busy}
                label='统计范围'
                value={displayPeriod?.mode}
                choices={[
                  ['terms', '按学期'],
                  ['academic_years', '按学年'],
                  ['since_enrollment', '入学以来'],
                ]}
                onChange={(v) =>
                  v !== displayPeriod?.mode && applyPeriod({ mode: v, term_codes: [], academic_years: [] })
                }
              />
              {(displayPeriod?.mode === 'academic_years'
                ? rankingAcademicYears(options, profile?.education_level || '').map(y => ({ value: y, label: y }))
                : displayPeriod?.mode === 'terms'
                  ? (options.terms || []).filter(t => validSpecificTerm(t.term_code || '', profile?.education_level || '')).map(t => ({
                      value: t.term_code || '',
                      label: `${t.label}${t.own_has_grades ? ' · 本人有成绩' : ''}`,
                    }))
                  : []
              ).map((t) => {
                const selected =
                  (displayPeriod?.mode === 'academic_years'
                    ? displayPeriod.academic_years
                    : displayPeriod?.term_codes) || []
                return (
                  <View className='ranking-row' key={t.value}>
                    <Text>{t.label}</Text>
                    <Switch
                      disabled={busy}
                      checked={selected.includes(t.value)}
                      onChange={(e) =>
                        applyPeriod({
                          ...displayPeriod,
                          [displayPeriod?.mode === 'academic_years'
                            ? 'academic_years'
                            : 'term_codes']: e.detail.value
                            ? [...selected, t.value]
                            : selected.filter((v) => v !== t.value),
                        })
                      }
                    />
                  </View>
                )
              })}
              {pendingPeriod && <Text className='ranking-muted'>{pendingPeriod.mode === 'academic_years' ? '请选择学年' : '请选择学期'}，选定范围后再核对课程设置</Text>}
            </View>
            {!pendingPeriod && <>
            <View className='ranking-card'>
              {mappingNotice && <Text className='ranking-muted'>{mappingNotice}</Text>}
              <Text className='ranking-title'>哪些课程参与</Text><KeyboardSafeInput placeholder='搜索可见课程类型' value={typeQuery} onInput={e => setTypeQuery(e.detail.value)} />
              <Text className='ranking-muted'>
                {options.visibility_notice || '列表仅展示可单独设置的课程'}
              </Text>
              {(rules.course_types || []).filter(t => (t.course_type || '类型待确认').includes(typeQuery)).map((t) => (
                <View
                  className='ranking-row'
                  key={t.course_type}
                  onClick={() => {
                    if (busy) return
                    editorScope.current = { courses: options.visible_courses_version, view: options.versions?.view_version }
                    setTypeDraft({ ...t }); setMergeTarget(rules.type_merges?.find(m => m.source_types?.includes(t.course_type || ''))?.target_type || ''); setQuery('')
                    setPanel('type')
                  }}
                >
                  <Text>{t.course_type || '类型待确认'}</Text>
                  <Text>
                    {mergedSources.has(t.course_type || '') ? `合并至 ${resolvedType(rules.type_merges, t.course_type || '') || '类型待确认'}` : t.enabled
                      ? t.selection === 'highest'
                        ? '高分优先'
                        : t.selection === 'earliest'
                          ? '先修优先'
                          : '全部计入'
                      : '已排除'}{' '}
                    ›
                  </Text>
                </View>
              ))}
            </View>
            <View className='ranking-card'>
              <Select
                disabled={busy}
                label='总分怎么算'
                value={rules.aggregation}
                choices={[
                  ['combined', '所有课程一起算'],
                  ['by_type', '按课程类型分配权重'],
                ]}
                onChange={(v) => change({ ...rules, aggregation: v })}
              />
              {rules.aggregation === 'by_type' && <>
                <Button hoverClass='none' disabled={busy || !effectiveTypes.some(type => type.enabled)} onClick={() => { if (!busy) change(distributeRankingTypeWeights(rules)) }}>平均分配</Button>
                <Text className='ranking-muted'>仅分给已启用的合并后类型，合计 100%。</Text>
                {!effectiveTypes.some(type => type.enabled) && <Text className='ranking-muted'>请先启用至少一个参与类型，再平均分配权重。</Text>}
              </>}
              {rankingTypeWeightError(rules) && <Text className='ranking-muted'>{rankingTypeWeightError(rules)}</Text>}
              <Select
                disabled={busy}
                label='多次考试怎么算'
                value={rules.attempts?.preset}
                choices={attemptChoices.filter(
                  (c) =>
                    options.available_attempt_presets?.includes(c[0]) ||
                    c[0] === 'current',
                )}
                onChange={(v) =>
                  change({
                    ...rules,
                    attempts: selectAttemptPreset(rules.attempts, v),
                  })
                }
              />
              {rules.attempts?.preset === 'custom' && (
                <>
                  <Select
                    disabled={busy}
                    label='补考'
                    value={rules.attempts.makeup}
                    choices={[
                      ['original', '保留原考'],
                      ['actual', '补考实际分'],
                      ['pass_line', '补考通过按及格线'],
                    ]}
                    onChange={(v) =>
                      change({
                        ...rules,
                        attempts: { ...rules.attempts, makeup: v },
                      })
                    }
                  />
                  <Select
                    disabled={busy}
                    label='重修'
                    value={rules.attempts.retake}
                    choices={[
                      ['first', '首次'],
                      ['latest', '最近'],
                      ['highest', '最高'],
                      ['average', '各次平均'],
                    ]}
                    onChange={(v) =>
                      change({
                        ...rules,
                        attempts: { ...rules.attempts, retake: v },
                      })
                    }
                  />
                  <Select
                    disabled={busy}
                    label='刷分'
                    value={rules.attempts.improvement}
                    choices={[
                      ['ignore', '不算'],
                      ['latest', '最近'],
                      ['highest', '最高'],
                      ['average', '首次通过与刷分平均'],
                    ]}
                    onChange={(v) =>
                      change({
                        ...rules,
                        attempts: { ...rules.attempts, improvement: v },
                      })
                    }
                  />
                </>
              )}
              <Button hoverClass='none' onClick={() => setAdvanced(!advanced)}>更多设置</Button>
              {advanced && (
                <>
                  <Select
                    disabled={busy}
                    label='平均方式'
                    value={rules.weighting}
                    choices={[
                      ['credit', '按学分加权'],
                      ['equal', '每门课一样重要'],
                    ]}
                    onChange={(v) => change({ ...rules, weighting: v })}
                  />
                  <Select
                    disabled={busy}
                    label='五级制'
                    value={rules.grade_levels}
                    choices={[
                      ['convert', '按小程序规则换算'],
                      ['ignore', '不计入'],
                    ]}
                    onChange={(v) => change({ ...rules, grade_levels: v })}
                  />
                  <Select
                    disabled={busy}
                    label='二级制'
                    value={rules.binary_grades}
                    choices={[
                      ['ignore', '不计入'],
                      ['convert', '通过 85 分，不通过 0 分'],
                    ]}
                    onChange={(v) => change({ ...rules, binary_grades: v })}
                  />
                  <Select
                    disabled={busy}
                    label='免修成绩'
                    value={rules.exemption}
                    choices={exemptionChoices}
                    onChange={(v) => change({ ...rules, exemption: v })}
                  />
                  <Text className='ranking-muted'>
                    取最高分时，参照人数不足的免修课不计入。
                  </Text>
                </>
              )}
            </View>
            {result && (
              <View className='ranking-card'>
                <Text className='ranking-title'>
                  {result.outcome === 'ranked'
                    ? `按本次规则，第 ${result.rank} / ${result.participants} 名`
                    : result.reason || outcomeMessages[result.outcome || ''] || '当前数据不足以展示名次'}
                </Text>
                <Text>本人总分 {displayRankingScore(result.outcome === 'not_eligible' ? undefined : result.total_score, '暂无法计算')}</Text>
                {(result.courses || []).some(c => c.reason?.includes('待核对')) && (
                  <Text className='ranking-muted'>待核对课程暂未计入本次计算，请查看下方明细</Text>
                )}
                <Text className='ranking-muted'>
                  已采集且符合本次规则的样本 · 试算
                </Text>
                <Text className='ranking-muted'>
                  数据截止 {result.data_cutoff || '待确认'}
                </Text>
                {(result.courses || []).map((c, i) => (
                  <View className='ranking-course' key={`${c.course_key}-${i}`}>
                    <Text>
                      {c.course_name} · {c.term_code}
                    </Text>
                    <Text>
                      {c.original_score || '原成绩待确认'} → {displayRankingScore(c.included ? c.adopted_score : undefined, c.included ? '暂无法计算' : '未采用')} ·{' '}
                      原 {c.original_credit || '未知'} 学分，计入 {c.counted_credit || '—'} 学分
                    </Text>
                    <Text className='ranking-muted'>
                      {c.reason} · 原始类别 {c.original_category || '待确认'} · 原始类型 {c.original_type || '待确认'}
                    </Text>
                    <Text className='ranking-muted'>
                      计分类型 {c.counted_type || '待确认'}{c.type_basis ? ` · ${c.type_basis}` : ''} · 贡献 {displayCourseContribution(result, c)}
                    </Text>
                    <Text className='ranking-muted'>
                      {(c.attempt_evidence || []).join('；')}
                    </Text>
                  </View>
                ))}
              </View>
            )}
            </>}
          </>
        ) : panel === 'type' && typeDraft ? (
          <View className='ranking-card'>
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
              <KeyboardSafeInput
                type='digit'
                placeholder='类型权重（%）'
                value={typeDraft.weight}
                onInput={(e) => updateType('weight', e.detail.value)}
              />
            )}
            <Text className='ranking-muted'>更多限制（留空表示不设）</Text>
            <KeyboardSafeInput type='number' placeholder='至少有几门有效课程' value={typeDraft.min_courses?.toString() || ''} onInput={e => setTypeDraft(d => d && ({...d, min_courses: e.detail.value ? Number(e.detail.value) : undefined}))} />
            {typeDraft.selection !== 'all' && <KeyboardSafeInput type='number' placeholder='最多计几门课程' value={typeDraft.max_courses?.toString() || ''} onInput={e => setTypeDraft(d => d && ({...d, max_courses: e.detail.value ? Number(e.detail.value) : undefined}))} />}
            {rules.aggregation === 'by_type' && <KeyboardSafeInput type='digit' placeholder='该类型最多贡献多少分' value={typeDraft.contribution_limit || ''} onInput={e => updateType('contribution_limit', e.detail.value)} />}
            </>}
            <Button hoverClass='none' onClick={openCourses} disabled={busy}>
              选择课程
            </Button>
            <Button
              hoverClass='none'
              disabled={busy || !options}
              onClick={() => {
                if (busy || !options) return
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
            <Button hoverClass='none' onClick={leavePanel}>放弃修改</Button>
          </View>
        ) : panel === 'courses' ? (
          <View className='ranking-card'>
            <KeyboardSafeInput
              placeholder='搜索课程名称或代码'
              value={query}
              onInput={(e) => setQuery(e.detail.value)}
            />
            <Button
              hoverClass='none'
              onClick={() =>
                setExcluded(
                  excluded.filter(
                    (k) => !visibleCourses.some((c) => c.course_key === k),
                  ),
                )
              }
            >
              选中搜索结果
            </Button>
            <Button
              hoverClass='none'
              onClick={() =>
                setExcluded([
                  ...new Set([
                    ...excluded,
                    ...visibleCourses.map((c) => c.course_key || ''),
                  ]),
                ])
              }
            >
              取消搜索结果
            </Button>
            {visibleCourses.map((c) => (
              <View key={c.course_key} className='ranking-row'>
                <View>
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
            <Text>
              已选{' '}
              {
                courses.filter((c) => !excluded.includes(c.course_key || ''))
                  .length
              }
              /{courses.length} 门可见课程
            </Text>
            <Text className='ranking-muted'>
              取消的课程对所有参评同学统一排除。
            </Text>
            <Button
              hoverClass='none'
              disabled={busy || !options}
              onClick={() => {
                if (busy || !options) return
                if (change({ ...rules, excluded_course_keys: excluded, type_overrides: courseOverrides })) setPanel('type')
              }}
            >
              保存课程选择
            </Button>
            <Button hoverClass='none' onClick={leavePanel}>放弃修改</Button>
          </View>
        ) : (
          <View className='ranking-card'>
            <KeyboardSafeInput
              placeholder='搜索学院或班级'
              value={majorQuery}
              onInput={e => {
                const value = e.detail.value
                setMajorQuery(value)
                setExpandedCollege(rankingClassTree(candidates, value)[0]?.college || '')
              }}
            />
            <Text className='ranking-muted'>先展开学院，再选择实际修读班级。是否可选仍按修读课程校验。</Text>
            <Button hoverClass='none' disabled={busy} onClick={() => void saveMajor('')}>同学籍（不单独设置）{!majorSelection?.target_group_key ? ' · 当前选择' : ''}</Button>
            {majorGroups.length === 0 && <Text className='ranking-muted'>{majorQuery.trim() ? '没有匹配的学院或班级，请调整搜索词' : candidates.length && !completeMajorGroups.length ? '班级信息暂未更新，请重新加载后再选择' : '暂无可选班级，请稍后重新加载'}</Text>}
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
            <Button hoverClass='none' disabled={busy} onClick={openMajorPanel}>重新加载班级</Button>
            <Button hoverClass='none' disabled={busy} onClick={() => setPanel('main')}>返回设置</Button>
          </View>
        )}
      </View>
      {options && profile?.available && panel === 'main' && (
        <View className='ranking-footer'>
          <Text className='ranking-muted'>每次成功计算计1次</Text>
          <Button
            hoverClass='none'
            disabled={busy || !!pendingPeriod || !!pendingProfileUpdate}
            loading={busy}
            onClick={() => {
              setResult(undefined)
              void calculate()
            }}
          >
            {result
              ? '按最新数据重新计算'
              : '计算排名'}
          </Button>
        </View>
      )}
    </View>
  )
}
