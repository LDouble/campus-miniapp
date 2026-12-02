// 渲染排名页并调用实际按钮及生命周期，手动控制计算接口何时返回。
require('ts-node/register/transpile-only')
const assert = require('node:assert/strict')
const Module = require('node:module')
const pagePath = require.resolve('../src/pages/academic/ranking/index.tsx')

let page
function disposePage() {
  page?.unload?.()
  for (const state of page?.slots || []) state.value?.cleanup?.()
}
let cursor
function slot(initial) {
  const index = cursor++
  if (!(index in page.slots)) {
    page.slots[index] = { value: typeof initial === 'function' ? initial() : initial }
  }
  return page.slots[index]
}
const react = {
  useState(initial) {
    const state = slot(initial)
    return [state.value, next => { state.value = typeof next === 'function' ? next(state.value) : next }]
  },
  useRef: initial => slot(() => ({ current: initial })).value,
  useEffect(callback, dependencies) {
    const state = slot(() => ({ dependencies: undefined, cleanup: undefined }))
    if (!state.value.dependencies || dependencies.some((value, index) => value !== state.value.dependencies[index])) {
      page.effects.push(() => {
        state.value.cleanup?.()
        state.value.cleanup = callback()
        state.value.dependencies = dependencies
      })
    }
  },
}
const period = { mode: 'since_enrollment' }
const courseTypes = [{ course_type: '专业课', enabled: true }]
const result = { total_score: '75.00', outcome: 'ranked', courses: [{course_key:'A',course_name:'测试课程',original_category:'专业类课程',original_type:'学科基础任选课程',counted_type:'专业类课程-学科基础任选课程',type_basis:'全历史兜底'}] }
const repository = {
  refreshProfile: (key, current) => {
    page.profileCreationKeys ||= []
    page.profileCreationKeys.push(key)
    if (page.profileCreationFailure) return Promise.reject(page.profileCreationFailure)
    page.profileServer ||= new Map()
    if (!page.profileServer.has(key)) page.profileServer.set(key, { task_id: 'profile-one' })
    if (page.profileCreationKeys.length > 1) return Promise.resolve(page.profileServer.get(key))
    return new Promise((resolve, reject) => {
      page.respondProfileCreation = () => current() ? resolve(page.profileServer.get(key)) : reject(new Error('任务请求作用域失效'))
    })
  },
  profileTask: async () => ({ state: page.profileTaskState || 'running', created_at: '2026-11-30T00:00:00Z' }),
  courses: async () => ({ courses: [{ course_key: 'A', course_name: '测试课A', course_code: 'A', course_type: '专业课' }, { course_key: 'B', course_name: '测试课B', course_code: 'B', course_type: '专业课' }], versions: { view_version: 'view' } }),
  actualMajor: async () => { page.actualMajorReads = (page.actualMajorReads || 0) + 1; if (page.actualMajorFailure) throw new Error('实际班级加载失败'); return { selection: page.majorSelection } },
  saveMajor: async (target, revision) => {
    (page.majorSaveCalls ||= []).push({ target, revision })
    if (page.majorSaveFailure) { page.majorSelection = { target_group_key: 'other', revision: 8 }; throw new Error('保存失败') }
    page.majorSelection = { target_group_key: target, revision: Number(revision) + 1 }
    return { selection: page.majorSelection }
  },
  candidates: async () => {
    page.majorCandidateReads = (page.majorCandidateReads || 0) + 1
    if (page.majorCandidatesFailure) throw new Error('班级加载失败')
    if (page.delayMajorCandidates) return new Promise(resolve => { page.respondMajorCandidates = () => resolve({ candidates: page.majorCandidates }) })
    return { candidates: page.majorCandidates || [{
    group_key: 'other', label: '展示标签', college: '学院', class_name: '乙24', eligible: false,
    reason: '需修过该班级至少 3 门专业课，你目前修过 2 门',
    own_matching_courses: ['专业课甲', '专业课乙'],
  }] }
  },
  profile: async () => {
    page.profileReads = (page.profileReads || 0) + 1
    if (page.delayProfile) await new Promise(resolve => { page.respondProfile = resolve })
    if (page.renderDuringProfileLoad) setImmediate(() => render())
    return { available: true, student_no: String(page.revision), education_level: 'undergraduate', observed_at: '2026-11-30T01:00:00Z' }
  },
  compute(_scope, _rules, _version, current) {
    page.calls++
    page.computationRules = JSON.parse(JSON.stringify(_rules))
    return new Promise((resolve, reject) => {
      page.respond = () => current() ? resolve(page.result || result) : reject(new Error('请求身份已失效'))
      page.rejectCompute = () => reject(new Error('计算暂时失败'))
    })
  },
}
const dependencies = {
  react,
  '@tarojs/components': { Button: 'Button', Picker: 'Picker', Switch: 'Switch', Text: 'Text', View: 'View' },
  '@tarojs/taro': {
    __esModule: true,
    default: {
      showModal: async options => { page.modal = options; return { confirm: page.confirmMigration !== false } },
      getStorageSync: key => page.storage.get(key),
      setStorageSync: (key, value) => page.storage.set(key, value),
      removeStorageSync: key => {
        if (page.failTaskDeletion && key.startsWith('academic.ranking.profile-task.')) throw new Error('task storage deletion failed')
        page.storage.delete(key)
      },
    },
    useDidShow: callback => { page.show = callback },
    useDidHide: callback => { page.hide = callback },
    useUnload: callback => { page.unload = callback },
  },
  '../../../api/client': { isApiError: error => !!error?.isApi, createIdempotencyKey: () => {
    page.creationSequence = (page.creationSequence || 0) + 1
    return `profile-create-${page.creationSequence}`
  } },
  '../../../api/academic-credential': {
    getActiveAcademicUserId: () => page.user,
    loadAcademicCredential: () => ({ studentNo: String(page.revision), educationLevel: 'undergraduate', identityScopeToken: page.missingToken ? '' : String(page.revision) }),
    getCredentialRevision: () => page.revision,
    subscribeAcademicCredential: listener => {
      const owner = page
      owner.credentialListeners ||= new Set()
      owner.credentialListeners.add(listener)
      return () => owner.credentialListeners.delete(listener)
    },
  },
  '../../../state/page-cache': {
    getPageSessionGeneration: () => page.session || 1,
    getCachedPageUserId: () => page.platformUser ?? page.user,
    subscribePageCacheScope: listener => {
      const owner = page
      owner.sessionListeners ||= new Set()
      owner.sessionListeners.add(listener)
      return () => owner.sessionListeners.delete(listener)
    },
  },
  './repository': { rankingRepository: repository },
  './scope': { readStableRankingScope: async (_source, _scope, _period, _level, previous) => {
    page.scopeReads = (page.scopeReads || 0) + 1
    if (page.renderDuringProfileLoad) await new Promise(resolve => setTimeout(resolve, 20))
    const options = { visible_courses: page.visibleCourses || [{ course_key: 'A', course_name: '测试课A', course_code: 'A', course_type: '专业课' }, { course_key: 'B', course_name: '测试课B', course_code: 'B', course_type: '专业课' }], visible_courses_version: 'v1', versions: { mapping_version: 'ouc-ranking-v32', view_version: 'view' }, population: { group_key: 'group' }, course_types: (page.courseTypes || courseTypes).map(t => ({ ...t, default_enabled: t.enabled })) }
    return { options, period: _period || period, previous: previous(options, _period || period), keys: options.visible_courses.map(course => course.course_key) }
  } },
  '../../../components/keyboard-safe-input': { KeyboardSafeInput: 'Input' },
  '../../../components/custom-navbar': { __esModule: true, default: 'Navbar' },
  './index.scss': {},
}

const originalLoad = Module._load
let RankingPage
try {
  Module._load = function (request, parent, isMain) {
    if (parent?.filename === pagePath && Object.hasOwn(dependencies, request)) return dependencies[request]
    return originalLoad.call(this, request, parent, isMain)
  }
  RankingPage = require(pagePath).default
} finally {
  Module._load = originalLoad
}
function render() {
  cursor = 0
  page.effects = []
  page.tree = RankingPage()
  for (const effect of page.effects) effect()
}
async function settle() {
  await new Promise(resolve => setImmediate(resolve))
  render()
}
function flatten(node) {
  if (Array.isArray(node)) return node.flatMap(flatten)
  if (node == null || typeof node === 'boolean') return []
  return typeof node === 'object' ? [node, ...flatten(node.props.children)] : [String(node)]
}
function text(node) {
  return flatten(node).filter(value => typeof value === 'string').join('')
}
function openSection(name) {
  const marker = { period: '按什么时间算', population: '排名人群', courses: '搜索课程类型', scoring: '总分方式' }[name]
  if (flatten(page.tree).some(node => node.props?.label === marker || node.props?.placeholder === marker)) return
  const heading = flatten(page.tree).find(node => node.type === 'Button' && node.props.className === 'ranking-section-head' && text(node).startsWith({period:'01 ·',population:'02 ·',courses:'03 ·',scoring:'04 ·'}[name]))
  assert.ok(heading, '应显示分区：' + name)
  heading.props.onClick()
  render()
}
function select(label) {
  const aliases = { '排名方式': '排名人群', '统计范围': '按什么时间算', '总分怎么算': '总分方式', '多次考试怎么算': '多次考试' }
  const current = aliases[label] || label
  if (current === '排名人群') openSection('population')
  if (current === '按什么时间算') openSection('period')
  if (['总分方式','多次考试','补考','重修','刷分','平均方式'].includes(current)) openSection('scoring')
  const found = flatten(page.tree).find(node => node.props?.label === current)
  assert.ok(found, '应显示选择项：' + current)
  return found
}
function courseSwitch(name) {
  const row = flatten(page.tree).find(node => node.type === 'View' && node.props.className === 'ranking-course-edit-row' && text(node).startsWith(name))
  const found = row && flatten(row).find(node => node.type === 'Switch')
  assert.ok(found, '应显示课程选择：' + name)
  return found
}
function openResultCourse(name) {
  const toggle = flatten(page.tree).find(node => node.type === 'Button' && node.props.className === 'ranking-result-toggle')
  assert.ok(toggle, '应显示逐课明细入口')
  if (text(toggle).startsWith('查看')) { toggle.props.onClick(); render() }
  let row = flatten(page.tree).find(node => node.type === 'Button' && node.props.className === 'ranking-result-course-head' && text(node).startsWith(name))
  if (!row) {
    for (const filter of flatten(page.tree).filter(node => node.type === 'Button' && node.props.className?.startsWith('ranking-filter'))) {
      filter.props.onClick(); render()
      row = flatten(page.tree).find(node => node.type === 'Button' && node.props.className === 'ranking-result-course-head' && text(node).startsWith(name))
      if (row) break
    }
  }
  assert.ok(row, '应显示课程：' + name)
  row.props.onClick(); render()
}
function button(label) {
  const aliases = { '更新学籍信息': '更新学籍', '修改修读班级': '选择班级', '更多设置': '特殊成绩与平均方式', '选择课程': '逐门选择课程（独立保存）', '保存课程选择': '保存当前类型的课程选择' }
  label = aliases[label] || label
  if (['更新学籍','选择班级'].includes(label)) openSection('population')
  if (label === '特殊成绩与平均方式') openSection('scoring')
  const found = flatten(page.tree).find(node => node.type === 'Button' && text(node) === label)
  assert.ok(found, '应显示按钮：' + label)
  assert.ok(!found.props.disabled, '按钮应可用：' + label)
  return found
}
async function start() {
  disposePage()
  page = { slots: [], storage: new Map(), calls: 0, user: 1, revision: 1 }
  render()
  page.show()
  await settle()
  const pending = button('计算排名').props.onClick()
  assert.equal(page.calls, 1)
  page.hide()
  return { pending }
}

async function check(responseFirst, switchIdentity) {
  const { pending } = await start()
  if (responseFirst) {
    page.respond()
    await settle()
  }
  if (switchIdentity === '教务换绑') page.revision++
  if (switchIdentity === '平台换号') page.user++
  page.show()
  if (!responseFirst) page.respond()
  await pending
  await settle()
  assert.equal(page.calls, 1, '返回页面只能使用原计算请求')
  assert.equal(text(page.tree).includes('本人总分75.00'), !switchIdentity)
  if (!switchIdentity) {
    openResultCourse('测试课程')
    assert.ok(text(page.tree).includes('原始类别 专业类课程'))
    assert.ok(text(page.tree).includes('原始类型 学科基础任选课程'))
    assert.ok(text(page.tree).includes('计分类型 专业类课程-学科基础任选课程 · 全历史兜底'))
  }
  button(switchIdentity ? '计算排名' : '按最新数据重新计算')
  console.log('通过：响应在返回' + (responseFirst ? '前' : '后') + '到达，' + (switchIdentity || '同一身份'))
}

async function checkMajorFeedback() {
  disposePage()
  page = { slots: [], storage: new Map(), calls: 0, user: 1, revision: 1 }
  render()
  page.show()
  await settle()
  const population = select('排名方式')
  assert.ok(population)
  population.props.onChange('actual_major')
  await settle()
  await settle()
  await button('修改修读班级').props.onClick()
  render()
  button('学院1 个班级 · 展开').props.onClick()
  render()
  const candidate = flatten(page.tree).find(node => node.type === 'Button' && text(node) === '乙24')
  assert.ok(candidate)
  assert.equal(candidate.props.disabled, true, '未达到要求的班级应禁用')
  assert.ok(text(page.tree).includes('需修过该班级至少 3 门专业课，你目前修过 2 门'))
  assert.ok(text(page.tree).includes('本人已匹配课程：专业课甲、专业课乙'))
  assert.equal(page.calls, 0, '查询本人资格不应触发排名计算')
  console.log('通过：实际修读班级未通过时显示要求、本人门数与匹配课，目标仍禁用')
}

async function openClassTree() {
  render()
  page.show()
  await settle()
  select('排名方式').props.onChange('actual_major')
  await settle()
  await settle()
  await button('修改修读班级').props.onClick()
  render()
}
async function checkClassTree() {
  disposePage()
  page = { slots: [], storage: new Map(), calls: 0, user: 1, revision: 1,
    majorSelection: { target_group_key: 'b', revision: 7 },
    majorCandidates: [
      { group_key: 'a', college: '甲学院', class_name: '同名24', label: '不可拆的标签', eligible: true },
      { group_key: 'b', college: '乙学院', class_name: '同名24', label: '另一个标签', eligible: true },
    ],
  }
  await openClassTree()
  button('同名24 · 当前选择')
  button('甲学院1 个班级 · 展开').props.onClick()
  render()
  assert.equal(page.majorSaveCalls, undefined, '展开学院不应保存选择')
  button('同名24')
  assert.ok(!text(page.tree).includes('同名24 · 当前选择'), '其他学院同名班不能错误回显为已选')
  const input = () => flatten(page.tree).find(node => node.type === 'Input' && node.props.placeholder === '搜索学院或班级')
  input().props.onInput({ detail: { value: '乙学院' } })
  render()
  button('同名24 · 当前选择')
  assert.ok(!text(page.tree).includes('甲学院'))
  input().props.onInput({ detail: { value: '不存在' } })
  render()
  assert.ok(text(page.tree).includes('没有匹配的学院或班级'))
  input().props.onInput({ detail: { value: '同名24' } })
  render()
  assert.ok(text(page.tree).includes('甲学院') && text(page.tree).includes('乙学院'), '同名班搜索应保留两个学院')
  const collapsed = flatten(page.tree).find(n => n.type === 'Button' && text(n) === '甲学院1 个班级 · 展开')
  collapsed?.props.onClick()
  render()
  page.majorSaveFailure = true
  button('同名24').props.onClick()
  await settle()
  assert.deepEqual(page.majorSaveCalls, [{ target: 'a', revision: '7' }])
  assert.ok(text(page.tree).includes('保存失败'))
  page.majorSaveFailure = false
  button('同名24').props.onClick()
  await settle()
  assert.deepEqual(page.majorSaveCalls[1], { target: 'a', revision: '8' }, '重试采用刷新后的revision')
  await settle()
  await button('修改修读班级').props.onClick()
  render()
  page.revision++
  for (const listener of page.credentialListeners) listener()
  render()
  assert.ok(!text(page.tree).includes('同名24'), '换身份立即清除候选和当前班级')
  console.log('通过：学院班级树同名隔离、搜索、回显、保存重试和身份清理')
  for (const state of page.slots) state.value?.cleanup?.()
  disposePage()
  page = { slots: [], storage: new Map(), calls: 0, user: 1, revision: 1, majorCandidatesFailure: true }
  await openClassTree()
  assert.ok(text(page.tree).includes('班级加载失败'))
  page.majorCandidatesFailure = false
  button('返回设置').props.onClick(); render()
  await button('修改修读班级').props.onClick()
  render()
  button('学院1 个班级 · 展开')
  for (const state of page.slots) state.value?.cleanup?.()
  disposePage()
  page = { slots: [], storage: new Map(), calls: 0, user: 1, revision: 1,
    delayMajorCandidates: true,
    majorCandidates: [{ group_key: 'old', college: '旧身份学院', class_name: '旧班', eligible: true }],
  }
  render()
  page.show()
  await settle()
  select('排名方式').props.onChange('actual_major')
  await settle()
  const pendingTree = button('修改修读班级').props.onClick()
  page.revision++
  for (const listener of page.credentialListeners) listener()
  page.respondMajorCandidates()
  await pendingTree
  render()
  assert.ok(!text(page.tree).includes('旧身份学院'), '旧身份延迟候选不得回填')
  for (const state of page.slots) state.value?.cleanup?.()
  for (const candidates of [[], [{ group_key: 'legacy', label: '甲学院 · 旧班级', eligible: true }]]) {
    disposePage()
  page = { slots: [], storage: new Map(), calls: 0, user: 1, revision: 1, majorCandidates: candidates }
    await openClassTree()
    assert.ok(text(page.tree).includes(candidates.length ? '班级信息暂未更新' : '暂无可选班级'))
    button('同学籍（不单独设置） · 当前选择')
    button('重新加载班级')
    for (const state of page.slots) state.value?.cleanup?.()
  }
}

async function checkClassYearFilter() {
  const { rankingClassTree, rankingClassYears } = require('../src/pages/academic/ranking/class-tree')
  const candidates = [
    { group_key: 'year-23', college: '甲学院', class_name: '法学23', eligible: true },
    { group_key: 'year-24', college: '甲学院', class_name: '法学24', eligible: true },
    { group_key: 'no-year', college: '甲学院', class_name: '实验班', eligible: true },
    { group_key: 'invalid', label: '乙学院 · 旧班级25', eligible: true },
  ]
  assert.deepEqual(rankingClassYears(candidates).map(year => year.label), ['全部年级', '24级', '23级', '未标注年级'])
  assert.equal(rankingClassTree(candidates)[0].classes.length, 3, '默认保留所有年级与无年份班级')
  assert.deepEqual(rankingClassTree(candidates, '甲学院', '23')[0].classes.map(c => c.group_key), ['year-23'])
  disposePage()
  page = { slots: [], storage: new Map(), calls: 0, user: 1, revision: 1,
    majorSelection: { target_group_key: 'year-24', revision: 7 }, majorCandidates: candidates }
  await openClassTree()
  button('法学23'); button('法学24 · 当前选择'); button('实验班')
  const reads = page.majorCandidateReads
  button('23级').props.onClick(); render()
  button('法学23')
  assert.ok(!text(page.tree).includes('法学24') && !text(page.tree).includes('实验班'))
  assert.equal(page.majorSaveCalls, undefined, '筛选年级不能修改已选班级')
  button('未标注年级').props.onClick(); render()
  button('实验班')
  assert.ok(!text(page.tree).includes('法学23'))
  button('全部年级').props.onClick(); render()
  button('法学24 · 当前选择')
  const input = () => flatten(page.tree).find(node => node.type === 'Input' && node.props.placeholder === '搜索学院或班级')
  input().props.onInput({ detail: { value: '法学24' } }); render()
  button('23级').props.onClick(); render()
  assert.ok(text(page.tree).includes('没有匹配的学院或班级'))
  button('全部年级').props.onClick(); render()
  button('法学24 · 当前选择')
  input().props.onInput({ detail: { value: '' } }); render()
  button('23级').props.onClick(); render()
  assert.equal(page.majorCandidateReads, reads, '年级筛选只操作本地列表，不新增接口请求')
  await button('法学23').props.onClick(); await settle()
  assert.deepEqual(page.majorSaveCalls, [{ target: 'year-23', revision: '7' }], '筛选后保存原始 group_key')
  await button('修改修读班级').props.onClick(); render()
  assert.ok(flatten(page.tree).find(node => node.type === 'Button' && text(node) === '全部年级').props.className.includes('ranking-filter--active'), '重新打开默认显示全部年级')
  button('法学23 · 当前选择'); button('法学24'); button('实验班')
  page.revision++
  for (const listener of page.credentialListeners) listener()
  render()
  assert.ok(!text(page.tree).includes('法学23'), '身份变化清除跨年级候选')
  for (const state of page.slots) state.value?.cleanup?.()
  console.log('通过：全年级默认展示、年级筛选、无年份班级、搜索组合、原键保存与身份隔离')
}

async function checkMappingDraft() {
  const key = 'academic.ranking.v1.1.1.enrollment'
  const oldRules = {
    schema_version: 1,
    period,
    course_types: [{ course_type: '学生发展模块必修课', enabled: false, weight: '100', credit_limit: '10' }],
  }
  for (const stored of [oldRules, { mapping_version: 'ouc-ranking-v31', rules: oldRules }]) {
    disposePage()
  page = {
      slots: [], storage: new Map([[key, stored]]), calls: 0,
      user: 1, revision: 1, confirmMigration: false,
      courseTypes: [
        { course_type: '专业类课程-学生发展模块必修课', enabled: false },
        { course_type: '公共课', enabled: true },
      ],
    }
    render()
    page.show()
    await settle()
    assert.equal(page.storage.get(key), stored, '加载新版不能覆盖旧偏好')
    openSection('courses')
    assert.ok(text(page.tree).includes('重新核对参与课程、类型权重和学分上限'))
    button('更多设置').props.onClick()
    render()
    const average = flatten(page.tree).find(node => node.props?.label === '平均方式')
    assert.ok(average)
    average.props.onChange('equal')
    render()
    assert.equal(page.storage.get(key), stored, '确认前编辑只保留在页面')
    await button('计算排名').props.onClick()
    await settle()
    assert.equal(page.calls, 0, '取消确认不得计算和扣次')
    assert.equal(page.storage.get(key), stored, '取消确认仍保留旧偏好')
    assert.equal(page.modal.title, '确认课程分类设置')
    page.confirmMigration = true
    const pending = button('计算排名').props.onClick()
    await settle()
    assert.equal(page.calls, 1)
    const saved = page.storage.get(key)
    assert.equal(saved.mapping_version, 'ouc-ranking-v32')
    assert.equal(saved.rules.weighting, 'equal')
    assert.equal(saved.rules.course_types[0].course_type, '专业类课程-学生发展模块必修课')
    assert.equal(saved.rules.course_types[0].weight, '0')
    page.respond()
    await pending
    await settle()
    assert.ok(text(page.tree).includes('本人总分75.00'))
  }
  console.log('通过：旧草稿与旧映射均在明确确认后才保存新版，取消不计算，编辑不覆盖原稿')
}

// clearSession先改变平台会话，教务运行时凭据可能稍后才重新载入。
function switchPlatformSession(user = 0) {
  page.session = (page.session || 1) + 1
  page.platformUser = user
  for (const listener of page.sessionListeners || []) listener()
  render()
}

async function checkPlatformSessionOnly(responseFirst, background) {
  const { pending } = await start()
  if (!background) page.show()
  if (responseFirst) {
    page.respond()
    await settle()
  }
  switchPlatformSession()
  assert.equal(page.user, 1, '模拟真实顺序：教务运行时账号尚未变化')
  assert.equal(page.revision, 1, '模拟真实顺序：教务凭据代际尚未变化')
  if (background) page.show()
  if (!responseFirst) page.respond()
  await pending
  await settle()
  assert.ok(!text(page.tree).includes('本人总分75.00'), '仅平台会话失效也不能显示上一会话计算结果')
  assert.ok(text(page.tree).includes('请从成绩页重新进入'), '会话变化需给出明确的返回入口')
  button('返回成绩页')
  assert.equal(page.calls, 1, '会话失效不能自动重新计算扣次')
  console.log('通过：平台会话先失效、教务凭据尚未变化，' + (background ? '后台' : '前台') + '响应' + (responseFirst ? '已到达' : '未到达'))
}

async function checkCompletedPlatformSessionInvalidation() {
  const { pending } = await start()
  page.show()
  page.respond()
  await pending
  await settle()
  assert.ok(text(page.tree).includes('本人总分75.00'))
  switchPlatformSession(2)
  assert.ok(!text(page.tree).includes('本人总分75.00'), '前台切平台账号后，应立即清除已完成的旧结果')
  assert.equal(page.calls, 1)
  console.log('通过：前台平台账号已变化、教务凭据未重载，立即清除已完成结果')
}

async function checkCompletedCredentialInvalidation(clear) {
  const { pending } = await start()
  page.show()
  page.respond()
  await pending
  await settle()
  assert.ok(text(page.tree).includes('本人总分75.00'))
  page.platformUser = page.user
  if (clear) page.user = 0
  page.revision++
  for (const listener of page.credentialListeners || []) listener()
  render()
  assert.ok(!text(page.tree).includes('本人总分75.00'), '前台凭据清除或换绑应立即清除旧结果，无需didShow')
  assert.equal(page.calls, 1)
  console.log('通过：前台教务' + (clear ? '清除' : '换绑') + '即时清除旧结果')
}

async function checkSameSessionProfileCacheRefresh() {
  const { pending } = await start()
  page.show()
  page.respond()
  await pending
  await settle()
  page.platformUser = page.user
  for (const listener of page.sessionListeners || []) listener()
  render()
  assert.ok(text(page.tree).includes('本人总分75.00'), '同平台账号的普通资料通知不能清掉已扣次结果')
  page.hide()
  page.show()
  await settle()
  assert.ok(text(page.tree).includes('本人总分75.00'), '同一会话前后台返回继续保留已完成结果')
  assert.equal(page.calls, 1)
  console.log('通过：同账号普通资料刷新和前后台切换保留已成功结果，不重新计算')
}

async function checkCountedCourseWithoutUniqueType() {
  const { pending } = await start()
  page.result = { ...result, courses: [{ course_key: 'A', course_name: '归类不同的合法课程', included: true, original_score: '60', original_credit: '3', adopted_score: '60.00', counted_credit: '3', counted_type: '', reason: '分类不同，本次计分规则一致', contribution: '20.00' }] }
  page.show()
  page.respond()
  await pending
  await settle()
  openResultCourse('归类不同的合法课程')
  const content = text(page.tree)
  assert.ok(content.includes('原始成绩 60 · 原学分 3'))
  assert.ok(content.includes('采用成绩 60.00 · 实计学分 3'))
  assert.ok(content.includes('计分类型 待确认'))
  assert.ok(content.includes('贡献 20.00'))
  assert.ok(content.includes('分类不同，本次计分规则一致'))
  console.log('通过：计分类型未唯一确定时，仍正确展示已计入的采用分、学分和贡献')
}

async function checkProfileCreationSurvivesBackground() {
  disposePage()
  page = { slots: [], storage: new Map(), calls: 0, user: 1, revision: 1 }
  render()
  page.show()
  await settle()
  button('更新学籍信息').props.onClick()
  render()
  await new Promise(resolve => setTimeout(resolve, 600))
  assert.equal(page.profileCreationKeys.length, 1)
  page.hide()
  page.respondProfileCreation()
  await settle()
  page.show()
  await settle()
  const stored = page.storage.get('academic.ranking.profile-task.1.1')
  assert.ok(stored?.id || stored?.creationKey, '创建回包在后台到达时，必须保留原任务或可恢复的创建幂等键')
  await new Promise(resolve => setTimeout(resolve, 600))
  await settle()
  assert.equal(page.storage.get('academic.ranking.profile-task.1.1')?.id, 'profile-one')
  assert.equal(new Set(page.profileCreationKeys).size, 1, '恢复任务必须复用原创建幂等键，不能再次消耗学籍创建次数')
  assert.equal(page.profileServer.size, 1)
  page.unload()
  for (const state of page.slots) state.value?.cleanup?.()
  console.log('通过：学籍创建回包前切后台，返回恢复原任务，不重复创建扣次')
}

async function checkProfileCreationSurvivesUnload() {
  disposePage()
  page = { slots: [], storage: new Map(), calls: 0, user: 1, revision: 1, profileServer: new Map(), profileCreationKeys: [] }
  render()
  page.show()
  await settle()
  button('更新学籍信息').props.onClick()
  render()
  await new Promise(resolve => setTimeout(resolve, 600))
  const respond = page.respondProfileCreation
  const { storage, profileServer, profileCreationKeys } = page
  page.unload()
  for (const state of page.slots) state.value?.cleanup?.()
  disposePage()
  page = { slots: [], storage, profileServer, profileCreationKeys, calls: 0, user: 1, revision: 1 }
  render()
  page.show()
  await settle()
  respond()
  await settle()
  await new Promise(resolve => setTimeout(resolve, 600))
  await settle()
  assert.equal(page.storage.get('academic.ranking.profile-task.1.1')?.id, 'profile-one', '重新进入页面应按先前创建幂等键取回原任务')
  assert.equal(new Set(profileCreationKeys).size, 1)
  assert.equal(profileServer.size, 1)
  page.unload()
  for (const state of page.slots) state.value?.cleanup?.()
  console.log('通过：学籍创建响应前页面卸载，重新进入仍恢复原任务')
}

async function checkProfileCreationCannotCrossSession() {
  disposePage()
  page = { slots: [], storage: new Map(), calls: 0, user: 1, revision: 1 }
  render()
  page.show()
  await settle()
  button('更新学籍信息').props.onClick()
  render()
  await new Promise(resolve => setTimeout(resolve, 600))
  switchPlatformSession(2)
  page.respondProfileCreation()
  await settle()
  page.user = 2
  page.revision = 2
  page.show()
  await settle()
  assert.ok(!page.storage.has('academic.ranking.profile-task.2.2'))
  assert.equal(page.profileCreationKeys.length, 1, '换号不能为新用户恢复旧用户的创建请求')
  assert.ok(!text(page.tree).includes('学籍获取中…'))
  page.unload()
  for (const state of page.slots) state.value?.cleanup?.()
  console.log('通过：会话切换不会将旧创建任务或幂等键迁入新账号')
}

async function checkProfileCreationQuotaFailureStopsRetry() {
  disposePage()
  page = { slots: [], storage: new Map(), calls: 0, user: 1, revision: 1,
    profileCreationFailure: Object.assign(new Error('今日学籍更新次数已用完'), { isApi: true, statusCode: 429 }) }
  render()
  page.show()
  await settle()
  button('更新学籍信息').props.onClick()
  render()
  await new Promise(resolve => setTimeout(resolve, 600))
  await settle()
  assert.ok(!page.storage.has('academic.ranking.profile-task.1.1'), '明确创建失败应清除待恢复记录，不永久自动重试')
  assert.ok(text(page.tree).includes('今日学籍更新次数已用完'))
  button('更新学籍信息')
  assert.equal(page.profileCreationKeys.length, 1)
  page.unload()
  for (const state of page.slots) state.value?.cleanup?.()
  console.log('通过：学籍次数不足清除待创建状态，不自动重复提交')
}

async function checkProfileCreationRequiresPersistentScope() {
  disposePage()
  page = { slots: [], storage: new Map(), calls: 0, user: 1, revision: 1, missingToken: true }
  render()
  page.show()
  await settle()
  button('更新学籍信息').props.onClick()
  render()
  await new Promise(resolve => setTimeout(resolve, 600))
  await settle()
  assert.equal(page.profileCreationKeys?.length || 0, 0, '没有可持久化身份域时不能发送无法恢复的创建请求')
  assert.ok(text(page.tree).includes('请重新验证教务绑定'))
  page.unload()
  for (const state of page.slots) state.value?.cleanup?.()
  console.log('通过：身份域缺失时不发送学籍创建请求，提示重新验证')
}

async function checkCompletedProfileTaskCleanup(removeFails) {
  disposePage()
  page = { slots: [], storage: new Map([['academic.ranking.profile-task.1.1', { id: 'completed-profile', user: 1, identityScopeToken: '1' }]]),
    calls: 0, user: 1, revision: 1, profileTaskState: 'succeeded', renderDuringProfileLoad: true, failTaskDeletion: removeFails }
  render()
  page.show()
  await settle()
  // 初始选项加载也会提交统计期，先模拟其正常渲染，再进入任务终态刷新。
  await new Promise(resolve => setTimeout(resolve, 50))
  await settle()
  await new Promise(resolve => setTimeout(resolve, 700))
  await settle()
  assert.ok(!text(page.tree).includes('学籍获取中…'), '成功任务不能因刷新学籍触发effect自取消或删除失败而卡在获取中')
  button('更新学籍信息')
  assert.equal(page.profileCreationKeys?.length || 0, 0, '清理完成任务不能重新POST创建任务')
  assert.ok(text(page.tree).includes('2026-11-30T01:00:00Z'), '应展示已更新的学籍时间')
  if (!removeFails) assert.ok(!page.storage.has('academic.ranking.profile-task.1.1'))
  page.unload()
  for (const state of page.slots) state.value?.cleanup?.()
  console.log('通过：学籍成功后刷新和' + (removeFails ? '删除存储失败' : '正常清理') + '均解除获取中，不重复创建')
}


async function checkNestedTypeCourseEdits() {
  disposePage()
  page = { slots: [], storage: new Map(), calls: 0, user: 1, revision: 1 }
  render()
  page.show()
  await settle()
  // 在同一类型页内先改限额，再进入单课选择，保存单课不能丢失外层未保存的规则。
  openSection('courses')
  const typeRow = flatten(page.tree).find(node => node.type === 'Button' && node.props?.className === 'ranking-type-choice' && text(node).startsWith('专业课全部计入'))
  assert.ok(typeRow)
  typeRow.props.onClick()
  render()
  const select = label => {
    const found = flatten(page.tree).find(node => node.props?.label === label)
    assert.ok(found, '应显示选择项：' + label)
    return found
  }
  select('选哪些课').props.onChange('highest')
  render()
  const limit = flatten(page.tree).find(node => node.type === 'Input' && node.props.placeholder === '最多计入多少学分')
  assert.ok(limit)
  limit.props.onInput({ detail: { value: '2.5' } })
  render()
  await button('选择课程').props.onClick()
  render()
  const firstSwitch = courseSwitch('测试课A')
  firstSwitch.props.onChange({ detail: { value: false } })
  render()
  button('保存课程选择').props.onClick()
  render()
  assert.equal(select('选哪些课').props.value, 'highest')
  assert.equal(flatten(page.tree).find(node => node.type === 'Input' && node.props.placeholder === '最多计入多少学分').props.value, '2.5')
  button('保存类型设置').props.onClick()
  render()
  const pending = button('计算排名').props.onClick()
  page.respond()
  await pending
  await settle()
  assert.deepEqual(page.computationRules.excluded_course_keys, ['A'])
  assert.equal(page.computationRules.course_types[0].selection, 'highest')
  assert.equal(page.computationRules.course_types[0].credit_limit, '2.5')
  assert.equal(page.computationRules.aggregation, 'combined')
  assert.equal(page.calls, 1)
  assert.ok(text(page.tree).includes('本人总分75.00'))
  page.unload()
  for (const state of page.slots) state.value?.cleanup?.()
  console.log('通过：类型限额与嵌套单课排除依次保存，实际计算只提交一次且保留所有选择')
}

// 同规则重算失败不能删除已成功且已计次的结果。
async function checkRecalculationKeepsPreviousResult() {
  const { pending } = await start()
  page.show(); page.respond(); await pending; await settle()
  const successfulRules = page.computationRules
  const retry = button('按最新数据重新计算').props.onClick()
  render()
  assert.ok(text(page.tree).includes('本人总分75.00'), '请求期间保留上次成功结果')
  assert.ok(text(page.tree).includes('本次排名正在更新'), '旧结果明确标记更新中')
  assert.equal(page.calls, 2)
  assert.deepEqual(page.computationRules, successfulRules)
  page.rejectCompute(); await retry; await settle()
  assert.ok(text(page.tree).includes('本人总分75.00'), '同规则重算失败后保留上次结果')
  assert.ok(text(page.tree).includes('计算暂时失败'))
  button('按最新数据重新计算')
  page.unload(); for (const state of page.slots) state.value?.cleanup?.()
  console.log('通过：同规则重新计算期间及失败后保留上次结果，不自动补发请求')
}

async function checkResultDetailsAndFilters() {
  const { pending } = await start()
  page.result = { ...result, rank: 1, participants: 11, courses: [
    {course_key:'A',course_name:'已计入课程',included:true,adopted_score:'75.00',original_score:'72',original_credit:'3',counted_credit:'3',counted_type:'专业课',attempt_evidence:['正式原始证据']},
    {course_key:'B',course_name:'已排除课程',included:false,reason:'用户排除',original_score:'80',original_credit:'2'},
    {course_key:'C',course_name:'待核对课程',included:false,reason:'学期待核对',original_score:'60',original_credit:'1'},
  ] }
  page.show(); page.respond(); await pending; await settle()
  assert.ok(!text(page.tree).includes('正式原始证据'), '结果默认收起逐课来源')
  button('查看逐课明细（3 门）').props.onClick(); render()
  assert.ok(text(page.tree).includes('已计入课程'))
  assert.ok(!text(page.tree).includes('已排除课程') && !text(page.tree).includes('待核对课程'), '默认只显示已计入课程')
  openResultCourse('已计入课程')
  assert.ok(text(page.tree).includes('原始成绩 72 · 原学分 3'))
  assert.ok(text(page.tree).includes('采用成绩 75.00 · 实计学分 3'))
  assert.ok(text(page.tree).includes('正式原始证据'))
  button('未计入 1').props.onClick(); render()
  assert.ok(text(page.tree).includes('已排除课程'))
  assert.ok(!text(page.tree).includes('正式原始证据'), '切换筛选收起上门课的来源')
  openResultCourse('已排除课程')
  assert.ok(text(page.tree).includes('用户排除'))
  button('待核对 1').props.onClick(); render()
  assert.ok(text(page.tree).includes('待核对课程'))
  assert.ok(!text(page.tree).includes('已排除课程'))
  openResultCourse('待核对课程')
  assert.ok(text(page.tree).includes('学期待核对'))
  button('收起逐课明细').props.onClick(); render()
  assert.ok(!text(page.tree).includes('学期待核对'))
  assert.equal(page.calls, 1, '明细展开和筛选均不重新计算')
  page.unload(); for (const state of page.slots) state.value?.cleanup?.()
  console.log('通过：结果明细默认收起、按计入状态筛选、逐课展开来源均不额外计算')
}

async function main() {
  await checkRecalculationKeepsPreviousResult()
  await checkResultDetailsAndFilters()
  await checkNestedTypeCourseEdits()
  await checkCompletedCredentialInvalidation(false)
  await checkCompletedCredentialInvalidation(true)
  await checkCompletedProfileTaskCleanup(false)
  await checkCompletedProfileTaskCleanup(true)
  await checkProfileCreationRequiresPersistentScope()
  await checkProfileCreationQuotaFailureStopsRetry()
  await checkProfileCreationCannotCrossSession()
  await checkProfileCreationSurvivesUnload()
  await checkProfileCreationSurvivesBackground()
  await checkSameSessionProfileCacheRefresh()
  await checkCompletedPlatformSessionInvalidation()
  for (const background of [false, true]) for (const responseFirst of [false, true]) await checkPlatformSessionOnly(responseFirst, background)
  await checkCountedCourseWithoutUniqueType()
  await checkMappingDraft()
  await checkMajorFeedback()
  await checkClassTree()
  await checkClassYearFilter()
  for (const identity of ['', '教务换绑', '平台换号']) {
    for (const responseFirst of [true, false]) await check(responseFirst, identity)
  }
  const { pending } = await start()
  page.respond()
  await settle()
  page.unload()
  await pending
  render()
  assert.ok(!text(page.tree).includes('本人总分75.00'))
  assert.equal(page.calls, 1)
  console.log('通过：页面卸载后丢弃已返回的旧结果')
}
const timeout = setTimeout(() => { throw new Error('排名页未结束正在处理的请求') }, 10000)
main().catch(error => { console.error(error); process.exitCode = 1 }).finally(() => {
  clearTimeout(timeout)
  page?.unload?.()
  for (const state of page?.slots || []) state.value?.cleanup?.()
})
