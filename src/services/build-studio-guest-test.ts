import { z } from 'zod'

export const STUDIO_GUEST_TEST = Object.freeze({
  projectId: '68190de700097b8f59df', functionId: 'build-studio-dev-links',
  applicationId: '1442568481227673666', guildId: '1442569793948352574', channelId: '1469298903508717628',
  runner: 'JD-PC-ToolsBot-Dev-20261230', repository: 'TmRxJD/The-Tower-Tools-Discord-Bot',
  branch: 'refs/heads/platform-registry-check/build-studio-dev-20261230',
})

export interface StudioGuestTestContext {
  projectId: string; functionId: string; applicationId: string; guildId: string; guestUntil: string
  endpoint: string; publicStorageEndpoint: string
}

/** Accident-prevention guard, not an authentication boundary. The Function still requires its bot bearer. */
export function requireStudioGuestTestContext(input: StudioGuestTestContext, env: NodeJS.ProcessEnv = process.env) {
  const deadline = z.iso.datetime({ offset: true }).safeParse(input.guestUntil)
  const remaining = deadline.success ? Date.parse(deadline.data) - Date.now() : NaN
  const endpoint = new URL(input.endpoint), publicEndpoint = new URL(input.publicStorageEndpoint)
  if (env.BUILD_STUDIO_DEV_GUEST_EXECUTION_TEST_ONLY !== '1' || env.BUILD_STUDIO_DEV_SDK_ONLY !== 'true'
    || env.BUILD_STUDIO_MODE !== 'dev' || env.DEPLOYMENT_MODE !== 'dev'
    || env.GITHUB_ACTIONS !== 'true' || env.GITHUB_EVENT_NAME !== 'push'
    || env.GITHUB_REPOSITORY !== STUDIO_GUEST_TEST.repository || env.GITHUB_REF !== STUDIO_GUEST_TEST.branch
    || env.RUNNER_NAME !== STUDIO_GUEST_TEST.runner || env.RUNNER_OS !== 'Windows' || env.RUNNER_ENVIRONMENT !== 'self-hosted'
    || env.COMPUTERNAME?.toUpperCase() !== 'JD-PC' || !/^[1-9]\d*$/.test(env.GITHUB_RUN_ID ?? '') || !/^[a-f0-9]{40}$/.test(env.GITHUB_SHA ?? '')
    || (env.TOOLSBOT_ENV_DIR ?? '').replace(/\\/g, '/').toLowerCase() !== 'd:/actions/toolsbot-dev/private'
    || input.projectId !== STUDIO_GUEST_TEST.projectId || input.functionId !== STUDIO_GUEST_TEST.functionId
    || input.applicationId !== STUDIO_GUEST_TEST.applicationId || input.guildId !== STUDIO_GUEST_TEST.guildId
    || env.BUILD_STUDIO_DEV_GUEST_UNTIL !== input.guestUntil || !Number.isFinite(remaining) || remaining <= 0 || remaining > 15 * 60_000
    || endpoint.pathname.replace(/\/$/, '') !== '/v1' || !['https://appwrite.athyen.pl', 'https://appwrite.the-tower-run-tracker.com'].includes(endpoint.origin)
    || publicEndpoint.href.replace(/\/$/, '') !== 'https://appwrite.the-tower-run-tracker.com/v1') {
    throw new Error('Guest execution is restricted to the approved, bounded JD-PC Dev runner test.')
  }
}
