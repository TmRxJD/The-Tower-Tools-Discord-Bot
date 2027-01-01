import { createHash } from 'node:crypto'
import { mkdir, open } from 'node:fs/promises'
import { join } from 'node:path'
import {
  ActionRowBuilder, AttachmentBuilder, ButtonBuilder, ButtonStyle, ChannelType, EmbedBuilder, PermissionFlagsBits,
  type Client, type GuildTextBasedChannel,
} from 'discord.js'
import {
  buildStudioCodeSchema, normalizeBuildStudioCode, buildStudioSharePageUrl, buildStudioSharePreviewUrl,
  selectStudioAttachmentImages,
  type StudioDelivery,
  type StudioPreparedPublication,
} from '@tmrxjd/platform/tools/build-studio'

const snowflake = /^\d{17,20}$/
const channelTypes = new Set([
  ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.PublicThread,
  ChannelType.PrivateThread, ChannelType.AnnouncementThread,
])

async function buildShareContext(client: Client, actor: string, destination: string) {
  const [guildId, channelId, extra] = destination.split('/')
  if (!snowflake.test(guildId) || !channelId || !snowflake.test(channelId) || extra !== undefined || !client.user) return null
  const channel = await client.channels.fetch(channelId, { force: true }).catch(() => null)
  if (!channel || channel.isDMBased() || channel.guildId !== guildId || !channelTypes.has(channel.type) || !channel.isSendable()) return null

  const [member, bot] = await Promise.all([
    channel.guild.members.fetch({ user: actor, force: true }).catch(() => null),
    channel.guild.members.fetch({ user: client.user.id, force: true }).catch(() => null),
  ])
  if (!member || !bot || member.isCommunicationDisabled() || bot.isCommunicationDisabled()) return null
  const common = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.EmbedLinks, PermissionFlagsBits.AttachFiles]
  if (channel.isThread()) {
    if (channel.archived || channel.locked || !channel.parentId) return null
    const parent = await client.channels.fetch(channel.parentId, { force: true }).catch(() => null)
    if (!parent || parent.isDMBased() || parent.guildId !== guildId) return null
    common.push(PermissionFlagsBits.SendMessagesInThreads)
    if (channel.type === ChannelType.PrivateThread) {
      const access = await Promise.all([member, bot].map(async participant =>
        channel.permissionsFor(participant)?.has(PermissionFlagsBits.ManageThreads)
        || Boolean(await channel.members.fetch({ member: participant.id, force: true, cache: false }).then(member => member?.id === participant.id, () => false))))
      if (!access.every(Boolean)) return null
    }
  } else common.push(PermissionFlagsBits.SendMessages)

  const allowed = [member, bot].every(participant => channel.permissionsFor(participant)?.has(common))
  return allowed ? {channel:channel as GuildTextBasedChannel,member} : null
}

export async function buildShareChannel(client:Client,actor:string,destination:string){
  return (await buildShareContext(client,actor,destination))?.channel??null
}

export const BUILD_PUBLIC_ACTION_PREFIX='build-public:'
export function parseBuildPublicAction(customId:string):{action:'create'}|{action:'compare';code:string;sharerId?:string}|undefined{
  if(customId===BUILD_PUBLIC_ACTION_PREFIX+'create')return{action:'create'}
  const match=/^build-public:compare:([^:]+)(?::(\d{17,20}))?$/.exec(customId),parsed=buildStudioCodeSchema.safeParse(match?.[1])
  return parsed.success?{action:'compare',code:normalizeBuildStudioCode(parsed.data),...(match?.[2]?{sharerId:match[2]}:{})}:undefined
}
export type BuildPublicAttribution={id:string;name?:string}
/** Called only after verifying this is the bot-authored, scoped public share.
 * New button IDs carry the authenticated actor. Older shares use only our
 * exact Discord CDN avatar path, never a guessed user or in-game profile. */
export function buildPublicAttribution(sharerId:string|undefined,embed:{author?:{name?:string}|null;thumbnail?:{url?:string}|null}|undefined,guildId:string):BuildPublicAttribution|undefined{
  const suffix=' shared a build'
  const display=embed?.author?.name?.endsWith(suffix)?embed.author.name.slice(0,-suffix.length):undefined
  let avatarId:string|undefined
  if(display&&embed?.thumbnail?.url){
    try{
      const url=new URL(embed.thumbnail.url)
      if(url.origin==='https://cdn.discordapp.com'&&!url.username&&!url.password&&!url.hash){
        const direct=/^\/avatars\/(\d{17,20})\/[^/]+\.(?:png|webp|jpg|gif)$/i.exec(url.pathname)
        const guild=/^\/guilds\/(\d{17,20})\/users\/(\d{17,20})\/avatars\/[^/]+\.(?:png|webp|jpg|gif)$/i.exec(url.pathname)
        avatarId=direct?.[1]??(guild?.[1]===guildId?guild[2]:undefined)
      }
    }catch{/* Default or invalid avatars cannot identify a user. */}
  }
  const id=sharerId&&snowflake.test(sharerId)?sharerId:avatarId
  if(!id||sharerId&&avatarId&&sharerId!==avatarId)return undefined
  return {id,...(display?{name:display}:{})}
}
export function buildStudioPublicActions(siteBaseUrl:string,code:string,sharerId?:string){
  const normalized=normalizeBuildStudioCode(buildStudioCodeSchema.parse(code))
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(BUILD_PUBLIC_ACTION_PREFIX+'compare:'+normalized+(sharerId&&snowflake.test(sharerId)?':'+sharerId:'')).setLabel('Compare').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId(BUILD_PUBLIC_ACTION_PREFIX+'create').setLabel('Create Build').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setURL(buildStudioSharePageUrl(siteBaseUrl,normalized)).setLabel('Go to Website').setStyle(ButtonStyle.Link),
  )
}
/** Conservative request envelope; interaction-specific limits can lower this on every click. */
export function buildStudioDiscordAttachmentBudget(attachmentSizeLimit?: number) {
  const fileBytes = attachmentSizeLimit === undefined ? 8 * 1024 * 1024
    : Number.isSafeInteger(attachmentSizeLimit) && attachmentSizeLimit > 0 ? Math.min(attachmentSizeLimit, 20 * 1024 * 1024) : 0
  return {fileBytes,totalBytes:Math.max(0,Math.min(fileBytes,24 * 1024 * 1024)-64 * 1024)}
}

export function buildStudioDiscordMedia(images: StudioPreparedPublication['images'], attachmentSizeLimit?: number) {
  if (images.length > 10) throw new Error('Select ten boards or fewer.')
  const selected = selectStudioAttachmentImages(images, buildStudioDiscordAttachmentBudget(attachmentSizeLimit))
  const files = selected.map((image, index) => new AttachmentBuilder(Buffer.from(image.png), { name: 'build-' + (index + 1) + '.png' }))
  const embeds = files.map(({ name }) => new EmbedBuilder().setImage('attachment://' + name))
  return { files, embeds }
}

const digest = (key: string) => createHash('sha256').update(key).digest('hex')

/** A retained, create-only marker on a configured persistent single-host volume. */
export function createBuildShareReservation(directory: string) {
  return async (key: string) => {
    await mkdir(directory, { recursive: true })
    const marker = await open(join(directory, digest(key)), 'wx').catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'EEXIST') return null
      throw error
    })
    if (!marker) return false
    try {
      await marker.writeFile(new Date().toISOString())
      await marker.sync()
      if (process.platform !== 'win32') {
        const parent = await open(directory, 'r')
        try { await parent.sync() } finally { await parent.close() }
      }
      return true
    } finally {
      await marker.close()
    }
  }
}

/** Every UI and delivery adapter uses the same bounded guild predicate. */
export function isBuildGuildAllowed(guildId: string | null | undefined, allowedGuildId?: string, allowedGuildIds?: readonly string[]): boolean {
  return (!allowedGuildId || guildId === allowedGuildId) && (!allowedGuildIds || (!!guildId && allowedGuildIds.includes(guildId)))
}

export function createBuildDiscordDelivery(input: {
  client: Client
  ownerId: string
  siteBaseUrl: string
  functionPreviewUrl?: string
  allowedGuildId?: string
  allowedGuildIds?: readonly string[]
  reserve: StudioDelivery['reserve']
  allowDestination?: (destination: string) => boolean
  attachmentSizeLimit?: () => number | undefined
}): StudioDelivery {
  const channelFor = (destination: string) => input.allowDestination?.(destination) === false || !isBuildGuildAllowed(destination.split('/')[0], input.allowedGuildId, input.allowedGuildIds)
    ? null : buildShareContext(input.client, input.ownerId, destination)
  return {
    reserve: input.reserve,
    authorize: async (owner, destination) => owner === input.ownerId && !!await channelFor(destination),
    async send({ key, destination, share, images }) {
      const context = await channelFor(destination)
      if (!context || input.allowDestination?.(destination) === false) throw new Error('Could not send to the destination.')
      const {channel,member}=context
      const url = input.functionPreviewUrl ? buildStudioSharePreviewUrl(input.functionPreviewUrl, share.code) : buildStudioSharePageUrl(input.siteBaseUrl, share.code)
      const media = buildStudioDiscordMedia(images, input.attachmentSizeLimit?.())
      const first = media.embeds[0] ?? new EmbedBuilder()
      first.setColor(0x27c4db).setTitle(share.snapshot.boards?.[0]?.name ?? 'Build collage').setURL(url)
        .setDescription('Build code: **' + share.code + '**')
        .setFooter({ text: 'Made with The Tower Run Tracker Build Studio\nUse /build to create a collage.' })
      const sharer=member.displayName || member.user?.globalName || member.user?.username
      const avatar=member.displayAvatarURL?.()
      if(sharer)first.setAuthor({name:sharer.slice(0,238)+' shared a build'})
      if(avatar)first.setThumbnail(avatar)
      if (share.snapshot.preset !== 'custom') first.addFields({ name: 'Preset', value: share.snapshot.preset, inline: true })
      await channel.send({
        files: media.files, embeds: media.embeds.length ? media.embeds : [first], components:[buildStudioPublicActions(input.siteBaseUrl,share.code,member.id)],
        content: url,
        allowedMentions: { parse: [] },
        nonce: digest(key).slice(0, 25),
        enforceNonce: true,
      })
    },
  }
}
