import type { Candidate } from './repository'

// rankingClassYears 从合法候选的班名提取年级，缺少年份的班级单独保留。
export function rankingClassYears(candidates: Candidate[]) {
  const years = new Set<string>()
  let unknown = false
  for (const candidate of candidates) {
    if (!candidate.college?.trim() || !candidate.class_name?.trim() || !candidate.group_key) continue
    const year = /([0-9]{2})$/.exec(candidate.class_name.trim())?.[1]
    if (year) years.add(year)
    else unknown = true
  }
  return [
    { value: '', label: '全部年级' },
    ...[...years].sort().reverse().map(value => ({ value, label: `${value}级` })),
    ...(unknown ? [{ value: 'unknown', label: '未标注年级' }] : []),
  ]
}

// rankingClassTree 只使用契约中的学院与班级字段，旧展示标签不参与分组。
export function rankingClassTree(candidates: Candidate[], query = '', year = '') {
  const search = query.trim().toLocaleLowerCase()
  const groups = new Map<string, Candidate[]>()
  for (const candidate of candidates) {
    const college = candidate.college?.trim()
    const className = candidate.class_name?.trim()
    if (!college || !className || !candidate.group_key) continue
    const classYear = /([0-9]{2})$/.exec(className)?.[1] || 'unknown'
    if (year && classYear !== year) continue
    if (search && !college.toLocaleLowerCase().includes(search) && !className.toLocaleLowerCase().includes(search)) continue
    groups.set(college, [...(groups.get(college) || []), candidate])
  }
  return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b, 'zh-CN')).map(([college, classes]) => ({
    college,
    classes: classes.sort((a, b) => (a.class_name || '').localeCompare(b.class_name || '', 'zh-CN') || (a.group_key || '').localeCompare(b.group_key || '')),
  }))
}
