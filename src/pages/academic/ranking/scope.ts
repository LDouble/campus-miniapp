import type { rankingRepository, Options, Rules } from './repository'
import { incompletePeriod, latestOwnPeriod } from './draft'

type ScopeSource = Pick<typeof rankingRepository, 'options' | 'courses'>

// readStableRankingScope 只在选项与所有单课列表属于同一数据视图时交付可保存的规则范围。
export async function readStableRankingScope(
  source: ScopeSource,
  scope: string,
  selectedPeriod: Rules['period'],
  educationLevel: string,
  previousRules: (options: Options, period: Rules['period']) => Rules,
  isScopeCurrent: () => boolean,
): Promise<{ options: Options; period: Rules['period']; previous: Rules; keys: string[] }> {
  for (let attempt = 0; attempt < 3; attempt++) {
    let options = await source.options(scope, selectedPeriod, isScopeCurrent)
    let period = selectedPeriod
    if (!period) {
      period = latestOwnPeriod(options, educationLevel)
      if (period?.term_codes?.length) {
        const discoveryVersion = options.versions?.view_version
        options = await source.options(scope, period, isScopeCurrent)
        if (options.versions?.view_version !== discoveryVersion) continue
      }
    }
    const version = options.versions?.view_version
    if (!version) throw new Error('排名范围版本缺失，请重新加载后重试')
    const previous = previousRules(options, period)
    // 尚未选完的范围只交付学期元数据，不修改既有课程规则。
    if (incompletePeriod(period)) return { options, period, previous, keys: [] }
    const keys: string[] = []
    const needed = new Set([
      ...(previous.excluded_course_keys || []),
      ...(previous.type_overrides || []).map(o => o.course_key || ''),
    ])
    const types = options.course_types || []
    let changed = false
    let readCourseLists = false
    for (let start = 0; start < types.length && needed.size; start += 3) {
      readCourseLists = true
      const lists = await Promise.all(types.slice(start, start + 3).map(type =>
        source.courses(scope, period, type.course_type || '', isScopeCurrent)))
      if (lists.some(list => list.versions?.view_version !== version)) { changed = true; break }
      for (const list of lists) for (const course of list.courses || []) {
        const key = course.course_key || ''
        keys.push(key)
        needed.delete(key)
      }
    }
    if (changed) continue
    // 没有跨接口读取课程清单时，第一次选项响应就是完整范围，无需再请求一次。
    if (!readCourseLists) return { options, period, previous, keys }
    const verified = await source.options(scope, period, isScopeCurrent)
    if (verified.versions?.view_version !== version) continue
    return { options, period, previous, keys }
  }
  throw new Error('排名数据持续变化，请重新加载后确认课程范围')
}
