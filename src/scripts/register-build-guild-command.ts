import { isDeepStrictEqual } from 'node:util'
import { Routes, type REST } from 'discord.js'
import { commandOptionsMatch } from './command-registration-state'

type Registered = { id: string; name: string; type: number; description?: string; options?: unknown }
type Desired = { name: string; type?: number; description?: string; options?: unknown }
type Transport = Pick<REST, 'get' | 'post' | 'patch'>

function sameCommand(desired: Desired, registered: Registered): boolean {
  return registered.name === desired.name && registered.type === (desired.type ?? 1)
    && registered.description === desired.description && commandOptionsMatch(desired.options, registered.options)
}

function unrelated(commands: Registered[]): Registered[] {
  return commands.filter(command => command.name !== 'build' || command.type !== 1).sort((a, b) => a.id.localeCompare(b.id))
}

/** Only /build in explicitly configured guilds; global and unrelated guild commands are never written. */
export async function registerBuildGuildCommands(rest: Transport, applicationId: string, guildIds: readonly string[], desired: Desired) {
  if (desired.name !== 'build' || (desired.type ?? 1) !== 1 || !guildIds.length
    || guildIds.length > 50 || new Set(guildIds).size !== guildIds.length
    || !guildIds.every(id => /^\d{17,20}$/.test(id))) throw new Error('Invalid scoped Build Studio command registration.')
  const identity = await rest.get(Routes.user()) as { id?: string; bot?: boolean }
  if (identity.id !== applicationId || identity.bot !== true) throw new Error('Build Studio Discord identity mismatch.')
  const global = await rest.get(Routes.applicationCommands(applicationId)) as Registered[]
  if (global.some(command => command.name === 'build' && command.type === 1)) throw new Error('Existing global /build requires explicit migration review.')
  // Read every configured destination before any writes; fail early if one is unavailable.
  const plans = await Promise.all(guildIds.map(async guildId => {
    const route = Routes.applicationGuildCommands(applicationId, guildId)
    const before = await rest.get(route) as Registered[]
    const matches = before.filter(command => command.name === 'build' && command.type === 1)
    if (matches.length > 1) throw new Error('Ambiguous existing /build registration.')
    return { guildId, route, before, existing: matches[0] }
  }))
  for (const plan of plans) {
    if (plan.existing && sameCommand(desired, plan.existing)) continue
    const result = (plan.existing
      ? await rest.patch(Routes.applicationGuildCommand(applicationId, plan.guildId, plan.existing.id), { body: desired })
      : await rest.post(plan.route, { body: desired })) as Registered
    const after = await rest.get(plan.route) as Registered[]
    const target = after.find(command => command.id === result.id)
    if (!target || !sameCommand(desired, target) || !isDeepStrictEqual(unrelated(plan.before), unrelated(after)))
      throw new Error('Build Studio command readback mismatch or unrelated command changed.')
  }
  const globalAfter = await rest.get(Routes.applicationCommands(applicationId)) as Registered[]
  if (!isDeepStrictEqual([...global].sort((a,b)=>a.id.localeCompare(b.id)), [...globalAfter].sort((a,b)=>a.id.localeCompare(b.id))))
    throw new Error('Global commands changed during scoped Build Studio registration.')
}

/** Promote only /build to the production global catalog; guild-only interaction
 * context keeps the command out of DMs. Existing global commands are untouched. */
export async function registerBuildGlobalCommand(rest: Transport & Pick<REST,'delete'>, applicationId: string, legacyGuildIds: readonly string[], desired: Desired) {
  if (desired.name !== 'build' || (desired.type ?? 1) !== 1 || !legacyGuildIds.length
    || new Set(legacyGuildIds).size !== legacyGuildIds.length || !legacyGuildIds.every(id => /^\d{17,20}$/.test(id))) throw new Error('Invalid Build Studio global migration.')
  const identity = await rest.get(Routes.user()) as { id?: string; bot?: boolean }
  if (identity.id !== applicationId || identity.bot !== true) throw new Error('Build Studio Discord identity mismatch.')
  const route = Routes.applicationCommands(applicationId)
  const before = await rest.get(route) as Registered[]
  const matches = before.filter(command => command.name === 'build' && command.type === 1)
  if (matches.length > 1) throw new Error('Ambiguous global /build registration.')
  const plans = await Promise.all(legacyGuildIds.map(async guildId => {
    const guildRoute = Routes.applicationGuildCommands(applicationId, guildId)
    const commands = await rest.get(guildRoute) as Registered[]
    const old = commands.filter(command => command.name === 'build' && command.type === 1)
    if (old.length > 1) throw new Error('Ambiguous legacy /build registration.')
    return { guildId, guildRoute, commands, old: old[0] }
  }))
  const body = { ...desired, integration_types: [0], contexts: [0] }
  const sameGlobal = (registered: Registered & { integration_types?: number[]; contexts?: number[] }) =>
    sameCommand(desired, registered) && isDeepStrictEqual(registered.integration_types, [0]) && isDeepStrictEqual(registered.contexts, [0])
  const existing = matches[0]
  if (!existing || !sameGlobal(existing)) {
    if (existing) await rest.patch(Routes.applicationCommand(applicationId, existing.id), { body })
    else await rest.post(route, { body })
  }
  const after = await rest.get(route) as Registered[]
  const target = after.filter(command => command.name === 'build' && command.type === 1)
  if (target.length !== 1 || !sameGlobal(target[0]!) || !isDeepStrictEqual(unrelated(before), unrelated(after)))
    throw new Error('Global /build readback mismatch or unrelated command changed.')
  // Only remove the known old guild overrides after global readback succeeds.
  for (const plan of plans) if (plan.old) {
    await rest.delete(Routes.applicationGuildCommand(applicationId, plan.guildId, plan.old.id))
    const remaining = await rest.get(plan.guildRoute) as Registered[]
    if (!isDeepStrictEqual(unrelated(plan.commands), remaining.sort((a,b)=>a.id.localeCompare(b.id))))
      throw new Error('Legacy /build cleanup readback mismatch or unrelated guild command changed.')
  }
}
