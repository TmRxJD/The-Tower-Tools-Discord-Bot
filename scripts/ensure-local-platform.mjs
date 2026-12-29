import { execSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import process from 'node:process'

const action = process.argv[2] ?? 'ensure'
const repoRoot = resolve(import.meta.dirname, '..')
const installedPath = resolve(repoRoot, 'node_modules', '@tmrxjd', 'platform')
const localPlatformPath = resolve(repoRoot, '..', '..', 'TrackerWebsite', 'the-tower-run-tracker', 'packages', 'platform')
const localPlatformDistPath = resolve(localPlatformPath, 'dist', 'tools', 'index.d.ts')
const modeFilePath = resolve(repoRoot, '.platform-mode')
const platformSpecifier = JSON.parse(readFileSync(resolve(repoRoot, 'package.json'), 'utf8')).dependencies?.['@tmrxjd/platform'] ?? ''
const archiveVersion = /^file:artifacts\/tmrxjd-platform-(.+)\.tgz$/.exec(platformSpecifier)?.[1]
const mode = resolveMode()
const isCi = process.env.CI === 'true' || process.env.GITHUB_ACTIONS === 'true'
const shouldUseLocal = !archiveVersion && mode === 'local' && !isCi && existsSync(localPlatformPath)

function resolveDeploymentMode() {
  const deploymentMode = (process.env.DEPLOYMENT_MODE ?? process.env.NODE_ENV ?? '').trim().toLowerCase()
  return deploymentMode === 'prod' || deploymentMode === 'production' ? 'prod' : 'dev'
}

function resolveMode() {
  const envMode = process.env.TMRXJD_PLATFORM_MODE?.trim().toLowerCase()
  if (envMode === 'registry' || envMode === 'local' || envMode === 'auto') {
    return envMode
  }

  if (process.env.DEPLOYMENT_MODE || process.env.NODE_ENV) {
    return resolveDeploymentMode() === 'prod' ? 'registry' : 'local'
  }

  if (existsSync(modeFilePath)) {
    const fileMode = readFileSync(modeFilePath, 'utf8').trim().toLowerCase()
    if (fileMode === 'registry' || fileMode === 'local') {
      return fileMode
    }
  }

  return resolveDeploymentMode() === 'prod' ? 'registry' : 'local'
}

function setMode(nextMode) {
  if (nextMode === 'registry' || nextMode === 'local') {
    writeFileSync(modeFilePath, `${nextMode}\n`, 'utf8')
    return
  }

  if (existsSync(modeFilePath)) {
    unlinkSync(modeFilePath)
  }
}

function reinstallForMode(nextMode) {
  execSync('pnpm install --prefer-frozen-lockfile', {
    cwd: repoRoot,
    stdio: 'inherit',
    env: {
      ...process.env,
      TMRXJD_PLATFORM_MODE: nextMode,
    },
  })
}

function isSymlinkToLocalPlatform() {
  if (!existsSync(installedPath)) {
    return false
  }

  try {
    const stat = lstatSync(installedPath)
    if (!stat.isSymbolicLink()) {
      return false
    }
    return resolve(dirname(installedPath), readlinkSync(installedPath)) === localPlatformPath
  } catch {
    return false
  }
}

function ensureLocalPlatformBuild() {
  if (existsSync(localPlatformDistPath)) {
    return
  }
  process.stdout.write(`[platform] building local package at ${localPlatformPath}\n`)
  execSync('pnpm run build', {
    cwd: localPlatformPath,
    stdio: 'inherit',
    env: process.env,
  })
}

function linkLocalPlatform() {
  if (!shouldUseLocal) {
    process.stdout.write('[platform] using published package resolution\n')
    return
  }

  if (isSymlinkToLocalPlatform()) {
    process.stdout.write('[platform] local package link already active\n')
    return
  }

  ensureLocalPlatformBuild()
  rmSync(installedPath, { recursive: true, force: true })
  mkdirSync(dirname(installedPath), { recursive: true })
  symlinkSync(localPlatformPath, installedPath, process.platform === 'win32' ? 'junction' : 'dir')
  process.stdout.write(`[platform] linked local package from ${localPlatformPath}\n`)
}

function ensurePublishedPlatform() {
  if (archiveVersion) {
    const manifest = resolve(installedPath, 'package.json')
    const installed = existsSync(manifest) ? JSON.parse(readFileSync(manifest, 'utf8')).version : undefined
    if (installed !== archiveVersion || isSymlinkToLocalPlatform()) throw new Error('Install the exact pinned Platform archive before starting ToolsBot.')
    process.stdout.write('[platform] pinned local archive active\n')
    return
  }
  if (shouldUseLocal) {
    process.stdout.write('[platform] using local package resolution\n')
    return
  }

  if (!isSymlinkToLocalPlatform() && existsSync(installedPath)) {
    process.stdout.write('[platform] published package already active\n')
    return
  }

  process.stdout.write('[platform] restoring published package resolution\n')
  rmSync(installedPath, { recursive: true, force: true })
  reinstallForMode('registry')
}

function ensurePlatformResolution() {
  if (shouldUseLocal) {
    linkLocalPlatform()
    return
  }

  ensurePublishedPlatform()
}

function printStatus() {
  if (isSymlinkToLocalPlatform()) {
    process.stdout.write(`mode=${mode}\nactive=local\npath=${localPlatformPath}\n`)
    return
  }

  process.stdout.write(`mode=${mode}\nactive=${shouldUseLocal ? 'published-installed-local-available' : 'published'}\npath=${installedPath}\n`)
}

function useRegistry() {
  setMode('registry')
  ensurePublishedPlatform()
}

function useLocal() {
  if (archiveVersion) throw new Error('The package manifest pins a Platform archive. Change that explicit pin before selecting a source checkout.')
  setMode('local')
  linkLocalPlatform()
}

function useAuto() {
  setMode('auto')
  ensurePlatformResolution()
}

switch (action) {
  case 'ensure':
  case 'link':
    ensurePlatformResolution()
    break
  case 'use-local':
    useLocal()
    break
  case 'use-registry':
    useRegistry()
    break
  case 'use-auto':
    useAuto()
    break
  case 'status':
    printStatus()
    break
  default:
    throw new Error(`Unsupported action: ${action}`)
}
