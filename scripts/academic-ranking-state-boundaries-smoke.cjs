// 复用真实页面事件设施，验证草稿持久化、身份与课程编辑快照的边界。
const fs = require('node:fs')
const Module = require('node:module')
const path = require('node:path')
const fixturePath = path.resolve(__dirname, 'academic-ranking-lifecycle-smoke.cjs')
let harness = fs.readFileSync(fixturePath, 'utf8').split('const timeout = setTimeout')[0]
harness = harness.replace("setStorageSync: (key, value) => page.storage.set(key, value)", "setStorageSync: (key, value) => { if (page.failRuleStorage || page.failConfirmationStorage && key.includes('.visible-courses.')) throw new Error('storage quota exceeded'); page.storage.set(key, value) }")
harness = harness.replace("courses: async () => ({ courses: [{", "courses: async () => ({ courses: page.visibleCourses || [{")
harness = harness.replace("visible_courses_version: 'v1', versions: { mapping_version: 'ouc-ranking-v32', view_version: 'view' }", "visible_courses_version: page.visibleVersion || 'v1', versions: { mapping_version: 'ouc-ranking-v32', view_version: page.viewVersion || 'view' }")
harness = harness.replace("student_no: String(page.revision)", "student_no: page.serverStudent || String(page.revision)")
harness = harness.replace("course_types: (page.courseTypes || courseTypes)", "available_attempt_presets: ['current', 'first', 'replace_failed', 'makeup_pass_line', 'improve_average', 'latest', 'highest', 'custom'], terms: [{term_code:'2025-2026-2',label:'秋季',own_has_grades:true},{term_code:'2025-2026-3',label:'春季',own_has_grades:true}], course_types: (page.courseTypes || courseTypes)")
harness = harness.replace('return { options, period, previous: previous(options, period), keys: [] }', 'return { options, period: _period || period, previous: previous(options, _period || period), keys: [] }')
harness = harness.replace("versions: { view_version: 'view' }", "versions: { view_version: page.viewVersion || 'view' }")
harness = harness.replace("profile: async () => {", "profile: async () => { if (page.profileReadFailure) throw new Error('profile unavailable');")
harness += `
async function deepInit() {
  page = { slots: [], storage: new Map(), calls: 0, user: 1, revision: 1 }
  render(); page.show(); await settle()
}
function deepType() {
  openSection('courses')
  flatten(page.tree).find(n => n.type === 'Button' && n.props?.className === 'ranking-type-choice' && text(n).startsWith('专业课全部计入')).props.onClick()
  render()
}
async function deepStorage() {
  await deepInit()
  page.failRuleStorage = true
  let thrown
  try { select('总分怎么算').props.onChange('by_type') } catch (e) { thrown = e.message }
  render()
  console.log('规则持久化失败:', JSON.stringify({ thrown, surfaced: text(page.tree).includes('设置未保存'), visibleAggregation: select('总分怎么算').props.value }))
  assert.equal(thrown, undefined, '存储异常不能逃逸出页面事件')
  assert.ok(text(page.tree).includes('设置未保存'))
  assert.equal(select('总分怎么算').props.value, 'combined', '保存失败时保持原配置')
  page.failRuleStorage = false
  select('总分怎么算').props.onChange('by_type'); render()
  assert.equal(select('总分怎么算').props.value, 'by_type')
  assert.ok([...page.storage.values()].some(value => value?.rules?.aggregation === 'by_type'))
  page.unload(); for (const state of page.slots) state.value?.cleanup?.()
}
async function deepVisibilityWhileEditing(retryAfterFailure = false) {
  await deepInit(); deepType()
  await button('选择课程').props.onClick(); render()
  courseSwitch('测试课B').props.onChange({ detail: { value: false } }); render()
  if (retryAfterFailure) {
    page.hide(); page.profileReadFailure = true; page.show(); await settle()
    const save = flatten(page.tree).find(n => n.type === 'Button' && text(n) === '保存当前类型的课程选择')
    assert.ok(!save || save.props.disabled, '范围未读成功时不能保存旧快照')
    page.profileReadFailure = false
  }
  page.hide()
  page.visibleVersion = 'v2'; page.viewVersion = 'view2'
  page.visibleCourses = [{ course_key: 'A', course_name: '测试课A', course_code: 'A', course_type: '专业课' }, { course_key: 'C', course_name: '新增课C', course_code: 'C', course_type: '专业课' }]
  page.show(); await settle()
  console.log('后台期间课程范围变化:', JSON.stringify({ staleB: text(page.tree).includes('测试课B'), newC: text(page.tree).includes('新增课C') }))
  assert.ok(text(page.tree).includes('课程范围已更新'))
  assert.ok(!text(page.tree).includes('测试课B'), '不再显示失效编辑列表')
  deepType(); await button('选择课程').props.onClick(); render()
  assert.ok(text(page.tree).includes('新增课C'), '重新编辑读取当前课程')
  assert.ok(!text(page.tree).includes('测试课B'))
  button('保存课程选择').props.onClick(); render()
  button('保存类型设置').props.onClick(); render()
  const pending = button('计算排名').props.onClick(); await settle()
  console.log('计算请求排除列表:', JSON.stringify(page.computationRules.excluded_course_keys))
  assert.deepEqual(page.computationRules.excluded_course_keys, [])
  page.respond(); await pending; await settle()
  page.unload(); for (const state of page.slots) state.value?.cleanup?.()
}
async function deepUnchangedEditorAndStorage() {
  await deepInit(); deepType()
  await button('选择课程').props.onClick(); render()
  courseSwitch('测试课B').props.onChange({detail:{value:false}}); render()
  page.hide(); page.show(); await settle()
  assert.ok(text(page.tree).includes('测试课B'), '相同范围保留编辑列表')
  assert.equal(courseSwitch('测试课B').props.checked, false, '相同范围保留未保存选择')
  page.failRuleStorage = true
  button('保存课程选择').props.onClick(); render()
  assert.ok(text(page.tree).includes('设置未保存'))
  assert.ok(text(page.tree).includes('保存当前类型的课程选择'), '失败不离开编辑页')
  assert.equal(courseSwitch('测试课B').props.checked, false)
  page.failRuleStorage = false
  button('保存课程选择').props.onClick(); render()
  button('保存类型设置').props.onClick(); render()
  const pending = button('计算排名').props.onClick(); await settle()
  assert.deepEqual(page.computationRules.excluded_course_keys, ['B'])
  page.respond(); await pending; await settle()
  page.unload(); for (const state of page.slots) state.value?.cleanup?.()
}
async function deepMappingStorageRetry(confirmationOnly = false) {
  const key = 'academic.ranking.v1.1.1.enrollment'
  const stored = { mapping_version: 'ouc-ranking-v31', rules: {schema_version:1,period,course_types:[]} }
  page = {slots:[],storage:new Map([[key,stored]]),calls:0,user:1,revision:1}
  render(); page.show(); await settle()
  page.failRuleStorage = !confirmationOnly; page.failConfirmationStorage = confirmationOnly
  await button('计算排名').props.onClick(); await settle()
  assert.equal(page.calls, 0, '确认持久化失败不能发计算请求')
  if (!confirmationOnly) assert.equal(page.storage.get(key), stored)
  openSection('courses')
  assert.ok(text(page.tree).includes('重新核对参与课程'))
  page.failRuleStorage = false; page.failConfirmationStorage = false; page.confirmMigration = false
  await button('计算排名').props.onClick(); await settle()
  assert.equal(page.modal.title, '确认课程分类设置', '失败后仍需要分类确认')
  assert.equal(page.calls, 0)
  page.confirmMigration = true
  const pending = button('计算排名').props.onClick(); await settle()
  assert.equal(page.storage.get(key).mapping_version, 'ouc-ranking-v32')
  assert.equal(page.calls, 1)
  page.respond(); await pending; await settle()
  page.unload(); for (const state of page.slots) state.value?.cleanup?.()
}
async function deepRemoteIdentityFirstMount() {
  const stored = {mapping_version:'ouc-ranking-v32',rules:{schema_version:1,period,aggregation:'by_type'}}
  const key = 'academic.ranking.v1.1.1.enrollment'
  page = {slots:[],storage:new Map([[key,stored]]),calls:0,user:1,revision:1,serverStudent:'new-student'}
  render(); page.show(); await settle()
  assert.ok(text(page.tree).includes('教务身份已变化'))
  assert.equal(page.storage.get(key), stored, '服务端换绑后不能读取并覆盖旧身份偏好')
  assert.ok(!flatten(page.tree).some(n => n.type === 'Button' && text(n) === '计算排名'))
  assert.equal(page.calls, 0)
  page.unload(); for (const state of page.slots) state.value?.cleanup?.()
}
async function deepRemoteIdentityWithoutResult() {
  await deepInit()
  page.hide(); page.serverStudent = 'new-student'; page.show(); await settle()
  console.log('没有结果时远端身份变化:', JSON.stringify({ rejected: text(page.tree).includes('教务身份已变化'), canCalculate: !!flatten(page.tree).find(n => n.type === 'Button' && text(n) === '计算排名' && !n.props.disabled) }))
  assert.ok(text(page.tree).includes('教务身份已变化'))
  assert.ok(!flatten(page.tree).some(n => n.type === 'Button' && text(n) === '计算排名'), '重新验证前不能计算')
  assert.equal(page.calls, 0)
  page.unload(); for (const state of page.slots) state.value?.cleanup?.()
}
async function deepPeriodConfirmationIsSingleRead() {
  await deepInit()
  const initialReads = page.scopeReads
  select('统计范围').props.onChange('terms'); render()
  const periodOption = label => flatten(page.tree).find(node => node.type === 'Button' && node.props?.className?.startsWith('ranking-period-option') && text(node).startsWith(label))
  periodOption('秋季').props.onClick(); await settle()
  periodOption('春季').props.onClick(); await settle()
  assert.equal(page.scopeReads, initialReads, '多选过程只编辑草稿，不请求范围')
  assert.equal(page.calls, 0)
  const saved = page.storage.get('academic.ranking.v1.1.1.enrollment')
  assert.equal(saved.rules.period.mode, 'since_enrollment', '未确认不能覆盖已保存范围')
  button('确认统计范围').props.onClick(); await new Promise(resolve => setTimeout(resolve, 170)); await settle()
  assert.equal(page.scopeReads, initialReads + 1, '确认多个学期只读取一次范围')
  const pending = button('计算排名').props.onClick(); await settle()
  assert.deepEqual(page.computationRules.period.term_codes, ['2025-2026-2','2025-2026-3'])
  assert.equal(page.calls, 1)
  page.respond(); await pending; await settle()
  page.unload(); for (const state of page.slots) state.value?.cleanup?.()
  console.log('通过：多选学期不逐次请求、确认后一次读取并按两学期提交计算')
}
async function deepPeriodStorageFailureKeepsDraft() {
  await deepInit()
  const initialReads = page.scopeReads
  select('统计范围').props.onChange('terms'); render()
  const autumn = flatten(page.tree).find(node => node.type === 'Button' && node.props?.className?.startsWith('ranking-period-option') && text(node).startsWith('秋季'))
  autumn.props.onClick(); render()
  page.failRuleStorage = true
  button('确认统计范围').props.onClick(); render()
  assert.ok(text(page.tree).includes('设置未保存'), '持久化失败需明确提示')
  assert.ok(text(page.tree).includes('按学期 · 1 个学期'), '持久化失败后保留当前选择')
  assert.ok(text(page.tree).includes('已选'), '持久化失败后继续展示已选学期')
  assert.equal(page.scopeReads, initialReads, '持久化失败不能请求新范围')
  assert.equal(page.storage.get('academic.ranking.v1.1.1.enrollment').rules.period.mode, 'since_enrollment')
  page.failRuleStorage = false
  button('确认统计范围').props.onClick(); await new Promise(resolve => setTimeout(resolve, 170)); await settle()
  assert.equal(page.scopeReads, initialReads + 1, '重试确认后只请求一次新范围')
  page.unload(); for (const state of page.slots) state.value?.cleanup?.()
  console.log('通过：统计范围保存失败保留选择，不请求新范围，重试后一次加载')
}
async function deepCombinationsAcrossPeriods() {
  for (const mode of ['terms','academic_years','since_enrollment']) {
    await deepInit()
    if (mode !== 'since_enrollment') {
      select('统计范围').props.onChange(mode); render()
      const row = flatten(page.tree).find(n => n.type === 'Button' && n.props?.className?.startsWith('ranking-period-option') && text(n).startsWith(mode === 'terms' ? '秋季' : '2025-2026'))
      row.props.onClick()
      await settle()
      if (mode === 'terms') {
        const spring = flatten(page.tree).find(n => n.type === 'Button' && n.props?.className?.startsWith('ranking-period-option') && text(n).startsWith('春季'))
        spring.props.onClick()
        await settle()
      }
    }
    if (mode !== 'since_enrollment') { button('确认统计范围').props.onClick(); await new Promise(resolve => setTimeout(resolve, 170)); await settle() }
    select('多次考试怎么算').props.onChange('custom'); render()
    for (const makeup of ['original','actual','pass_line']) for (const retake of ['first','latest','highest','average']) for (const improvement of ['ignore','latest','highest','average']) {
      select('补考').props.onChange(makeup); render()
      select('重修').props.onChange(retake); render()
      select('刷分').props.onChange(improvement); render()
      const pending = button('计算排名').props.onClick(); await settle()
      assert.deepEqual(page.computationRules.attempts, {preset:'custom',multiple_makeups:'latest',makeup,retake,improvement})
      assert.equal(page.computationRules.period.mode, mode)
      if (mode === 'terms') assert.deepEqual(page.computationRules.period.term_codes,['2025-2026-2','2025-2026-3'])
      page.respond(); await pending; await settle()
    }
    assert.equal(page.calls, 48)
    console.log('通过页面事件：'+mode+'下48种补考/重修/刷分组合、统计期和单次请求均正确')
    page.unload(); for(const state of page.slots) state.value?.cleanup?.()
  }
}
(async () => { await deepStorage(); await deepVisibilityWhileEditing(); await deepVisibilityWhileEditing(true); await deepUnchangedEditorAndStorage(); await deepMappingStorageRetry(); await deepMappingStorageRetry(true); await deepRemoteIdentityWithoutResult(); await deepRemoteIdentityFirstMount(); await deepPeriodConfirmationIsSingleRead(); await deepPeriodStorageFailureKeepsDraft(); await deepCombinationsAcrossPeriods() })().catch(e => { console.error(e); process.exitCode=1 }).finally(() => { page?.unload?.(); for(const state of page?.slots || []) state.value?.cleanup?.() })
`
const loaded = new Module(fixturePath, module)
loaded.filename = fixturePath
loaded.paths = Module._nodeModulePaths(path.dirname(fixturePath))
loaded._compile(harness, fixturePath)
