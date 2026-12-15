import { mkdirSync, statSync } from 'node:fs'
import { requireRunner, assertDeployedRevision, assertNoNewErrors, collectKnownBattleDestinations } from './runner-policy.mjs'
import { execSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, rmdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const action = process.argv[2]
const serviceName = 'toolsbot'
const envFilePath = '.env.prod'
const envKeys = [
  'DISCORD_TOKEN',
  'CLIENT_ID',
  'TRACKERAI_CLOUD_AI_ENDPOINT',
  'TRACKERAI_CLOUD_AI_API_KEY',
  'TRACKERAI_CLOUD_REASONING_MODEL',
  'TRACKERAI_CLOUD_FALLBACK_REASONING_MODEL',
  'APPWRITE_ENDPOINT',
  'APPWRITE_PROJECT_ID',
  'APPWRITE_API_KEY',
  'APPWRITE_CLOUD_DATABASE_ID',
  'APPWRITE_SETTINGS_DATABASE_ID',
  'APPWRITE_SETTINGS_COLLECTION_ID',
  'APPWRITE_MODULES_COLLECTION_ID',
  'APPWRITE_LABS_COLLECTION_ID',
  'APPWRITE_BOTS_COLLECTION_ID',
  'APPWRITE_WORKSHOP_COLLECTION_ID',
  'APPWRITE_CHART_COLLECTION_ID',
  'APPWRITE_STONE_COLLECTION_ID',
  'APPWRITE_THORNS_COLLECTION_ID',
  'APPWRITE_REMIND_COLLECTION_ID',
  'APPWRITE_CHECKLIST_COLLECTION_ID',
  'TRACKERAI_KB_STORAGE_BUCKET_ID',
  'TRACKERAI_KB_VERSION_FILE_ID',
  'TRACKERAI_KB_METADATA_FILE_ID',
  'TRACKERAI_KB_CHUNKS_FILE_ID',
  'TRACKERAI_KB_INDEX_FILE_ID',
]
const platformRegistry = getEnv('TMRXJD_PLATFORM_REGISTRY', 'https://npm.pkg.github.com')

function getEnv(name, fallback = '') {
  const value = process.env[name]
  return typeof value === 'string' ? value.trim() : fallback
}

function run(command, options = {}) {
  execSync(command, {
    stdio: 'inherit',
    env: process.env,
    ...options,
  })
}

function writeEnvFile() {
  const lines = [
    'NODE_ENV=production',
    'DEPLOYMENT_MODE=prod',
    `SERVICE_NAME=${getEnv('SERVICE_NAME', serviceName)}`,
  ]
  const platformVersion = getEnv('PLATFORM_VERSION')
  if (platformVersion) {
    lines.push(`PLATFORM_VERSION=${platformVersion}`)
  }
  for (const key of envKeys) {
    const value = getEnv(key)
    if (value) {
      lines.push(`${key}=${value}`)
    }
  }
  writeFileSync(envFilePath, `${lines.join('\n')}\n`, 'utf8')
}

/**
 * A restart only picks up new code if dist/ was rebuilt first, and `pm2 restart --update-env`
 * does not re-read ecosystem.config.cjs, so changes there never applied.
 * Every activation rebuilds the pushed sources; local build-skip overrides are disabled.
 */
function activateService() {
  const sha = requireRunner()
  const previous = readPm2Service()
  const errorPath = previous?.pm2_env?.pm_err_log_path
  let errorBytes = 0
  let knownBattleDestinations = []
  try { errorBytes = statSync(errorPath).size } catch { /* first activation */ }
  try { knownBattleDestinations = collectKnownBattleDestinations(readFileSync(errorPath, 'utf8')) } catch { /* no prior log */ }
  mkdirSync('.data', { recursive: true })
  writeFileSync('.data/deployment-receipt.json', JSON.stringify({ sha, previousPid: previous?.pid ?? null, startedAt: Date.now(), errorPath, errorBytes, knownBattleDestinations }))
  process.env.DEPLOYED_GIT_SHA = sha
  {
    // In-place compile rather than `build` (which rimrafs dist first): the running bot may
    // lazy-load modules and must not find dist/ missing mid-deploy.
    run('pnpm run build:refresh')
  }
  run(`pm2 startOrRestart ecosystem.config.cjs --only ${serviceName} --env production --update-env`)
}

/**
 * Runs the test suite from a throwaway checkout instead of this folder.
 *
 * Every bot resolves its data (.data, data/, sqlite files) relative to the working directory,
 * and this folder is the live bot's. Tests that touch storage would otherwise read and write
 * production state; one did, and drained a real user's pending cloud write through a mock.
 * A detached git worktree is a clean checkout of exactly what is committed (no .env, no data),
 * node_modules is linked in, and vitest is invoked directly so no pretest hook can touch it.
 */
function runIsolatedTests() {
  const scratch = mkdtempSync(join(tmpdir(), `${serviceName}-ci-`))
  const checkout = join(scratch, 'repo')
  const linkedModules = join(checkout, 'node_modules')
  try {
    run(`git worktree add --detach "${checkout}" HEAD`)
    symlinkSync(resolve('node_modules'), linkedModules, 'junction')
    run('node node_modules/vitest/vitest.mjs run', { cwd: checkout })
  } finally {
    try {
      // Remove the link itself first so deleting the checkout can never follow it into node_modules.
      rmdirSync(linkedModules)
    } catch {
      // Not created, or already gone.
    }
    try {
      run(`git worktree remove --force "${checkout}"`, { stdio: 'ignore' })
    } catch {
      // Fall through to deleting the directory and pruning the stale registration.
    }
    rmSync(scratch, { recursive: true, force: true })
    try {
      run('git worktree prune', { stdio: 'ignore' })
    } catch {
      // Best effort.
    }
  }
}

function readPm2Service() {
  const raw = execSync('pm2 jlist', { encoding: 'utf8', env: process.env, maxBuffer: 64 * 1024 * 1024 })
  // pm2 prints banners ahead of the JSON ("[PM2] ..." when its daemon starts or a locally installed
  // pm2 is newer than the running daemon), so the array cannot be found by its first '['. The
  // JSON array is the one that opens a line with an object or closes immediately.
  const start = raw.search(/^\[\s*(\{|\])/m)
  if (start < 0) {
    throw new Error(`Could not find the JSON list in pm2 jlist output:
${raw.slice(0, 600)}`)
  }
  const list = JSON.parse(raw.slice(start))
  return list.find((entry) => entry.name === serviceName)
}

function tailFile(path, bytes = 6000) {
  try {
    const text = readFileSync(path, 'utf8')
    return text.slice(-bytes)
  } catch {
    return '(log unavailable)'
  }
}

/**
 * A green "activate" only means pm2 accepted the command. A bot that crashes on startup
 * restarts in a loop and still looks fine a second later, so watch it for a while: it must
 * stay online and not restart. Fails the deploy (with the error log tail) if it does not.
 */
async function verifyService() {
  const seconds = Number(getEnv('DEPLOY_VERIFY_SECONDS', '30'))
  const first = readPm2Service()
  if (!first) {
    throw new Error(`${serviceName} is not registered with pm2 after activation`)
  }

  const baselineRestarts = first.pm2_env.restart_time
  const deadline = Date.now() + seconds * 1000
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 3000))
    const current = readPm2Service()
    const problem = !current
      ? 'disappeared from pm2'
      : current.pm2_env.status !== 'online'
        ? `status is ${current.pm2_env.status}`
        : current.pm2_env.restart_time > baselineRestarts
          ? `restarted ${current.pm2_env.restart_time - baselineRestarts} time(s)`
          : null
    if (problem) {
      const errorLog = current?.pm2_env?.pm_err_log_path ?? first.pm2_env.pm_err_log_path
      throw new Error(`${serviceName} is unhealthy after deploy: ${problem}.\n\nLast error log lines:\n${tailFile(errorLog)}`)
    }
  }

  const finalState = readPm2Service()
  const receipt = JSON.parse(readFileSync('.data/deployment-receipt.json', 'utf8'))
  const readiness = JSON.parse(readFileSync('.data/memory-telemetry.json', 'utf8'))
  assertDeployedRevision(finalState, receipt, requireRunner(), readiness)
  const errorPath = finalState.pm2_env.pm_err_log_path
  const errors = readFileSync(errorPath, 'utf8')
  const priorBytes = errorPath === receipt.errorPath ? receipt.errorBytes : 0
  const retainedWarnings = assertNoNewErrors(Buffer.from(errors).subarray(priorBytes).toString('utf8'), receipt.knownBattleDestinations)
  for (const warning of retainedWarnings) process.stdout.write(`Pre-existing battle destination still requires configuration repair: ${JSON.stringify(warning)}\n`)
  const uptimeSeconds = Math.round((Date.now() - finalState.pm2_env.pm_uptime) / 1000)
  process.stdout.write(`${serviceName} healthy: online for ${uptimeSeconds}s with no restarts over a ${seconds}s check\n`)
}

function updatePlatformDependency() {
  const version = getEnv('PLATFORM_VERSION')
  if (!version) {
    throw new Error('PLATFORM_VERSION is required')
  }
  run(`pnpm add @tmrxjd/platform@${version} --save-exact`)
}

function checkNodeVersion() {
  const major = Number(process.versions.node.split('.')[0])
  if (major !== 22) {
    throw new Error(`Expected Node 22.x, received ${process.versions.node}`)
  }
}

function checkPnpmVersion() {
  const version = execSync('pnpm --version', { encoding: 'utf8', env: process.env }).trim()
  if (version !== '10.8.1') {
    throw new Error(`Expected pnpm 10.8.1, received ${version}`)
  }
}

function checkPm2() {
  execSync('pm2 --version', { stdio: 'ignore', env: process.env })
}

function checkPackageAccess() {
  const packageJson = JSON.parse(readFileSync('package.json', 'utf8'))
  const platformVersion = packageJson.dependencies?.['@tmrxjd/platform'] ?? packageJson.devDependencies?.['@tmrxjd/platform']
  if (!platformVersion || !/^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/.test(platformVersion)) {
    throw new Error('A pinned @tmrxjd/platform version is required for deployment preflight')
  }

  try {
    const resolvedVersion = execSync('npm view @tmrxjd/platform@' + platformVersion + ' version --prefer-online --registry ' + platformRegistry + ' --@tmrxjd:registry=' + platformRegistry + ' --json', {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: process.env,
      encoding: 'utf8',
    }).trim().replace(/^"|"$/g, '')
    if (resolvedVersion !== platformVersion) {
      throw new Error('Registry version readback did not match the pinned platform version')
    }
  } catch (error) {
    const detail = [error?.stdout, error?.stderr].filter(Boolean).join('\n').trim()
    throw new Error(
      'Cannot read pinned @tmrxjd/platform@' + platformVersion + ' from ' + platformRegistry + '.'
      + (detail ? '\n\nRegistry output:\n' + detail : ''),
    )
  }
}

async function warnOnGlobalCommands() {
  return
}

async function preflight() {
  checkNodeVersion()
  checkPnpmVersion()
  checkPm2()
  checkPackageAccess()
  await warnOnGlobalCommands()
}

function report() {
  const packageJson = JSON.parse(readFileSync('package.json', 'utf8'))
  const platformVersion = packageJson.dependencies?.['@tmrxjd/platform'] ?? packageJson.devDependencies?.['@tmrxjd/platform'] ?? 'n/a'
  const pnpmVersion = execSync('pnpm --version', { encoding: 'utf8', env: process.env }).trim()
  process.stdout.write(`service=${serviceName}\n`)
  process.stdout.write(`node=${process.versions.node}\n`)
  process.stdout.write(`pnpm=${pnpmVersion}\n`)
  process.stdout.write(`platform=${platformVersion}\n`)
  try {
    run(`pm2 status ${serviceName}`)
  } catch {
    process.stdout.write(`pm2_status=unavailable:${serviceName}\n`)
  }
}

if (['activate', 'write-env', 'update-platform'].includes(action)) requireRunner()

switch (action) {
  case 'preflight':
    await preflight()
    break
  case 'write-env':
    writeEnvFile()
    break
  case 'activate':
    activateService()
    break
  case 'test':
    runIsolatedTests()
    break
  case 'verify':
    await verifyService()
    break
  case 'update-platform':
    updatePlatformDependency()
    break
  case 'report':
    report()
    break
  default:
    throw new Error(`Unsupported deploy action: ${action ?? '<missing>'}`)
}
