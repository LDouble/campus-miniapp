// 复用真实页面事件，覆盖并行读取降级、请求进行中的学期切换和候选缓存定位。
const fs = require('node:fs')
const Module = require('node:module')
const path = require('node:path')
const fixturePath = path.resolve(__dirname, 'academic-ranking-lifecycle-smoke.cjs')
let harness = fs.readFileSync(fixturePath, 'utf8').split('const timeout = setTimeout')[0]
harness = harness.replace("page.scopeReads = (page.scopeReads || 0) + 1", "page.scopeReads = (page.scopeReads || 0) + 1; if (page.delayScope) await new Promise(resolve => { (page.scopeRequests ||= []).push({ period: _period, respond: resolve }) })")
harness = harness.replace("const options = { visible_courses:", "const options = { terms: [{term_code:'2025-2026-2',label:'秋季',own_has_grades:true},{term_code:'2025-2026-3',label:'春季',own_has_grades:true}], visible_courses:")
harness += `
function cleanupReview() {
  page?.unload?.(); for (const state of page?.slots || []) state.value?.cleanup?.()
}
async function initializeReview(extra = {}) {
  cleanupReview()
  page = { slots: [], storage: new Map(), calls: 0, user: 1, revision: 1, ...extra }
  render(); page.show(); await settle()
}
const reviewCandidates = [
  { group_key:'a', college:'甲学院', class_name:'甲24', eligible:true },
  { group_key:'b', college:'乙学院', class_name:'乙24', eligible:true },
]
async function optionalActualMajorFailure() {
  await initializeReview({actualMajorFailure:true})
  assert.ok(text(page.tree).includes('看看自己的成绩排第几'),'学籍范围不能被可选 actualMajor 失败阻断')
  assert.ok(!text(page.tree).includes('实际班级加载失败'),'学籍范围静默降级，不显示无关错误')
  button('计算排名')
  select('排名方式').props.onChange('actual_major'); await settle()
  assert.ok(text(page.tree).includes('实际班级加载失败'),'实际专业范围必须保留失败提示')
  assert.equal(page.actualMajorReads,2,'未加载的实际专业在真正切入时重新请求')
  assert.equal(page.profileReads,1,'降级与重试不重复查询学籍')
  assert.ok(flatten(page.tree).find(n => n.type === 'Button' && text(n) === '计算排名').props.disabled,'实际专业失败后不能用旧范围计算')
  page.actualMajorFailure = false
  page.majorSelection = {target_group_key:'b',target_label:'乙24',revision:8,effective:true}
  select('排名方式').props.onChange('enrollment'); await settle()
  select('排名方式').props.onChange('actual_major'); await settle()
  assert.ok(text(page.tree).includes('当前选择：乙24'),'恢复后展示真实选择')
  button('计算排名')
  console.log('通过：可选实际专业请求失败不阻塞学籍范围，实际专业范围仍失败并可重试')
}
function reviewPeriodOption(label) {
  const result = flatten(page.tree).find(n => n.type === 'Button' && n.props?.className?.startsWith('ranking-period-option') && text(n).startsWith(label))
  assert.ok(result)
  assert.ok(!result.props.disabled,'配置请求进行中仍可继续修改学期')
  return result
}
async function switchPeriodWhileRequestInFlight() {
  await initializeReview()
  page.delayScope = true
  select('统计范围').props.onChange('terms'); render()
  reviewPeriodOption('秋季').props.onClick(); render()
  button('确认统计范围').props.onClick(); render()
  await new Promise(resolve => setTimeout(resolve,180)); await settle()
  assert.equal(page.scopeRequests.length,1,'第一轮150ms防抖已真正发起网络请求')
  openSection('period')
  assert.ok(!select('统计范围').props.disabled,'已发出的范围请求不能使用全局busy锁住学期控件')
  reviewPeriodOption('春季').props.onClick(); render()
  button('确认统计范围').props.onClick(); render()
  await new Promise(resolve => setTimeout(resolve,180)); await settle()
  assert.equal(page.scopeRequests.length,2,'旧请求未返回时最后一次确认仍会发起请求')
  assert.deepEqual(page.scopeRequests[1].period.term_codes,['2025-2026-2','2025-2026-3'])
  page.scopeRequests[1].respond(); await settle()
  assert.ok(text(page.tree).includes('按学期 · 2 个学期'))
  button('计算排名')
  page.scopeRequests[0].respond(); await settle()
  assert.ok(text(page.tree).includes('按学期 · 2 个学期'),'旧响应晚到不能覆盖最后选择')
  assert.deepEqual(page.storage.get('academic.ranking.v1.1.1.enrollment').rules.period.term_codes,['2025-2026-2','2025-2026-3'])
  assert.equal(page.profileReads,1,'快速切学期不重新查询profile')
  button('计算排名')
  console.log('通过：首个请求已进行时仍可继续切学期，最后请求生效且晚到旧响应被丢弃')
}
async function cachedCandidatesFollowCurrentSelection() {
  await initializeReview({majorCandidates:reviewCandidates,majorSelection:{target_group_key:'a',target_label:'甲24',revision:1,effective:true}})
  await new Promise(resolve => setTimeout(resolve,340)); await settle()
  assert.equal(page.majorCandidateReads,1)
  page.majorSelection = {target_group_key:'b',target_label:'乙24',revision:2,effective:true}
  page.hide(); page.show(); await settle()
  select('排名方式').props.onChange('actual_major'); await settle()
  await button('修改修读班级').props.onClick(); render()
  button('乙学院1 个班级 · 收起')
  assert.ok(text(page.tree).includes('乙24 · 当前选择'),'缓存命中仍定位最新选择学院')
  assert.equal(page.majorCandidateReads,1,'定位最新选择不额外读取候选')
  button('甲学院1 个班级 · 展开').props.onClick(); render()
  button('返回设置').props.onClick(); render()
  await button('修改修读班级').props.onClick(); render()
  button('乙学院1 个班级 · 收起')
  console.log('通过：候选缓存复用时按最新专业选择展开学院，忽略上次浏览的学院')
}
async function warmupUsesLatestSelection() {
  await initializeReview({delayMajorCandidates:true,majorCandidates:reviewCandidates,majorSelection:{target_group_key:'a',target_label:'甲24',revision:1,effective:true}})
  await new Promise(resolve => setTimeout(resolve,340)); await settle()
  assert.equal(page.majorCandidateReads,1)
  page.majorSelection = {target_group_key:'b',target_label:'乙24',revision:2,effective:true}
  page.hide(); page.show(); await settle()
  select('排名方式').props.onChange('actual_major'); await settle()
  const pending = button('修改修读班级').props.onClick(); render()
  page.respondMajorCandidates(); await pending; await settle()
  button('乙学院1 个班级 · 收起')
  assert.ok(text(page.tree).includes('乙24 · 当前选择'),'预热回包使用响应到达时的最新选择')
  assert.equal(page.majorCandidateReads,1,'打开面板复用进行中的预热请求')
  console.log('通过：候选预热跨越专业选择刷新后，晚到回包仍定位最新选择学院')
}
async function runReview() {
  for (const check of [optionalActualMajorFailure,switchPeriodWhileRequestInFlight,cachedCandidatesFollowCurrentSelection,warmupUsesLatestSelection]) {
    try { await check() } catch (error) { console.error(check.name,error); process.exitCode=1 } finally { cleanupReview() }
  }
}
const timeoutReview = setTimeout(() => { throw new Error('评审回归测试超时') },15000)
runReview().finally(() => {clearTimeout(timeoutReview);cleanupReview()})
`
const compiled = new Module(fixturePath, module)
compiled.filename = fixturePath
compiled.paths = Module._nodeModulePaths(path.dirname(fixturePath))
compiled._compile(harness, fixturePath)
