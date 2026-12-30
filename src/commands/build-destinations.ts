import { ChannelType, PermissionFlagsBits, type Client } from 'discord.js'
import type { BuildChoice } from './build-controls'
import { buildShareChannel, isBuildGuildAllowed } from '../services/build-studio-adapter'

export async function buildServers(client: Client, actor: string, allowedGuildId?: string, allowedGuildIds?: readonly string[]): Promise<BuildChoice[]> {
  const choices: BuildChoice[] = []
  const guilds = [...client.guilds.cache.values()].filter(guild => guild.available && isBuildGuildAllowed(guild.id, allowedGuildId, allowedGuildIds))
  for (let start = 0; start < guilds.length; start += 8) {
    const batch = await Promise.all(guilds.slice(start, start + 8).map(async guild => {
      const member = await guild.members.fetch({ user: actor, force: true }).catch(() => null)
      return member && !member.isCommunicationDisabled() ? { id: guild.id, title: guild.name } : null
    }))
    for (const item of batch) if (item) choices.push(item)
  }
  return choices.sort((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id))
}

export async function buildChannels(client: Client, actor: string, guildId: string): Promise<BuildChoice[]> {
  const guild = client.guilds.cache.get(guildId)
  if (!guild?.available || !client.user) return []
  const [actorMember, bot, channels, active] = await Promise.all([
    guild.members.fetch({ user: actor, force: true }).catch(() => null),
    guild.members.fetch({ user: client.user.id, force: true }).catch(() => null),
    guild.channels.fetch().catch(() => null),
    guild.channels.fetchActiveThreads().catch(() => null),
  ])
  if (!actorMember || !bot || actorMember.isCommunicationDisabled() || bot.isCommunicationDisabled()) return []
  const choices: BuildChoice[] = []
  const canPost = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.AttachFiles, PermissionFlagsBits.EmbedLinks]
  for (const channel of channels?.values() ?? []) {
    if (channel && (channel.type === ChannelType.GuildText || channel.type === ChannelType.GuildAnnouncement)
      && [actorMember, bot].every(member => channel.permissionsFor(member).has([...canPost, PermissionFlagsBits.SendMessages])))
      choices.push({ id: channel.id, title: '#' + channel.name })
  }
  const threads = [...(active?.threads.values() ?? [])].filter(thread => !thread.archived && !thread.locked
    && [actorMember, bot].every(member => thread.permissionsFor(member).has([...canPost, PermissionFlagsBits.SendMessagesInThreads])))
  for (let start = 0; start < threads.length; start += 8) {
    const checked = await Promise.all(threads.slice(start, start + 8).map(async thread =>
      thread.type !== ChannelType.PrivateThread || await buildShareChannel(client, actor, guildId + '/' + thread.id)
        ? { id: thread.id, title: '#' + thread.name } : null))
    for (const choice of checked) if (choice) choices.push(choice)
  }
  return choices.sort((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id))
}
