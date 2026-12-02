import {
  readStoredAcademicCredential,
  removeStoredAcademicCredential,
  writeStoredAcademicCredential,
  type StoredAcademicCredential,
} from './academic-credential-storage'
import { invalidateSharedResourceGroup } from '../state/shared-resource'

export type AcademicCredential = {
  studentNo: string
  password: string
  educationLevel: AcademicEducationLevel
  /** 身份绑定随机 token，作为持久化缓存作用域，避免学号以明文持久化。旧数据可能缺失。 */
  identityScopeToken?: string
}

export type AcademicEducationLevel = 'undergraduate' | 'graduate'

export class AcademicCredentialMissingError extends Error {
  constructor() {
    super('请重新绑定教务账号')
    Object.setPrototypeOf(this, AcademicCredentialMissingError.prototype)
    this.name = 'AcademicCredentialMissingError'
  }
}

const credentialsByUser = new Map<number, AcademicCredential>()
let activeUserId = 0
// 凭证单调代际：每次保存或清除凭证时递增。发起请求时捕获该代际，返回
// 认证失败时只在代际未变时清除，避免旧身份/旧密码请求清除刚保存的新凭证。
let credentialRevision = 0

export const getCredentialRevision = () => credentialRevision

const credentialListeners = new Set<() => void>()

// subscribeAcademicCredential 订阅已发布的凭据变更，普通教务缓存刷新不属于身份变更。
export const subscribeAcademicCredential = (listener: () => void) => {
  credentialListeners.add(listener)
  return () => { credentialListeners.delete(listener) }
}

const notifyCredentialChange = () => {
  invalidateSharedResourceGroup('academic', { clearData: false })
  credentialListeners.forEach(listener => {
    try { listener() } catch { /* 已提交的凭据状态不能被页面监听异常回滚，也不能阻断其他监听。 */ }
  })
}

const validUserId = (value: number) => Number.isSafeInteger(value) && value > 0

const generateIdentityScopeToken = (): string => {
  const now = Date.now().toString(36)
  const rand1 = Math.random().toString(36).slice(2)
  const rand2 = Math.random().toString(36).slice(2)
  return `${now}-${rand1}-${rand2}`
}

export const isAcademicEducationLevel = (
  value: unknown,
): value is AcademicEducationLevel => (
  value === 'undergraduate' || value === 'graduate'
)

const clearRuntimeCredentials = () => {
  credentialsByUser.clear()
  activeUserId = 0
}

const isAcademicCredential = (value: unknown): value is AcademicCredential => {
  if (!value || typeof value !== 'object') return false
  const credential = value as Partial<AcademicCredential>
  return (
    typeof credential.studentNo === 'string'
    && !!credential.studentNo.trim()
    && typeof credential.password === 'string'
    && !!credential.password
    && isAcademicEducationLevel(credential.educationLevel)
  )
}

const isStoredAcademicCredential = (
  value: unknown,
): value is StoredAcademicCredential => {
  if (!value || typeof value !== 'object') return false
  const stored = value as Partial<StoredAcademicCredential>
  return (
    stored.version === 1
    && typeof stored.platformUserId === 'number'
    && validUserId(stored.platformUserId)
    && isAcademicCredential(stored.credential)
  )
}

const restoreAcademicCredential = (platformUserId: number) => {
  const stored = readStoredAcademicCredential()
  if (!isStoredAcademicCredential(stored)) {
    if (stored) removeStoredAcademicCredential()
    return null
  }
  if (stored.platformUserId !== platformUserId) {
    removeStoredAcademicCredential()
    return null
  }

  const token = typeof stored.credential.identityScopeToken === 'string' && stored.credential.identityScopeToken.trim()
    ? stored.credential.identityScopeToken : generateIdentityScopeToken()
  const credential: AcademicCredential = {
    studentNo: stored.credential.studentNo.trim(),
    password: stored.credential.password,
    educationLevel: stored.credential.educationLevel,
    identityScopeToken: token,
  }
  if (stored.credential.identityScopeToken !== token) {
    // 旧凭据必须先获得稳定的持久身份域，失败时不能发布只有运行时可用的新身份。
    writeStoredAcademicCredential({ ...stored, credential: { ...stored.credential, identityScopeToken: token } })
  }
  credentialsByUser.set(platformUserId, credential)
  activeUserId = platformUserId
  return credential
}

export const getActiveAcademicUserId = () => (
  activeUserId && credentialsByUser.has(activeUserId) ? activeUserId : 0
)

export const saveAcademicCredential = (
  platformUserId: number,
  credential: AcademicCredential,
) => {
  if (!validUserId(platformUserId)) {
    throw new Error('无法识别当前平台账号')
  }
  const studentNo = credential.studentNo.trim()
  if (
    !studentNo
    || !credential.password
    || !isAcademicEducationLevel(credential.educationLevel)
  ) {
    throw new Error('教务账号、密码或学生类型无效')
  }

  // 小程序运行期间若平台账号发生切换，不能让新账号复用旧账号的凭据。
  if (activeUserId && activeUserId !== platformUserId) clearAcademicCredential()

  const normalizedCredential: AcademicCredential = {
    studentNo,
    password: credential.password,
    educationLevel: credential.educationLevel,
    identityScopeToken: generateIdentityScopeToken(),
  }
  // 持久化成功才发布新凭据与代际；同账号保存失败继续保留原来可用的身份。
  writeStoredAcademicCredential({
    version: 1,
    platformUserId,
    credential: normalizedCredential,
  })
  credentialsByUser.set(platformUserId, normalizedCredential)
  activeUserId = platformUserId
  credentialRevision += 1
  notifyCredentialChange()
}

export const loadAcademicCredential = (platformUserId: number): AcademicCredential => {
  if (!validUserId(platformUserId)) throw new AcademicCredentialMissingError()

  if (activeUserId && activeUserId !== platformUserId) {
    clearAcademicCredential()
    throw new AcademicCredentialMissingError()
  }

  const credential = credentialsByUser.get(platformUserId)
    || restoreAcademicCredential(platformUserId)
  if (!credential) throw new AcademicCredentialMissingError()

  activeUserId = platformUserId
  return { ...credential }
}

export const hasAcademicCredential = (platformUserId: number) => {
  try {
    loadAcademicCredential(platformUserId)
    return true
  } catch {
    return false
  }
}

export const clearAcademicCredential = (platformUserId?: number) => {
  if (!platformUserId) {
    clearRuntimeCredentials()
    removeStoredAcademicCredential()
    credentialRevision += 1
    notifyCredentialChange()
    return
  }
  if (!validUserId(platformUserId)) return

  credentialsByUser.delete(platformUserId)
  if (activeUserId === platformUserId) activeUserId = 0
  credentialRevision += 1
  const stored = readStoredAcademicCredential()
  if (
    !isStoredAcademicCredential(stored)
    || stored.platformUserId === platformUserId
  ) {
    removeStoredAcademicCredential()
  }
  notifyCredentialChange()
}
