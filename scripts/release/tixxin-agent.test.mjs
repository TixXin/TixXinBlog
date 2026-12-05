/** @file tixxin-agent.test.mjs @description 宿主机 tixxin agent __run 安全校验、SemVer 比较、冷却期、锁冲突与退出码判定测试 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmod, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'

const repoRoot = resolve(fileURLToPath(new URL('../..', import.meta.url)))
const tixxinSource = join(repoRoot, 'deploy/tixxin')
const agentComposeSource = join(repoRoot, 'deploy/compose.agent.yaml')

async function createInstallFixture(version = '0.6.0-beta.1', enabled = true) {
  const dir = await mkdtemp(join(tmpdir(), 'tixxin-agent-test-'))
  await mkdir(join(dir, 'deploy'), { recursive: true })
  await mkdir(join(dir, 'var/upgrade/request'), { recursive: true })
  await mkdir(join(dir, 'bin'), { recursive: true })
  await copyFile(tixxinSource, join(dir, 'deploy/tixxin'))
  await chmod(join(dir, 'deploy/tixxin'), 0o755)
  await copyFile(agentComposeSource, join(dir, 'deploy/compose.agent.yaml'))
  await writeFile(join(dir, 'compose.production.yaml'), 'services: {}\n')
  await writeFile(
    join(dir, '.env'),
    [
      'RELEASE_PROJECT=tixxin-test',
      `RELEASE_VERSION=${version}`,
      `TIXXIN_WEB_UPGRADE_ENABLED=${enabled ? 'true' : 'false'}`,
      'TIXXIN_MODE=direct',
    ].join('\n') + '\n',
    { mode: 0o600 },
  )
  // 轻量 docker stub，避免依赖真实 Docker 守护进程。
  const dockerStub = join(dir, 'bin/docker')
  await writeFile(dockerStub, '#!/usr/bin/env bash\nexit 0\n', { mode: 0o755 })
  return dir
}

async function writeRequest(dir, payload) {
  await writeFile(join(dir, 'var/upgrade/request/request.json'), JSON.stringify(payload, null, 2))
}

function runAgent(dir, updateCmd) {
  return spawnSync(join(dir, 'deploy/tixxin'), ['agent', '__run'], {
    env: {
      ...process.env,
      PATH: `${join(dir, 'bin')}:${process.env.PATH ?? ''}`,
      TIXXIN_DIR: dir,
      ...(updateCmd ? { TIXXIN_AGENT_UPDATE_CMD: updateCmd } : {}),
    },
    encoding: 'utf8',
  })
}

async function readStatus(dir) {
  return JSON.parse(await readFile(join(dir, 'var/upgrade/status.json'), 'utf8'))
}

test('agent status 生成干净的 systemd 单元名，不带末尾连字符', async () => {
  const dir = await createInstallFixture('0.6.0', false)
  try {
    const res = spawnSync(join(dir, 'deploy/tixxin'), ['agent', 'status'], {
      env: { ...process.env, PATH: `${join(dir, 'bin')}:${process.env.PATH ?? ''}`, TIXXIN_DIR: dir },
      encoding: 'utf8',
    })
    assert.equal(res.status, 0)
    assert.match(res.stdout, /^systemd 单元：tixxin-upgrade-tixxin-test\.path$/m)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('拒绝非法版本号（含命令注入尝试）、降级与同版本请求', async () => {
  const dir = await createInstallFixture('0.6.0')
  const marker = join(dir, 'should-not-run')
  const stub = join(dir, 'bin/stub-update')
  await writeFile(stub, `#!/usr/bin/env bash\ntouch "${marker}"\n`, { mode: 0o755 })
  try {
    await writeRequest(dir, { requestId: randomUUID(), targetVersion: '0.7.0; touch pwned' })
    let res = runAgent(dir, stub)
    assert.equal(res.status, 1)
    let status = await readStatus(dir)
    assert.equal(status.state, 'failed')
    assert.equal(status.stage, 'validating')
    assert.match(status.error, /不合法/)

    await writeRequest(dir, { requestId: randomUUID(), targetVersion: '0.5.9' })
    res = runAgent(dir, stub)
    assert.equal(res.status, 1)
    status = await readStatus(dir)
    assert.equal(status.state, 'failed')
    assert.match(status.error, /更高版本/)

    await writeRequest(dir, { requestId: randomUUID(), targetVersion: '0.6.0' })
    res = runAgent(dir, stub)
    assert.equal(res.status, 1)
    status = await readStatus(dir)
    assert.equal(status.state, 'failed')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('锁冲突拒绝执行，成功升级写 succeeded 并启用 10 分钟冷却，失败退出码严格报 failed', async () => {
  const dir = await createInstallFixture('0.6.0-beta.1')
  const okStub = join(dir, 'bin/stub-ok')
  const failStub = join(dir, 'bin/stub-fail')
  await writeFile(
    okStub,
    '#!/usr/bin/env bash\necho "开始完整备份"\necho "执行数据库迁移…"\necho "升级完成：$1"\nexit 0\n',
    { mode: 0o755 },
  )
  await writeFile(failStub, '#!/usr/bin/env bash\necho "拉取镜像失败"\nexit 42\n', { mode: 0o755 })

  try {
    // 1. 已有锁时拒绝
    await mkdir(join(dir, '.tixxin.lock'))
    await writeRequest(dir, { requestId: randomUUID(), targetVersion: '0.6.0' })
    let res = runAgent(dir, okStub)
    assert.equal(res.status, 1)
    let status = await readStatus(dir)
    assert.equal(status.state, 'failed')
    assert.match(status.error, /维护任务/)
    await rm(join(dir, '.tixxin.lock'), { recursive: true })

    // 2. 非零退出码严格判失败，绝不误报成功
    const failId = randomUUID()
    await writeRequest(dir, { requestId: failId, targetVersion: '0.6.0-beta.2' })
    res = runAgent(dir, failStub)
    assert.equal(res.status, 42)
    status = await readStatus(dir)
    assert.equal(status.requestId, failId)
    assert.equal(status.state, 'failed')
    assert.equal(status.exitCode, 42)
    assert.match(status.error, /rollback 0\.6\.0-beta\.1/)

    // 3. 正式版 0.6.0 > 0.6.0-beta.1，成功执行并同步日志
    const okId = randomUUID()
    await writeRequest(dir, { requestId: okId, targetVersion: '0.6.0' })
    res = runAgent(dir, okStub)
    assert.equal(res.status, 0)
    status = await readStatus(dir)
    assert.equal(status.requestId, okId)
    assert.equal(status.state, 'succeeded')
    assert.equal(status.stage, 'ready')
    assert.equal(status.exitCode, 0)
    assert.ok(status.lastSucceededAt)
    const log = await readFile(join(dir, 'var/upgrade/upgrade.log'), 'utf8')
    assert.match(log, /升级完成：0\.6\.0/)

    // 4. 冷却期内再次请求被拒绝
    await writeRequest(dir, { requestId: randomUUID(), targetVersion: '0.6.1' })
    res = runAgent(dir, okStub)
    assert.equal(res.status, 1)
    status = await readStatus(dir)
    assert.equal(status.state, 'failed')
    assert.match(status.error, /冷却期/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
