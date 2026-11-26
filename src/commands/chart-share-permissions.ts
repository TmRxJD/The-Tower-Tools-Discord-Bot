import { PermissionFlagsBits, type ButtonInteraction, type PermissionsBitField } from 'discord.js'

export function requiredChartSharePermissions(thread: boolean): Array<{ name: string; bit: bigint }> {
  return [
    { name: 'View Channel', bit: PermissionFlagsBits.ViewChannel },
    { name: thread ? 'Send Messages in Threads' : 'Send Messages', bit: thread ? PermissionFlagsBits.SendMessagesInThreads : PermissionFlagsBits.SendMessages },
    { name: 'Embed Links', bit: PermissionFlagsBits.EmbedLinks },
    { name: 'Attach Files', bit: PermissionFlagsBits.AttachFiles },
  ]
}

export async function chartSharePermissionStatus(interaction: ButtonInteraction, refresh = false) {
  const required = requiredChartSharePermissions(interaction.channel?.isThread() ?? false)
  let permissions: Readonly<PermissionsBitField> | null = !refresh && interaction.guild ? interaction.appPermissions : null
  if (refresh && interaction.guild && interaction.channel && 'permissionsFor' in interaction.channel) {
    try {
      const channel = await interaction.channel.fetch(true)
      const member = await interaction.guild.members.fetchMe()
      if (channel && 'permissionsFor' in channel) permissions = channel.permissionsFor(member)
      else permissions = null
    } catch {
      // The interaction's permission snapshot may be stale after a denied send.
      permissions = null
    }
  }
  return { required: required.map(p => p.name), missing: permissions ? required.filter(p => !permissions.has(p.bit)).map(p => p.name) : null }
}

export function chartSharePermissionMessage(status: { required: string[]; missing: string[] | null }): string {
  return status.missing?.length
    ? `Unable to share this chart. Contact a server admin to enable these missing permissions for ToolsBot in this channel: ${status.missing.join(', ')}.`
    : `Discord denied sharing this chart. Contact a server admin to check ToolsBot's permissions in this channel. Required permissions: ${status.required.join(', ')}.`
}

export function isChartSharePermissionError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error
    && [50013, 50001].includes(Number(error.code))
}

