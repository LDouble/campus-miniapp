import { strict as assert } from 'node:assert'
import { rankingCoursesScopeKey, needsCoursesConfirmation } from '../src/pages/academic/ranking/confirmation'
import { readStableRankingScope } from '../src/pages/academic/ranking/scope'
import { readRankingDraft, rankingMappingNotice, reconcileRankingTypes, restoreRankingRules, reconcileRankingScope, selectAttemptPreset, latestOwnPeriod, resolvedType, flattenTypeMerges, restoreProfileTask, hasCourseLimit, effectiveTypeRules, validSpecificTerm, rankingAcademicYears, selectRankingPeriod, displayRankingScore, displayCourseContribution, sanitizeRankingPeriod, sameStudentProfile, sameStudentIdentity, rankingTypeWeightError, distributeRankingTypeWeights } from '../src/pages/academic/ranking/draft'
import type { Options, Rules } from '../src/pages/academic/ranking/repository'

const defaults: Rules = { schema_version: 1, period: { mode: 'since_enrollment' }, course_types: [{ course_type: '', enabled: false, selection: 'all', boundary: 'partial' }] }
const options: Options = { course_types: [{ default_enabled: false }, { course_type: '公共课', default_enabled: true }], defaults }
// 省略空字段与空字符串同义，用户曾明确打开的草稿继续可见、可修改。
const old: Rules = { ...defaults, course_types: [{ course_type: '', enabled: true, selection: 'all', boundary: 'partial' }] }
const restored = restoreRankingRules(old, options, defaults)
assert.equal(restored.course_types?.[0].course_type, '')
assert.equal(restored.course_types?.[0].enabled, true)
assert.equal(restored.course_types?.[1].enabled, true)
assert.equal(restoreRankingRules(undefined, options, defaults).course_types?.[0].enabled, false)
assert.equal(reconcileRankingTypes([{ enabled: false }], [{ course_type: '', default_enabled: false }])[0].enabled, false)
assert.equal(old.course_types?.length, 1)
console.log('成绩排名空类型的默认规则、历史草稿恢复和显式选择检查通过')

const narrowedOptions: Options = { course_types: [{ course_type: '公共课', default_enabled: true }, { course_type: '专业课', default_enabled: true }] }
const narrowed = reconcileRankingScope({
  ...defaults,
  excluded_course_keys: ['valid-course', 'old-term-course', 'hidden-course'],
  type_overrides: [{ course_key: 'valid-course', course_type: '专业课' }, { course_key: 'hidden-course', course_type: '专业课' }, { course_key: 'valid-course', course_type: '旧类型' }],
  type_merges: [{ source_types: ['公共课', '旧类型'], target_type: '专业课' }, { source_types: ['专业课'], target_type: '旧类型' }],
}, narrowedOptions, ['valid-course'])
assert.deepEqual(narrowed.excluded_course_keys, ['valid-course'])
assert.deepEqual(narrowed.type_overrides, [{ course_key: 'valid-course', course_type: '专业课' }])
assert.deepEqual(narrowed.type_merges, [{ source_types: ['公共课'], target_type: '专业课' }])
assert.deepEqual(selectAttemptPreset({ preset: 'current' }, 'custom'), {
  preset: 'custom', makeup: 'original', retake: 'first', improvement: 'ignore', multiple_makeups: 'latest',
})
assert.equal(selectAttemptPreset({ preset: 'first', makeup: 'actual', multiple_makeups: 'highest' }, 'custom')?.multiple_makeups, 'latest')
const legacyMakeupRules: Rules = { ...defaults, attempts: { preset: 'custom', makeup: 'actual', retake: 'average', improvement: 'highest', multiple_makeups: 'highest' } }
assert.deepEqual(restoreRankingRules(legacyMakeupRules, options, defaults).attempts, { ...legacyMakeupRules.attempts, multiple_makeups: 'latest' })
assert.equal(legacyMakeupRules.attempts?.multiple_makeups, 'highest')
assert.equal(selectAttemptPreset(legacyMakeupRules.attempts, 'current')?.multiple_makeups, 'latest')
assert.equal(restoreRankingRules({ ...legacyMakeupRules, attempts: { preset: 'highest', multiple_makeups: 'highest' } }, options, defaults).attempts?.multiple_makeups, 'latest')
console.log('切换可见范围后保留有效设置、清理失效单课和类型关系，以及自定义默认值检查通过')

assert.equal(selectAttemptPreset({ preset: 'current', makeup: '', retake: '', improvement: '', multiple_makeups: '' }, 'custom')?.multiple_makeups, 'latest')
assert.equal(selectAttemptPreset({ preset: 'current', makeup: '', retake: '', improvement: '', multiple_makeups: '' }, 'custom')?.makeup, 'original')

assert.equal(restoreRankingRules({ ...defaults, attempts: { preset: 'custom', makeup: '', multiple_makeups: '' } }, options, defaults).attempts?.multiple_makeups, 'latest')

const recentDefaults: Options = { ...options, defaults: { ...defaults, period: { mode: 'terms', term_codes: ['2025-2026-3'] } } }
assert.deepEqual(restoreRankingRules(null, recentDefaults, defaults).period, { mode: 'terms', term_codes: ['2025-2026-3'] })
assert.deepEqual(restoreRankingRules({ ...defaults, period: { mode: 'terms', term_codes: [] } }, recentDefaults, defaults).period, { mode: 'terms', term_codes: [] })

const semesterOptions: Options = { terms: [
  { term_code: '2024-2025-2', own_has_grades: true },
  { term_code: '2025-2026-1', own_has_grades: true },
  { term_code: '2025-2026-None', own_has_grades: true },
  { term_code: '2026-2027-3', own_has_grades: false },
  { term_code: '2028-2030-3', own_has_grades: true },
] }
assert.deepEqual(latestOwnPeriod(semesterOptions, 'undergraduate')?.term_codes, ['2025-2026-1'])
assert.deepEqual(latestOwnPeriod(semesterOptions, 'graduate')?.term_codes, ['2024-2025-2'])
assert.deepEqual(latestOwnPeriod({ terms: [] }, 'undergraduate')?.term_codes, [])

const chain = [{ source_types: ['A'], target_type: 'B' }, { source_types: ['B'], target_type: 'C' }]
assert.equal(resolvedType(chain, 'A'), 'C')
assert.deepEqual(flattenTypeMerges(chain), [{ source_types: ['A'], target_type: 'C' }, { source_types: ['B'], target_type: 'C' }])
assert.equal(resolvedType([{ source_types: ['A'], target_type: 'B' }, { source_types: ['B'], target_type: 'A' }], 'A'), undefined)
assert.deepEqual(flattenTypeMerges([{ source_types: ['A'], target_type: 'B' }, { source_types: ['B'], target_type: 'A' }]), [])
const mergedRules = { ...defaults, type_merges: [{ source_types: ['A'], target_type: 'B' }], course_types: [{ course_type: 'A', enabled: true, weight: '50' }, { course_type: 'B', enabled: true, weight: '50' }] }
assert.deepEqual(effectiveTypeRules(mergedRules), [{ course_type: 'B', enabled: true, weight: '50' }])
assert.equal(mergedRules.course_types[0].weight, '50')
assert.equal(hasCourseLimit({ max_courses: 2 }), true)
assert.equal(hasCourseLimit({ credit_limit: '', max_courses: 2 }), true)
assert.equal(hasCourseLimit({ credit_limit: '2.5' }), true)
assert.equal(hasCourseLimit({ max_courses: 0 }), false)
assert.equal(hasCourseLimit({ max_courses: 1.5 }), false)
const persisted = { id: 'pending-task', user: 12, identityScopeToken: 'stable-binding', revision: 8 }
assert.equal(restoreProfileTask(persisted, 12, 'stable-binding')?.id, 'pending-task')
assert.equal(restoreProfileTask({ ...persisted, revision: 0 }, 12, 'stable-binding')?.id, 'pending-task')
assert.equal(restoreProfileTask(persisted, 13, 'stable-binding'), undefined)
assert.equal(restoreProfileTask(persisted, 12, 'new-binding'), undefined)
assert.equal(restoreProfileTask({ id: 'old-unscoped-task', revision: 0 }, 12, 'stable-binding'), undefined)
const pendingCreation = { creationKey: 'ranking-profile:create-once', user: 12, identityScopeToken: 'stable-binding' }
assert.equal(restoreProfileTask(pendingCreation, 12, 'stable-binding')?.creationKey, pendingCreation.creationKey)
assert.equal(restoreProfileTask(pendingCreation, 13, 'stable-binding'), undefined)
assert.equal(restoreProfileTask(pendingCreation, 12, 'other-binding'), undefined)
assert.equal(restoreProfileTask({ ...pendingCreation, creationKey: '' }, 12, 'stable-binding'), undefined)
assert.equal(restoreProfileTask({ ...pendingCreation, creationKey: 'a'.repeat(129) }, 12, 'stable-binding'), undefined)
console.log('合并终点配置、链与环、仅门数限额、同身份任务跨进程恢复与换绑隔离检查通过')

const confirmedRules: Rules = { ...defaults, period: { mode: 'terms', term_codes: ['2025-2026-3'] }, aggregation: 'by_type', course_types: [{ course_type: '专业课', enabled: true, weight: '100', selection: 'highest', credit_limit: '10' }], excluded_course_keys: ['CONFIRMED-EXCLUDED'], type_overrides: [{course_key:'CONFIRMED-EXCLUDED',course_type:'专业课'}] }
const stagingYear = selectRankingPeriod(confirmedRules, { mode: 'academic_years', academic_years: [] })
assert.equal(stagingYear.rules, confirmedRules)
assert.equal(stagingYear.pending?.mode, 'academic_years')
assert.deepEqual(stagingYear.rules.excluded_course_keys, ['CONFIRMED-EXCLUDED'])
const readyYear = selectRankingPeriod(stagingYear.rules, { mode: 'academic_years', academic_years: ['2025-2026'] })
assert.equal(readyYear.pending, undefined)
assert.equal(readyYear.rules.course_types?.[0].weight, '100')
assert.equal(readyYear.rules.course_types?.[0].credit_limit, '10')
assert.deepEqual(readyYear.rules.period?.academic_years, ['2025-2026'])
assert.deepEqual(selectRankingPeriod(confirmedRules, {mode:'terms',term_codes:[]}).rules.period?.term_codes, ['2025-2026-3'])
assert.deepEqual(rankingAcademicYears({terms:[{term_code:'2022-2023-None'},{term_code:'2023-2024-1'},{term_code:'2024-2025-2'},{term_code:'2028-2030-None'}]},'graduate'),['2022-2023','2024-2025'])
assert.equal(validSpecificTerm('2022-2023-None', 'graduate'), false)
assert.equal(validSpecificTerm('2023-2024-1', 'graduate'), false)
assert.equal(validSpecificTerm('2023-2024-1', 'undergraduate'), true)
assert.equal(displayRankingScore('0.00','暂无法计算'),'0.00')
assert.equal(displayRankingScore('', '暂无法计算'),'暂无法计算')
assert.equal(displayRankingScore(undefined, '未采用'),'未采用')
assert.equal(displayRankingScore(null, '未采用'),'未采用')
console.log('未确认范围保留已确认规则、合法具体学期与未知序号年度、有效零分和缺失分数展示检查通过')

assert.equal(displayCourseContribution({outcome:'not_eligible',total_score:'80.00'}, {included:true,contribution:'50.00'}), '—')
assert.equal(displayCourseContribution({outcome:'not_eligible',total_score:'0.00'}, {included:false,contribution:'0.00'}), '—')
assert.equal(displayCourseContribution({outcome:'ranked',total_score:'80.00'}, {included:false,contribution:'50.00'}), '—')
assert.equal(displayCourseContribution({outcome:'ranked',total_score:''}, {included:true,contribution:'50.00'}), '—')
assert.equal(displayCourseContribution({outcome:'ranked',total_score:'0.00'}, {included:true,contribution:'0.00'}), '0.00')
assert.equal(displayCourseContribution({outcome:'insufficient_participants',total_score:'0.00'}, {included:true,contribution:'0.00'}), '0.00')
console.log('旧回执无贡献基准的正贡献和零占位均隐藏，真实有效零贡献保留')

const legacyTermPeriod: Rules['period'] = {mode:'terms',term_codes:['2024-2025-None','2024-2025-1','2024-2025-3','2028-2030-3','2024-2025-9','bad']}
assert.deepEqual(sanitizeRankingPeriod(legacyTermPeriod,'graduate')?.term_codes,['2024-2025-3'])
assert.deepEqual(sanitizeRankingPeriod(legacyTermPeriod,'undergraduate')?.term_codes,['2024-2025-1','2024-2025-3'])
assert.equal(legacyTermPeriod.term_codes?.length,6)
const invalidLegacyPeriod = sanitizeRankingPeriod({mode:'terms',term_codes:['2024-2025-None','2024-2025-1']},'graduate')
const pendingLegacy = selectRankingPeriod(confirmedRules, invalidLegacyPeriod)
assert.equal(pendingLegacy.rules,confirmedRules)
assert.deepEqual(pendingLegacy.rules.excluded_course_keys,['CONFIRMED-EXCLUDED'])
assert.deepEqual(pendingLegacy.pending?.term_codes,[])
assert.deepEqual(sanitizeRankingPeriod({mode:'academic_years',academic_years:['2022-2023','2024-2026','bad']},'graduate')?.academic_years,['2022-2023'])
console.log('历史草稿非法具体期与年段过滤，未确认范围保留课程配置检查通过')

async function testStableRankingScope() {
  const savedScope: Rules = { ...defaults, excluded_course_keys: ['X'], course_types: [{course_type:'A',enabled:true,selection:'all'}] }
  let attemptOptions = 0
  const source = {
    async options() {
      attemptOptions++
      return { course_types: [{course_type:attemptOptions === 1 ? 'A' : 'B', default_enabled:true}], versions:{view_version:attemptOptions === 1 ? 'v1' : 'v2'} }
    },
    async courses() { return {courses:[{course_key:'X'}],versions:{view_version:'v2'}} },
  }
  const coherent = await readStableRankingScope(source, 'enrollment', {mode:'since_enrollment'}, 'undergraduate', () => savedScope, () => true)
  assert.equal(coherent.options.versions?.view_version,'v2')
  assert.equal(attemptOptions,3,'读取课程列表时仍应在交付前核对一次 options 版本')
  assert.deepEqual(reconcileRankingScope(coherent.previous,coherent.options,coherent.keys).excluded_course_keys,['X'])
  assert.deepEqual(savedScope.excluded_course_keys,['X'])
  let calls = 0
  await assert.rejects(() => readStableRankingScope({
    async options(){calls++;return {course_types:[{course_type:'A'}],versions:{view_version:'stable'}}},
    async courses(){return {courses:[],versions:{view_version:'other'}}},
  }, 'enrollment',{mode:'since_enrollment'},'undergraduate',()=>savedScope,()=>true), /持续变化/)
  assert.equal(calls,3)
  assert.deepEqual(savedScope.excluded_course_keys,['X'])
  let finishingCalls = 0
  const finalVersion = await readStableRankingScope({
    async options(){finishingCalls++;return {course_types:[],versions:{view_version:finishingCalls===1?'old':'new'}}},
    async courses(){throw new Error('没有单课配置，不应读取课程列表')},
  },'enrollment',{mode:'since_enrollment'},'undergraduate',()=>({...defaults,excluded_course_keys:[]}),()=>true)
  assert.equal(finalVersion.options.versions?.view_version,'old')
  assert.equal(finishingCalls,1,'没有单课设置时进入页面只应读取一次 options')
  let discoveryCalls = 0
  const discovery = await readStableRankingScope({
    async options(){discoveryCalls++;return {terms:[{term_code:'2025-2026-2',own_has_grades:true}],course_types:[],versions:{view_version:'same'}}},
    async courses(){throw new Error('未配置单课，不应读取课程列表')},
  },'enrollment',undefined,'undergraduate',()=>({...defaults,excluded_course_keys:[]}),()=>true)
  assert.deepEqual(discovery.period?.term_codes,['2025-2026-2'])
  assert.equal(discoveryCalls,2,'首次发现本人最新学期后需要按该学期再取一次选项')
  await assert.rejects(() => readStableRankingScope({
    async options(){return {course_types:[]}}, async courses(){return {courses:[]}},
  },'enrollment',{mode:'since_enrollment'},'undergraduate',()=>savedScope,()=>true),/版本缺失/)
  console.log('跨版本课程读取整体重试、持续变化保留原草稿、结束边界与缺失版本检查通过')
}
void testStableRankingScope().catch(error => { console.error(error); process.exitCode = 1 })

const scopeA = rankingCoursesScopeKey('group-A', {mode:'terms',term_codes:['2025-2026-3','2024-2025-2']})
assert.equal(scopeA,rankingCoursesScopeKey('group-A',{mode:'terms',term_codes:['2024-2025-2','2025-2026-3','2025-2026-3']}))
assert.notEqual(scopeA,rankingCoursesScopeKey('group-B',{mode:'terms',term_codes:['2024-2025-2','2025-2026-3']}))
assert.notEqual(scopeA,rankingCoursesScopeKey('group-A',{mode:'academic_years',academic_years:['2024-2025','2025-2026']}))
assert.equal(needsCoursesConfirmation(undefined,'first',false),false)
assert.equal(needsCoursesConfirmation(undefined,'first',true),true)
assert.equal(needsCoursesConfirmation('old','new',false),true)
assert.equal(needsCoursesConfirmation('same','same',true),false)
assert.equal(needsCoursesConfirmation(undefined,'new',false,{version:'old',needsPrompt:false}),true)
assert.equal(needsCoursesConfirmation(undefined,'new',false,{version:'new',needsPrompt:true}),true)
assert.equal(needsCoursesConfirmation('new','new',true,{version:'new',needsPrompt:true}),false)
assert.throws(()=>rankingCoursesScopeKey('',{mode:'since_enrollment'}),/范围信息不完整/)
console.log('课程确认范围按实际人群和统计期隔离、旧草稿和范围变化要求确认、取消后仍待确认及纯分数刷新不重复确认检查通过')

async function testRankingComputePerRequest() {
  const Module = require('node:module') as { _load: (...args: any[]) => any }
  const originalLoad = Module._load
  const repositoryPath = require.resolve('../src/pages/academic/ranking/repository')
  const calls: Array<{ idempotencyKey?: string; data?: Record<string, unknown>; path: string }> = []
  let repository: typeof import('../src/pages/academic/ranking/repository').rankingRepository
  try {
    delete require.cache[repositoryPath]
    Module._load = function (name: string, parent: { filename?: string }, ...rest: unknown[]) {
      if (name === '../../../api/client' && parent?.filename === repositoryPath) return {
        apiRequest: async (request: { idempotencyKey?: string; data?: Record<string, unknown>; path: string }) => {
          calls.push(request)
          return { outcome: 'ranked', total_score: String(calls.length), task_id: 'profile-task' }
        },
      }
      return originalLoad.call(this, name, parent, ...rest)
    }
    repository = require(repositoryPath).rankingRepository
  } finally { Module._load = originalLoad }
  const version = 'a'.repeat(64)
  const first = await repository!.compute('enrollment', defaults, version)
  const second = await repository!.compute('enrollment', defaults, version)
  assert.equal(calls.length,2)
  assert.notEqual(first.total_score,second.total_score)
  for (const call of calls) {
    assert.equal('idempotencyKey' in call,false)
    assert.equal(call.data?.confirmed_courses_version,version)
    assert.equal('operation_id' in (call.data || {}),false)
  }
  await repository!.refreshProfile('profile-task-key')
  assert.equal(calls[2].idempotencyKey,'profile-task-key')
  assert.equal(calls[2].data?.purpose,'student_profile')
  await repository!.compute('enrollment', legacyMakeupRules, version)
  assert.deepEqual((calls[3].data?.rules as Rules).attempts, { ...legacyMakeupRules.attempts, multiple_makeups: 'latest' })
  assert.equal(legacyMakeupRules.attempts?.multiple_makeups, 'highest')
  for (const makeup of ['original', 'actual', 'pass_line']) for (const retake of ['first', 'latest', 'highest', 'average']) for (const improvement of ['ignore', 'latest', 'highest', 'average']) {
    const attempts = { preset: 'custom', makeup, retake, improvement, multiple_makeups: 'latest' }
    const selected: Rules = { ...defaults, attempts }
    const restoredCustom = restoreRankingRules(selected, options, defaults)
    assert.deepEqual(restoredCustom.attempts, attempts, '48种有效自定义口径恢复后应保留原选择')
    await repository!.compute('enrollment', restoredCustom, version)
    assert.deepEqual((calls[calls.length - 1].data?.rules as Rules).attempts, attempts, '实际请求必须提交用户所选补考、重修与刷分组合')
    assert.deepEqual(selected.attempts, attempts, '提交不能修改原草稿')
  }
  console.log('48种补考、重修与刷分自定义组合经草稿恢复和实际请求逐项保持一致')
  console.log('每次修读仅补考一次，旧草稿恢复、预设切换与请求统一兼容旧字段检查通过')
  console.log('每次计算独立发送请求且不携带幂等键、课程范围确认保留、学籍任务原幂等策略保持检查通过')
}
void testRankingComputePerRequest().catch(error => { console.error(error); process.exitCode = 1 })

const oldProfile = {available:true,provider:'ouc',education_level:'undergraduate',student_no:'self',college:'院A',class_name:'班24',major:'专业',education_type:'本科',grade:'2024',student_origin:'山东',observed_at:'2026-11-28T10:00:00Z'} as const
assert.equal(sameStudentProfile(oldProfile,{...oldProfile,observed_at:'2026-11-28T11:00:00Z'}),true)
assert.equal(sameStudentProfile(oldProfile,{...oldProfile,class_name:'新班24'}),false)
assert.equal(sameStudentProfile(oldProfile,{...oldProfile,education_type:'其他类型'}),false)
console.log('学籍重复采集仅时间变化保持结果、实际字段变化要求用户刷新检查通过')

assert.equal(sameStudentIdentity(oldProfile,{...oldProfile,class_name:'新班24'}),true)
assert.equal(sameStudentIdentity(oldProfile,{...oldProfile,student_no:'another'}),false)
assert.equal(sameStudentIdentity(oldProfile,{...oldProfile,education_level:'graduate'}),false)
assert.equal(sameStudentIdentity(oldProfile,{...oldProfile,provider:'other'}),false)
console.log('远端换绑清旧结果与同身份学籍更新保留结果的身份边界检查通过')

const weightedRules = (weights: string[]): Rules => ({ ...defaults, aggregation: 'by_type', course_types: weights.map((weight, index) => ({course_type: String(index), enabled: true, weight, selection: 'all', boundary: 'partial'})) })
assert.equal(rankingTypeWeightError(weightedRules(['33.3333', '33.3333', '33.3333'])), '类型权重合计 99.9999%，还差 0.0001%，需合计 100%')
assert.equal(rankingTypeWeightError(weightedRules(['33.3333', '33.3333', '33.3334'])), undefined)
assert.equal(rankingTypeWeightError(weightedRules(['50', '50.0001'])), '类型权重合计 100.0001%，超出 0.0001%，需合计 100%')
assert.equal(rankingTypeWeightError(weightedRules(['33.333333', '33.333333', '33.333334'])), undefined)
assert.equal(rankingTypeWeightError(weightedRules(['50', '50.0000005'])), undefined)
assert.ok(rankingTypeWeightError(weightedRules(['50', '50.000002'])))
for (const weights of [
  ['33.33', '33.33333', '33.336669'],
  ['33.33333', '33.336669', '33.33'],
  ['33.336669', '33.33', '33.33333'],
]) {
  assert.equal(rankingTypeWeightError(weightedRules(weights)), undefined)
}
assert.ok(rankingTypeWeightError(weightedRules(['33.33', '33.33333', '33.3366689999'])))
assert.ok(rankingTypeWeightError(weightedRules(['NaN', '100'])))
assert.ok(rankingTypeWeightError(weightedRules(['-1', '101'])))
assert.equal(rankingTypeWeightError({...weightedRules(['30', '70', '80']),type_merges:[{source_types:['2'],target_type:'1'}]}), undefined)
assert.equal(rankingTypeWeightError({...weightedRules(['30', '70', '80']),course_types:[...weightedRules(['30','70']).course_types!,{course_type:'2',enabled:false,weight:'80'}]}), undefined)
assert.equal(rankingTypeWeightError({...weightedRules(['10']),aggregation:'combined'}), undefined)
console.log('类型权重合计、差额提示、有效终点及与 RPC 一致的百万分之一容差检查通过')

const uneven = weightedRules(['12', '22', '66'])
const equalized = distributeRankingTypeWeights(uneven)
assert.deepEqual(equalized.course_types?.map(type => type.weight), ['33.3333', '33.3333', '33.3334'])
assert.equal(rankingTypeWeightError(equalized), undefined)
assert.deepEqual(uneven.course_types?.map(type => type.weight), ['12','22','66'])
assert.deepEqual(distributeRankingTypeWeights({...uneven,course_types:[...uneven.course_types!].reverse()}).course_types?.map(type => type.weight), ['33.3334','33.3333','33.3333'])
const protectedWeights: Rules = {...weightedRules(['11','22','33','44']),course_types:weightedRules(['11','22','33','44']).course_types!.map((type,i)=>({...type,enabled:i!==3})),type_merges:[{source_types:['0'],target_type:'1'}]}
assert.deepEqual(distributeRankingTypeWeights(protectedWeights).course_types?.map(type=>type.weight),['11','50','50','44'])
assert.equal(distributeRankingTypeWeights({...uneven,aggregation:'combined'}).course_types,uneven.course_types)
const noEffective: Rules = {...uneven,course_types:uneven.course_types!.map(type=>({...type,enabled:false}))}
assert.equal(distributeRankingTypeWeights(noEffective),noEffective)
assert.equal(distributeRankingTypeWeights(weightedRules(['0'])).course_types?.[0].weight,'100')
for(const count of [2,3,6,7,11,31,100]){
 const allocated=distributeRankingTypeWeights(weightedRules(Array(count).fill('0')))
 const units=allocated.course_types!.map(type=>Math.round(Number(type.weight)*10000))
 assert.equal(units.reduce((sum,value)=>sum+value,0),1000000)
 assert.ok(Math.max(...units)-Math.min(...units)<=1)
 assert.equal(rankingTypeWeightError(allocated),undefined)
}
console.log('主动平均分配仅更新启用的合并终点、尾差稳定且总和100%、保护原草稿检查通过')

const legacyTypeDraft: Rules = { ...defaults, course_types: [{ course_type: '学生发展模块必修课', enabled: false, weight: '25', credit_limit: '10', selection: 'highest', boundary: 'partial' },{ course_type: '公共课', enabled: true, weight: '75', credit_limit: '8', selection: 'earliest', boundary: 'whole' }] }
const storedLegacy = readRankingDraft(legacyTypeDraft)!
assert.equal(storedLegacy.mapping_version, '')
assert.equal(storedLegacy.rules, legacyTypeDraft)
const splitOptions: Options = { course_types: [{ course_type: '专业类课程-学生发展模块必修课', default_enabled: false }, { course_type: '通识教育课', default_enabled: true }, { course_type: '公共课', default_enabled: true }] }
assert.match(rankingMappingNotice(storedLegacy, 'ouc-ranking-v32', splitOptions), /参与课程、类型权重和学分上限/)
assert.match(rankingMappingNotice(storedLegacy, 'ouc-ranking-v32', splitOptions), /原分类 学生发展模块必修课/)
const upgraded = restoreRankingRules(storedLegacy.rules, splitOptions, defaults)
assert.deepEqual(upgraded.course_types?.find(t => t.course_type === '公共课'), legacyTypeDraft.course_types?.[1])
assert.equal(upgraded.course_types?.find(t => t.course_type === '专业类课程-学生发展模块必修课')?.weight, '0')
assert.equal(upgraded.course_types?.find(t => t.course_type === '专业类课程-学生发展模块必修课')?.credit_limit, undefined)
assert.equal(legacyTypeDraft.course_types?.[0].weight, '25')
assert.equal(rankingMappingNotice({ mapping_version: 'ouc-ranking-v32', rules: upgraded }, 'ouc-ranking-v32', splitOptions), '')
assert.match(rankingMappingNotice({ mapping_version: 'ouc-ranking-v31', rules: upgraded }, 'ouc-ranking-v32', splitOptions), /课程分类规则已更新/)
assert.equal(readRankingDraft({ mapping_version: 'v32', rules: { schema_version: 99 } }), undefined)
console.log('映射版本变化显式提示、完整相同键保留权重限额、拆分键不推测迁移，旧草稿保持通过')
