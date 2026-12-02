import { apiRequest } from '../../../api/client'
import type { components } from '../../../api/generated/schema'
import { selectAttemptPreset } from './draft'

type Schema = components['schemas']
export type Rules = Schema['RankingRankingRuleSet']
export type Options = Schema['RankingGetRankingOptionsResponse']
export type Result = Schema['RankingComputeRankingResponse']
export type Course = Schema['RankingRankingCourse']
export type Candidate = Schema['RankingActualMajorCandidate']
export type Profile = Schema['AcademicStudentProfile']
export type TypeRule = Schema['RankingCourseTypeRule']
export const rankingRepository = {
  profile: (isScopeCurrent?: () => boolean) => apiRequest<Profile>({ isScopeCurrent, path: '/api/v1/academic/student-profile' }),
  refreshProfile: (key: string, isScopeCurrent?: () => boolean) => apiRequest<Schema['AcademicCredentialHostingTask']>({ isScopeCurrent, path: '/api/v1/academic/credential-hosting/tasks', method: 'POST', idempotencyKey: key, data: { purpose: 'student_profile', idempotency_key: key } }),
  profileTask: (id: string, isScopeCurrent?: () => boolean) => apiRequest<Schema['AcademicCredentialHostingTask']>({ isScopeCurrent, path: `/api/v1/academic/credential-hosting/tasks/${encodeURIComponent(id)}` }),
  options: (scope: string, period?: Rules['period'], isScopeCurrent?: () => boolean, flags?: { auto_latest?: boolean; include_courses?: boolean }) =>
    apiRequest<Options>({
      isScopeCurrent,
      path: '/api/v1/academic/rankings/options',
      query: {
        scope,
        auto_latest: flags?.auto_latest,
        include_courses: flags?.include_courses,
        mode: period?.mode,
        periods: (period?.mode === 'academic_years'
          ? period.academic_years
          : period?.term_codes
        )?.join(','),
      },
    }),
  courses: (scope: string, period: Rules['period'], courseType: string, isScopeCurrent?: () => boolean) =>
    apiRequest<Schema['RankingListRankingCoursesResponse']>({
      isScopeCurrent,
      path: '/api/v1/academic/rankings/courses',
      query: {
        scope,
        mode: period?.mode,
        periods: (period?.mode === 'academic_years'
          ? period.academic_years
          : period?.term_codes
        )?.join(','),
        course_type: courseType,
      },
    }),
  compute: (scope: string, rules: Rules, confirmedCoursesVersion: string, isScopeCurrent?: () => boolean) =>
    apiRequest<Result>({
      isScopeCurrent,
      path: '/api/v1/academic/rankings/computations',
      method: 'POST',
      data: { scope: { population: { kind: scope } }, rules: { ...rules, attempts: selectAttemptPreset(rules.attempts, rules.attempts?.preset || 'current') }, confirmed_courses_version: confirmedCoursesVersion },
    }),
  candidates: (isScopeCurrent?: () => boolean) =>
    apiRequest<Schema['RankingListActualMajorCandidatesResponse']>({
      isScopeCurrent,
      path: '/api/v1/academic/rankings/actual-major/candidates',
    }),
  actualMajor: (isScopeCurrent?: () => boolean) => apiRequest<Schema['RankingGetActualMajorResponse']>({ isScopeCurrent, path: '/api/v1/academic/rankings/actual-major' }),
  saveMajor: (target: string, expectedRevision: string, isScopeCurrent?: () => boolean) =>
    apiRequest<Schema['RankingSaveActualMajorResponse']>({
      isScopeCurrent,
      path: '/api/v1/academic/rankings/actual-major',
      method: 'PUT',
      data: { target_group_key: target, expected_revision: expectedRevision },
    }),
}
