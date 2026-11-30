import type { Candidate } from './repository'

// rankingClassTree 只使用契约中的学院与班级字段，旧展示标签不参与分组。
export function rankingClassTree(candidates: Candidate[], query = '') {
  const search = query.trim().toLocaleLowerCase()
  const groups = new Map<string, Candidate[]>()
  for (const candidate of candidates) {
    const college = candidate.college?.trim()
    const className = candidate.class_name?.trim()
    if (!college || !className || !candidate.group_key) continue
    if (search && !college.toLocaleLowerCase().includes(search) && !className.toLocaleLowerCase().includes(search)) continue
    groups.set(college, [...(groups.get(college) || []), candidate])
  }
  return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b, 'zh-CN')).map(([college, classes]) => ({
    college,
    classes: classes.sort((a, b) => (a.class_name || '').localeCompare(b.class_name || '', 'zh-CN') || (a.group_key || '').localeCompare(b.group_key || '')),
  }))
}
