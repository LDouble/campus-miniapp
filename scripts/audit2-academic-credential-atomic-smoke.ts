import { strict as assert } from 'node:assert'

let stored: unknown
let writeFailure = false
let readFailure = false
let removeFailure = false
let writes = 0
let invalidations = 0
const storagePath = require.resolve('../src/api/academic-credential-storage')
require.cache[storagePath] = {
  id: storagePath, filename: storagePath, loaded: true, children: [], paths: [], exports: {
    readStoredAcademicCredential: () => readFailure ? null : stored,
    writeStoredAcademicCredential: (value: unknown) => {
      if (writeFailure) throw new Error('storage full')
      writes++
      stored = JSON.parse(JSON.stringify(value))
    },
    removeStoredAcademicCredential: () => { if (!removeFailure) stored = null },
  },
} as NodeModule
const resourcePath = require.resolve('../src/state/shared-resource')
require.cache[resourcePath] = { id: resourcePath, filename: resourcePath, loaded: true, children: [], paths: [],
  exports: { invalidateSharedResourceGroup: () => { invalidations++ } },
} as NodeModule
const path = require.resolve('../src/api/academic-credential')
function reload() {
  delete require.cache[path]
  return require(path) as typeof import('../src/api/academic-credential')
}
const original = { studentNo: '20260001', password: 'original-password', educationLevel: 'undergraduate' as const }
const next = { studentNo: '20260002', password: 'next-password', educationLevel: 'graduate' as const }

for (const invalidToken of [undefined, '', '   ', null, 7]) {
  writeFailure = false
  stored = { version: 1, platformUserId: 1, credential: { ...original, identityScopeToken: invalidToken } }
  writes = 0
  let credentialApi = reload()
  const loaded = credentialApi.loadAcademicCredential(1)
  assert.ok(loaded.identityScopeToken?.trim(), '旧凭据必须迁移成可持久化的身份域')
  assert.equal(writes, 1)
  assert.deepEqual({ ...loaded, identityScopeToken: undefined }, { ...original, identityScopeToken: undefined })
  assert.equal(credentialApi.loadAcademicCredential(1).identityScopeToken, loaded.identityScopeToken)
  credentialApi = reload()
  assert.equal(credentialApi.loadAcademicCredential(1).identityScopeToken, loaded.identityScopeToken, '进程重启不得改变已迁移的身份域')
  assert.equal(writes, 1, '有效域不重复迁移或写入')
}

stored = { version: 1, platformUserId: 1, credential: { ...original, identityScopeToken: ' keep-existing-token ' } }
writes = 0
assert.equal(reload().loadAcademicCredential(1).identityScopeToken, ' keep-existing-token ', '既有非空身份域原文保持，不迁移其持久偏好')
assert.equal(writes, 0)

stored = { version: 1, platformUserId: 1, credential: original }
writeFailure = true
let credentialApi = reload()
assert.throws(() => credentialApi.loadAcademicCredential(1), /storage full/)
assert.equal(credentialApi.getActiveAcademicUserId(), 0, '迁移持久化失败不能发布运行时凭据')
assert.equal(credentialApi.getCredentialRevision(), 0)
writeFailure = false
assert.ok(credentialApi.loadAcademicCredential(1).identityScopeToken)

stored = { version: 1, platformUserId: 1, credential: { ...original, identityScopeToken: 'stable' } }
readFailure = true
credentialApi = reload()
assert.throws(() => credentialApi.loadAcademicCredential(1), credentialApi.AcademicCredentialMissingError)
assert.equal(credentialApi.getActiveAcademicUserId(), 0)
readFailure = false
assert.equal(credentialApi.loadAcademicCredential(1).identityScopeToken, 'stable')

credentialApi = reload()
credentialApi.saveAcademicCredential(1, original)
const previous = credentialApi.loadAcademicCredential(1)
const revision = credentialApi.getCredentialRevision()
const priorStored = JSON.stringify(stored)
const priorInvalidations = invalidations
writeFailure = true
assert.throws(() => credentialApi.saveAcademicCredential(1, next), /storage full/)
assert.deepEqual(credentialApi.loadAcademicCredential(1), previous, '同账号保存失败必须保留旧运行时身份')
assert.equal(credentialApi.getCredentialRevision(), revision)
assert.equal(JSON.stringify(stored), priorStored)
assert.equal(invalidations, priorInvalidations)

assert.throws(() => credentialApi.saveAcademicCredential(2, next), /storage full/)
assert.equal(credentialApi.getActiveAcademicUserId(), 0, '跨账号失败也必须撤销旧运行时权威')
assert.ok(credentialApi.getCredentialRevision() > revision, '清除跨账号身份必须推进代际，旧请求不能重新变有效')
assert.throws(() => credentialApi.loadAcademicCredential(2), credentialApi.AcademicCredentialMissingError)

writeFailure = false
credentialApi.saveAcademicCredential(1, original)
removeFailure = true
writeFailure = true
assert.throws(() => credentialApi.saveAcademicCredential(2, next), /storage full/)
assert.equal(credentialApi.getActiveAcademicUserId(), 0)
assert.throws(() => credentialApi.loadAcademicCredential(2), credentialApi.AcademicCredentialMissingError, '清理存储失败时，新账号仍不能借用旧账号凭据')
removeFailure = false
writeFailure = false
credentialApi.saveAcademicCredential(2, next)
assert.deepEqual({ ...credentialApi.loadAcademicCredential(2), identityScopeToken: undefined }, { ...next, identityScopeToken: undefined })
console.log('旧身份域一次性迁移、持久化失败不发布、同账号保存原子性及跨账号失效保护通过')

// 真实凭据 API 以发布后的状态通知；异常监听不能阻断提交与其他页面监听。
writeFailure = false
stored = null
credentialApi = reload()
const changes: { owner: number; revision: number }[] = []
const stopBrokenListener = credentialApi.subscribeAcademicCredential(() => { throw new Error('page unmounted') })
const stopListener = credentialApi.subscribeAcademicCredential(() => {
  changes.push({ owner: credentialApi.getActiveAcademicUserId(), revision: credentialApi.getCredentialRevision() })
})
credentialApi.saveAcademicCredential(1, original)
assert.deepEqual(changes, [{ owner: 1, revision: 1 }])
credentialApi.loadAcademicCredential(1)
assert.equal(changes.length, 1, '同身份正常读取不发布假变更')
writeFailure = true
assert.throws(() => credentialApi.saveAcademicCredential(1, next), /storage full/)
assert.equal(changes.length, 1, '未提交的同owner写失败不得通知身份变更')
writeFailure = false
credentialApi.saveAcademicCredential(1, next)
assert.deepEqual(changes[1], { owner: 1, revision: 2 }, '同owner换绑通知时必须已经发布新代际')
assert.throws(() => credentialApi.loadAcademicCredential(2), credentialApi.AcademicCredentialMissingError)
assert.deepEqual(changes[2], { owner: 0, revision: 3 }, '跨owner加载拒绝必须即时通知撤销')
credentialApi.saveAcademicCredential(2, next)
credentialApi.clearAcademicCredential(2)
assert.deepEqual(changes.at(-1), { owner: 0, revision: 5 })
stopBrokenListener()
stopListener()
console.log('凭据保存、清除、跨owner拒绝均在权威发布后通知；读缓存及保存失败不通知，通过')
