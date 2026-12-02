// 复用真实页面事件，验证并行首屏、无白屏刷新、零请求单课面板与候选预热。
const fs = require('node:fs')
const Module = require('node:module')
const path = require('node:path')
const fixturePath = path.resolve(__dirname, 'academic-ranking-lifecycle-smoke.cjs')
let harness = fs.readFileSync(fixturePath, 'utf8').split('const timeout = setTimeout')[0]
harness = harness.replace("page.scopeReads = (page.scopeReads || 0) + 1", "page.scopeReads = (page.scopeReads || 0) + 1; page.requestedPeriod = _period; if (page.delayScope) await new Promise(resolve => { page.respondScope = resolve })")
harness = harness.replace("const options = { visible_courses:", "const options = { terms: [{term_code:'2025-2026-2',label:'秋季',own_has_grades:true},{term_code:'2025-2026-3',label:'春季',own_has_grades:true}], visible_courses:")
harness = harness.replace("courses: async () => ({ courses:", "courses: async () => { throw new Error('单课面板不得发起网络请求') }, unusedCourses: async () => ({ courses:")
harness = harness.replace("student_no: String(page.revision)", "student_no: page.serverStudent || String(page.revision)")
harness += `
function cleanupPerformance() {
  page.unload(); for (const state of page.slots) state.value?.cleanup?.()
}
async function initializePerformance(extra = {}) {
  page = { slots: [], storage: new Map(), calls: 0, user: 1, revision: 1, ...extra }
  render(); page.show(); await settle()
}
async function parallelAndSWR() {
  await initializePerformance({delayProfile:true})
  assert.equal(page.profileReads,1)
  assert.equal(page.scopeReads,1,'profile 返回前 options 已发起')
  assert.equal(page.actualMajorReads,1,'profile 返回前 actualMajor 已发起')
  assert.ok(!text(page.tree).includes('看看自己的成绩排第几'),'未验证身份前不能发布选项')
  page.respondProfile(); await settle()
  assert.ok(text(page.tree).includes('看看自己的成绩排第几'))
  page.delayProfile = false
  const profileReads = page.profileReads
  page.delayScope = true
  select('排名方式').props.onChange('actual_major'); render()
  assert.ok(text(page.tree).includes('看看自己的成绩排第几'),'切范围保留上次展示')
  assert.ok(text(page.tree).includes('正在更新范围'))
  assert.equal(page.profileReads,profileReads,'切换范围不重复请求 profile')
  page.respondScope(); await settle()
  page.delayScope = false
  page.delayProfile = true
  page.hide(); page.show(); render()
  assert.ok(text(page.tree).includes('看看自己的成绩排第几'),'DidShow 静默刷新保留页面')
  const calculateButton = flatten(page.tree).find(n => n.type === 'Button' && text(n) === '计算排名')
  assert.equal(calculateButton.props.children,'计算排名','静默刷新不显示全局 busy')
  page.respondProfile(); await settle()
  cleanupPerformance()
  console.log('通过：首屏三路并行、身份验证前不发布、切范围复用学籍、SWR与DidShow静默刷新')
}
async function instantPanelsAndWarmup() {
  await initializePerformance({ delayMajorCandidates: true, majorCandidates: [{group_key:'target',college:'测试学院',class_name:'测试24',eligible:true}] })
  select('排名方式').props.onChange('actual_major'); await settle()
  const reads = page.actualMajorReads
  button('修改修读班级').props.onClick(); render()
  assert.ok(text(page.tree).includes('正在准备可选班级'),'候选未返回时立即切面板并展示骨架')
  button('返回设置')
  assert.equal(page.actualMajorReads,reads,'打开面板复用已加载选择')
  page.respondMajorCandidates(); await settle()
  assert.ok(text(page.tree).includes('测试学院'))
  button('返回设置').props.onClick(); render()
  button('修改修读班级').props.onClick(); render()
  assert.equal(page.majorCandidateReads,1,'再次打开复用候选缓存')
  button('返回设置').props.onClick(); render()
  openSection('courses')
  flatten(page.tree).find(n => n.type === 'Button' && n.props?.className === 'ranking-type-choice').props.onClick(); render()
  button('选择课程').props.onClick(); render()
  assert.ok(text(page.tree).includes('测试课A'),'点击单课面板同一事件立即展示内存课程')
  assert.ok(text(page.tree).includes('测试课B'))
  cleanupPerformance()
  await initializePerformance()
  await new Promise(resolve => setTimeout(resolve,340)); await settle()
  assert.equal(page.majorCandidateReads,1,'首屏稳定300ms后静默预热')
  cleanupPerformance()
  console.log('通过：专业面板立即切屏与骨架、选择复用、候选预热与缓存、单课面板零请求秒开')
}
async function debouncePeriod() {
  await initializePerformance()
  const reads = page.scopeReads
  const profiles = page.profileReads
  select('统计范围').props.onChange('terms'); render()
  const option = label => flatten(page.tree).find(n => n.type === 'Button' && n.props?.className?.startsWith('ranking-period-option') && text(n).startsWith(label))
  option('秋季').props.onClick(); render()
  button('确认统计范围').props.onClick(); render()
  assert.equal(page.scopeReads,reads,'确认后等待150ms防抖')
  await new Promise(resolve => setTimeout(resolve,70))
  openSection('period')
  option('春季').props.onClick(); render()
  button('确认统计范围').props.onClick(); render()
  await new Promise(resolve => setTimeout(resolve,100)); await settle()
  assert.equal(page.scopeReads,reads,'后续确认重置防抖计时')
  await new Promise(resolve => setTimeout(resolve,80)); await settle()
  assert.equal(page.scopeReads,reads+1,'连续确认只发送最后一次范围请求')
  assert.equal(page.profileReads,profiles,'切学期不重复请求profile')
  assert.deepEqual(page.requestedPeriod.term_codes,['2025-2026-2','2025-2026-3'])
  cleanupPerformance()
  console.log('通过：统计期150ms防抖、最后选择生效且不重复读取学籍')
}
async function pendingScopeCannotBeCanceledByScoring() {
  await initializePerformance()
  const reads = page.scopeReads
  select('统计范围').props.onChange('terms'); render()
  flatten(page.tree).find(n => n.type === 'Button' && n.props?.className?.startsWith('ranking-period-option') && text(n).startsWith('秋季')).props.onClick(); render()
  button('确认统计范围').props.onClick(); render()
  select('总分怎么算').props.onChange('by_type'); render()
  assert.equal(select('总分怎么算').props.value,'combined','范围待更新时不允许混用新规则与旧确认')
  await new Promise(resolve => setTimeout(resolve,180)); await settle()
  assert.equal(page.scopeReads,reads+1,'计分操作不能取消已确认统计期的请求')
  assert.deepEqual(page.requestedPeriod.term_codes,['2025-2026-2'])
  button('计算排名')
  page.delayProfile = true
  page.hide(); page.show(); render()
  select('总分怎么算').props.onChange('by_type'); render()
  page.serverStudent = 'changed-student'
  page.respondProfile(); await settle()
  assert.ok(text(page.tree).includes('教务身份已变化'),'计分操作不能取消后台身份核对')
  assert.ok(!flatten(page.tree).some(n => n.type === 'Button' && text(n) === '计算排名'))
  cleanupPerformance()
  console.log('通过：规则修改不能取消防抖范围读取或静默身份核对，旧确认不与新统计期混用')
}
async function actualSelectionRetryIsIndependent() {
  await initializePerformance({actualMajorFailure:true,majorSelection:{target_group_key:'existing',target_label:'已保存班级',revision:8,effective:true}})
  assert.equal(page.actualMajorReads,1)
  page.actualMajorFailure = false
  assert.ok(text(page.tree).includes('看看自己的成绩排第几'),'可选实际班级失败仍可使用学籍范围')
  select('排名方式').props.onChange('actual_major'); await settle()
  assert.equal(page.actualMajorReads,2,'真正切入实际专业时独立重试')
  assert.equal(page.profileReads,1,'重试实际班级不重复查profile')
  assert.ok(text(page.tree).includes('当前选择：已保存班级'))
  await button('修改修读班级').props.onClick(); await settle()
  const sameEnrollment = flatten(page.tree).find(n => n.type === 'Button' && text(n).startsWith('同学籍（不单独设置）'))
  await sameEnrollment.props.onClick(); await settle()
  assert.equal(page.majorSaveCalls[0].revision,'8','失败重试后保存使用已加载的真实revision')
  cleanupPerformance()
  console.log('通过：实际班级加载失败独立重试，保留真实选择与乐观锁版本且不重查学籍')
}
async function runPerformance() { await parallelAndSWR(); await instantPanelsAndWarmup(); await debouncePeriod(); await pendingScopeCannotBeCanceledByScoring(); await actualSelectionRetryIsIndependent() }
const timeoutPerformance = setTimeout(() => { throw new Error('性能交互测试超时') }, 10000)
runPerformance().catch(error => {console.error(error);process.exitCode=1}).finally(() => {clearTimeout(timeoutPerformance); if(page) cleanupPerformance()})
`
const compiled = new Module(fixturePath, module)
compiled.filename = fixturePath
compiled.paths = Module._nodeModulePaths(path.dirname(fixturePath))
compiled._compile(harness, fixturePath)
