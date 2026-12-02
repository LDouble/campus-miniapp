import type { rankingRepository, Options, Rules } from './repository'
import { incompletePeriod } from './draft'

type ScopeSource = Pick<typeof rankingRepository, 'options'>

// readStableRankingScope 使用单次选项响应内的统计期和课程清单核对草稿，避免跨请求混合视图。
export async function readStableRankingScope(
  source: ScopeSource,
  scope: string,
  selectedPeriod: Rules['period'],
  _educationLevel: string,
  previousRules: (options: Options, period: Rules['period']) => Rules,
  isScopeCurrent: () => boolean,
): Promise<{ options: Options; period: Rules['period']; previous: Rules; keys: string[] }> {
  const options = await source.options(scope, selectedPeriod, isScopeCurrent, { auto_latest: !selectedPeriod, include_courses: true })
  if (!isScopeCurrent()) throw new Error('排名请求作用域已失效')
  if (!options.versions?.view_version) throw new Error('排名范围版本缺失，请重新加载后重试')
  if (!selectedPeriod && !options.resolved_period) throw new Error('排名统计期缺失，请重新加载后重试')
  const period = options.resolved_period || selectedPeriod
  const previous = previousRules(options, period)
  if (incompletePeriod(period)) return { options, period, previous, keys: [] }
  if (!Array.isArray(options.visible_courses)) throw new Error('排名课程清单缺失，请重新加载后重试')
  return { options, period, previous, keys: options.visible_courses.map(course => course.course_key || '').filter(Boolean) }
}
