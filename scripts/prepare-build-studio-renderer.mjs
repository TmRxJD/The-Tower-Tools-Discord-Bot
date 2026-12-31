import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { parse } from 'dotenv'
import { requireRunner } from './runner-policy.mjs'

const root = realpathSync(process.cwd())
const deployed = requireRunner()
const expected = process.env.BUILD_STUDIO_EXPECT_PROD_ENABLED === '1'
const paths = ['.env.prod', '.env.prod.local'], fallbacks = ['.env', '.env.local']
const roots = [process.env.TOOLSBOT_ENV_DIR, root].filter(Boolean).map(directory => path.resolve(directory))
const envRoot = roots.find(directory => [...paths, ...fallbacks].some(file => existsSync(path.join(directory, file))))
const config = { BUILD_STUDIO_MODE: process.env.BUILD_STUDIO_MODE, BUILD_STUDIO_PROD_ENABLED: process.env.BUILD_STUDIO_PROD_ENABLED }
if (envRoot) {
  const files = paths.some(file => existsSync(path.join(envRoot, file))) ? paths : fallbacks
  for (const file of files) if (existsSync(path.join(envRoot, file))) {
    const values = parse(readFileSync(path.join(envRoot, file)))
    for (const key of Object.keys(config)) if (key in values) config[key] = values[key]
  }
}
const enabled = config.BUILD_STUDIO_MODE === 'prod' && config.BUILD_STUDIO_PROD_ENABLED === '1'
if (expected !== enabled || (config.BUILD_STUDIO_PROD_ENABLED === '1' && !enabled)) throw new Error('Build Studio runner gate and host mode/enable settings disagree.')
if (!enabled) {
  console.log('Build Studio production intentionally disabled; no renderer prepared.')
  process.exit(0)
}
let source = process.env.BUILD_STUDIO_ASSET_ROOT
const revision = process.env.BUILD_STUDIO_ASSET_REVISION
if (!/^[a-f0-9]{40}$/.test(revision ?? '')) throw new Error('Pin the exact approved website artwork revision.')
const require = createRequire(path.join(root, 'package.json'))
const integrity = require('@tmrxjd/platform/build-studio/renderer-integrity')
const { verifyRendererPackages, verifyManagedRenderer, verifyRendererArtifact, sha256, readJson } = integrity
const packages = verifyRendererPackages(root, { registryOnly: true })
const artifactRoot = path.join(root, '.data', 'build-studio-renderer')
mkdirSync(artifactRoot, { recursive: true })
const current = path.join(artifactRoot, 'current.json')
if (existsSync(current)) {
  let verified
  try { verified = verifyManagedRenderer(root, current) } catch { /* A package update requires a fresh candidate. */ }
  if (verified && readJson(path.join(verified.directory, 'renderer-static-manifest.json')).provenance.assetRevision === revision) {
    console.log('Existing canonical renderer matches all installed packages and approved artwork.')
    process.exit(0)
  }
}
const directory = packages.platform.version + '-' + deployed.slice(0, 12) + '-' + process.env.GITHUB_RUN_ID + '-' + process.env.GITHUB_RUN_ATTEMPT
if (!/^[A-Za-z0-9_.-]+$/.test(directory)) throw new Error('Invalid renderer artifact identifier.')
const output = path.join(artifactRoot, directory)
let staging
const runnerTemp = realpathSync(process.env.RUNNER_TEMP)
try {
  if (!source) {
    staging = mkdtempSync(path.join(runnerTemp, 'build-studio-assets-'))
    const git = args => execFileSync('git', ['-C', staging, ...args], {
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' }, stdio: 'inherit',
    })
    git(['init', '--quiet'])
    git(['remote', 'add', 'origin', 'https://github.com/Athyen/the-tower-run-tracker.git'])
    git(['sparse-checkout', 'init', '--cone'])
    git(['sparse-checkout', 'set', 'packages/tower-assets/assets', 'src/assets'])
    git(['fetch', '--no-tags', '--depth=1', 'origin', revision])
    git(['checkout', '--detach', 'FETCH_HEAD'])
    source = staging
  }
  execFileSync(process.execPath, [require.resolve('@tmrxjd/platform/build-studio/prepare-renderer'), root, output, source, revision], { stdio: 'inherit' })
} finally {
  // This directory was created by this runner invocation and is never an existing checkout.
  if (staging && path.dirname(realpathSync(staging)) === runnerTemp && path.basename(staging).startsWith('build-studio-assets-')) {
    rmSync(staging, { force: true, recursive: true })
  }
}
const manifestSha256 = sha256(path.join(output, 'renderer-static-manifest.json'))
const verified = verifyRendererArtifact(root, output, manifestSha256)
const { createStudioRenderer } = require(verified.module)
const renderer = createStudioRenderer({ directory: verified.directory })
try {
  const image = await renderer.gameBackground('forest-of-cats')
  const snapshot = {
    schemaVersion: 3, sdkVersion: packages.sdk.version, preset: 'custom', theme: 'graphite', sections: ['labs'], missingSections: [],
    profile: { labs: { facts: [{ id: 'attack', title: 'Attack', category: 'Attack', rows: [{ id: 'damage', label: 'Damage', value: 12, level: 12, max: 100 }] }] } },
    layout: { orientation: 'landscape', detail: 'full', graphicStyle: 'game-infographic-v1', canvasWidth: 640, order: ['labs'], pins: [], variants: {}, surface: 'glass', glassOpacity: 0.82, background: { image, fit: 'cover', dim: 0.45, x: 0.5, y: 0.5 } },
  }
  const prepared = await renderer.prepare(snapshot, [])
  const posters = await renderer.render(prepared, 'AbC123', [])
  if (posters.length !== 1 || Buffer.from(posters[0].png).subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') {
    throw new Error('Canonical renderer could not render its synthetic fixture.')
  }
  const session = renderer.createSession()
  try {
    const target = structuredClone(snapshot)
    target.profile.labs.facts[0].rows[0].value = 42
    target.profile.labs.facts[0].rows[0].level = 42
    const comparison = await session.compare(snapshot, target, { left: 'Fictional A', right: 'Fictional B' })
    if (comparison.length !== 1 || comparison[0].boardId !== 'comparison' || Buffer.from(comparison[0].png).subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') {
      throw new Error('Canonical renderer could not render its synthetic comparison fixture.')
    }
  } finally { await session.close() }
} finally { await renderer.close() }
const receipt = path.join(artifactRoot, 'receipt-' + directory + '.json')
writeFileSync(receipt, JSON.stringify({ directory, manifestSha256 }) + '\n', { flag: 'wx' })
renameSync(receipt, current)
console.log('Canonical renderer prepared and fixture rendered; prior running process is unchanged.')
