import { BUILD_STUDIO_DEFAULT_GLASS_OPACITY } from '@tmrxjd/platform/tools/build-studio'
import { randomUUID } from 'node:crypto'
import { escapeMarkdown, MessageFlags, SlashCommandBuilder, type Attachment, type ChatInputCommandInteraction } from 'discord.js'
import type { BuildStudioImportPresetDomain, BuildStudioSnapshot, StudioCanonicalRender, StudioDelivery, StudioPreview, StudioPublicationBackend } from '@tmrxjd/platform/tools/build-studio'
import type { CommandModule } from '../core/command-types'
import type { ToolsBotClient } from '../core/tools-bot-client'
import { buildShareChannel, buildStudioDiscordMedia, createBuildDiscordDelivery, isBuildGuildAllowed } from '../services/build-studio-adapter'
import { readBuildExportAttachment } from '../services/build-studio-adapter-source'
import { buildControls, type BuildChoice } from './build-controls'
import { buildChannels, buildServers } from './build-destinations'
import { BUILD_STUDIO_BOARD_SURFACES } from '@tmrxjd/platform/tools/build-studio/build-studio-surfaces'
import { STUDIO_GAME_BACKGROUNDS } from '@tmrxjd/platform/tools/build-studio/build-studio-background-catalog'
import type { StudioArtworkBytes,StudioGameArtwork } from '@tmrxjd/platform/tools/build-studio/build-studio-artwork'

const TTL = 10 * 60_000
const domains = { cards: 'Cards', modules: 'Modules', workshop: 'Workshop', bots: 'Bots' }
const data = new SlashCommandBuilder().setName('build').setDescription('Create a build collage')
  .addAttachmentOption(option => option.setName('export').setDescription('Official tool_export.json'))
  .addStringOption(option => option.setName('name').setDescription('Build name').setMinLength(1).setMaxLength(48))
  .addStringOption(option => option.setName('style').setDescription('Board cards').addChoices(...BUILD_STUDIO_BOARD_SURFACES))
  .addStringOption(option => option.setName('background').setDescription('Game background artwork').setAutocomplete(true))

export interface BuildCommandRuntime {
  sdkVersion: string
  siteBaseUrl: string
  functionPreviewUrl?: string
  allowedGuildId?: string
  allowedGuildIds?: readonly string[]
  /** Resolve only the invoking owner’s authorized latest export. */
  latest?(ownerId: string): Promise<Uint8Array | undefined>
  readUpload?(attachment: Attachment): Promise<Uint8Array>
  backendForOwner(ownerId: string, artwork?: StudioArtworkBytes[]): StudioPublicationBackend
  prepare(snapshot: BuildStudioSnapshot, artwork?: StudioArtworkBytes[]): Promise<BuildStudioSnapshot>
  render(snapshot: BuildStudioSnapshot, code?: string, artwork?: StudioArtworkBytes[]): ReturnType<StudioCanonicalRender>
  gameBackground?(id: string): Promise<StudioGameArtwork>
  reserveDelivery: StudioDelivery['reserve']
  allowDeliveryDestination?: (destination: string) => boolean
}

let runtime: BuildCommandRuntime | undefined
export function configureBuildCommand(next: BuildCommandRuntime) { runtime = next }

export function createBuildCommand(getRuntime: () => BuildCommandRuntime | undefined): CommandModule<ChatInputCommandInteraction> {
  return {
    data: data.toJSON(),
    async autocomplete(interaction) {
      const query=String(interaction.options.getFocused()).toLowerCase()
      await interaction.respond(STUDIO_GAME_BACKGROUNDS.filter(image=>image.label.toLowerCase().includes(query)).slice(0,25).map(image=>({name:image.label,value:image.id})))
    },
    skipAppwriteIdentityResolution: true,
    async execute(interaction) {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral })
      const dependencies = getRuntime()
      if (!dependencies || !isBuildGuildAllowed(interaction.guildId, dependencies.allowedGuildId, dependencies.allowedGuildIds)) {
        await interaction.editReply('Build previews are currently unavailable.')
        return
      }
      const ownerId = interaction.user.id
      const attachment = interaction.options.getAttachment('export')
      const platform = await import('@tmrxjd/platform/tools/build-studio')
      let source: ReturnType<typeof platform.previewBuildStudioToolExport>
      try {
        const bytes = attachment ? await (dependencies.readUpload ?? readBuildExportAttachment)(attachment) : await dependencies.latest?.(ownerId)
        if (!bytes) {
          await interaction.editReply('Attach your tool_export.json to /build.')
          return
        }
        source = platform.previewBuildStudioToolExport(bytes)
      } catch {
        await interaction.editReply('Choose a valid official tool_export.json.')
        return
      }
      const draft = platform.createStudioDraft({ ...source, sdkVersion: dependencies.sdkVersion })
      const requestedName = interaction.options.getString?.('name')
      if (requestedName) draft.setTitle(requestedName)
      const artwork:StudioArtworkBytes[]=[]
      let gameImage:StudioGameArtwork|undefined
      const requestedStyle=interaction.options.getString?.('style'),backgroundId=interaction.options.getString?.('background')
      if(requestedStyle&&!BUILD_STUDIO_BOARD_SURFACES.some(style=>style.value===requestedStyle)){await interaction.editReply('Choose a supported board style.');return}
      if(backgroundId){
        if(!STUDIO_GAME_BACKGROUNDS.some(image=>image.id===backgroundId)||!dependencies.gameBackground){await interaction.editReply('This game background is unavailable.');return}
        try{gameImage=await dependencies.gameBackground(backgroundId)}catch{await interaction.editReply('This game background could not be loaded.');return}
      }
      if(requestedStyle||gameImage)draft.setLayout({...draft.snapshot().layout,surface:(requestedStyle??'glass') as NonNullable<BuildStudioSnapshot['layout']['surface']>,...((requestedStyle??'glass')==='glass'?{glassOpacity:BUILD_STUDIO_DEFAULT_GLASS_OPACITY}:{}),...(gameImage?{background:{image:gameImage,fit:'cover',dim:0.6,x:0.5,y:0.5}}:{})})
      const client = interaction.client as ToolsBotClient
      const registry = client.scopedInteractionSessions
      const sessionId = randomUUID()
      let includeImages = true
      const backend = dependencies.backendForOwner(ownerId,artwork)
      const publication = platform.createStudioPublicationSession({
        sessionId, ownerId, expiresAt: Date.now() + TTL, now: Date.now, backend, render: (snapshot, code) => includeImages ? dependencies.render(snapshot, code,artwork) : Promise.resolve([]),
      })
      const delivery = createBuildDiscordDelivery({
        client, ownerId, siteBaseUrl: dependencies.siteBaseUrl, functionPreviewUrl: dependencies.functionPreviewUrl, allowedGuildId: dependencies.allowedGuildId, allowedGuildIds: dependencies.allowedGuildIds, reserve: dependencies.reserveDelivery, allowDestination: dependencies.allowDeliveryDestination,
      })

      type Screen = 'cards' | 'contents' | 'options' | 'presets' | 'preset' | 'preview' | 'servers' | 'channels' | 'confirm'
      const state: {
        screen: Screen; page: number; domain: BuildStudioImportPresetDomain; choices: BuildChoice[]; cardId?: string;
        guild?: BuildChoice; destination?: string; label?: string; preview?: StudioPreview;
      } = { screen: 'cards', page: 0, domain: 'cards', choices: [] }
      const selectedPresets: Partial<Record<BuildStudioImportPresetDomain, string>> = {}
      let revision = 0
      let controls: ReturnType<typeof buildControls>
      let shownPreviewId: string | undefined
      let closed = false
      let active = false
      const show = (screen: Screen) => { state.screen = screen; state.page = 0 }

      function view(note?: string) {
        const buttons: Parameters<typeof buildControls>[1]['buttons'] = []
        let title: string
        let picker: string | undefined
        let choices: BuildChoice[] = []
        const presets = draft.presetChoices()
        switch (state.screen) {
          case 'cards':
            choices = draft.cards()
            title = 'Build cards · ' + choices.filter(card => card.selected).length + ' selected'
            picker = 'Choose cards'
            buttons.push({ id: 'contents', title: 'Card options' })
            if (Object.values(presets).some(items => items && items.length > 1)) buttons.push({ id: 'presets', title: 'Presets' })
            buttons.push({ id: 'preview', title: 'Preview', primary: true }, { id: 'link', title: 'Preview link only' })
            break
          case 'contents':
            title = 'Card options'
            picker = 'Choose a card'
            choices = draft.cards().filter(card=>card.selected)
            buttons.push({ id:'cards',title:'Build cards' })
            break
          case 'options':
            choices = draft.cardOptions(state.cardId!).filter(option => option.available)
              .map(option => ({ id: option.id, title: option.label, selected: option.selected }))
            title = draft.cards().find(card => card.id === state.cardId)?.title ?? 'Card options'
            picker = 'Choose what to show'
            buttons.push({ id: 'contents', title: 'Other card' }, { id: 'preview', title: 'Preview', primary: true }, { id: 'cards', title: 'Build cards' })
            break
          case 'presets':
            title = 'Build presets'
            picker = 'Choose equipment'
            choices = (Object.keys(domains) as BuildStudioImportPresetDomain[])
              .filter(key => (presets[key]?.length ?? 0) > 1).map(id => ({ id, title: domains[id] }))
            buttons.push({ id: 'cards', title: 'Build cards' })
            break
          case 'preset':
            title = domains[state.domain] + ' preset'
            picker = 'Choose preset'
            choices = (presets[state.domain] ?? []).map(item => ({
              ...item, selected: item.id === (selectedPresets[state.domain] ?? 'current'),
            }))
            buttons.push({ id: 'cards', title: 'Build cards' })
            break
          case 'preview':
            title = state.preview?.images.length ? 'Private build preview' : 'Private link preview'
            buttons.push({ id: 'edit', title: 'Back to Edit' }, { id: 'servers', title: 'Choose server', primary: true })
            if (interaction.guildId && interaction.channelId) buttons.push({ id: 'here', title: 'This channel' })
            break
          case 'servers':
          case 'channels':
            title = state.screen === 'servers' ? 'Choose a server' : 'Choose a channel in ' + escapeMarkdown(state.guild?.title ?? '')
            picker = state.screen === 'servers' ? 'Server' : 'Channel'
            choices = state.choices
            buttons.push({ id: 'edit', title: 'Back to Edit' }, { id: 'back', title: 'Preview' })
            break
          case 'confirm':
            title = 'Share to ' + state.label
            buttons.push({ id: 'edit', title: 'Back to Edit' }, { id: 'back', title: 'Change destination' }, { id: 'share', title: 'Share', primary: true })
        }
        controls = buildControls('build:' + sessionId + ':' + ++revision, {
          choices, picker, page: state.page, multiple: state.screen === 'cards' || state.screen === 'options', buttons,
        })
        const media = state.preview ? buildStudioDiscordMedia(state.preview.images) : undefined
        const replaceFiles = shownPreviewId !== state.preview?.previewId
        shownPreviewId = state.preview?.previewId
        return {
          content: title + (note ? '\n' + note : ''), components: controls.rows, embeds: media?.embeds ?? [],
          ...(replaceFiles ? { attachments: [], files: media?.files ?? [] } : {}),
          allowedMentions: { parse: [] },
        }
      }

      await interaction.editReply(view())
      const message = await interaction.fetchReply()
      const register = () => registry.register({
        sessionId, ownerUserId: ownerId, messageId: message.id, componentCustomIds: controls.ids, ttlMs: TTL,
      })
      register()
      const collector = message.createMessageComponentCollector({
        time: TTL,
        filter: component => controls.ids.includes(component.customId) && registry.owns(component),
      })

      async function pick(values: string[]) {
        const items = values.map(value => /^(?:0|[1-9]\d?)$/.test(value) ? controls.pageChoices[Number(value)] : undefined)
          .filter((item): item is BuildChoice => item !== undefined)
        if (items.length !== values.length || new Set(items).size !== items.length) return
        if (state.screen === 'options' && state.cardId) {
          const currentPageIds = new Set(controls.pageChoices.map(item => item.id))
          const offPage = draft.cardOptions(state.cardId)
            .filter(option => option.available && option.selected && !currentPageIds.has(option.id))
          draft.setCardOptions(state.cardId, [...offPage, ...items].map(item => item.id))
          return
        }
        if (state.screen === 'cards') {
          const offPage = draft.cards().filter(card => card.selected && !controls.pageChoices.some(item => card.id === item.id))
          draft.setCards([...offPage, ...items].map(choice => choice.id))
          return
        }
        const choice = items[0]
        if (!choice || items.length !== 1) return
        if (state.screen === 'contents') {
          state.cardId = choice.id
          show('options')
        } else if (state.screen === 'presets') {
          state.domain = choice.id as BuildStudioImportPresetDomain
          show('preset')
        } else if (state.screen === 'preset') {
          draft.setPresets({ [state.domain]: choice.id })
          selectedPresets[state.domain] = choice.id
          show('cards')
        } else if (state.screen === 'servers') {
          state.guild = choice
          state.choices = await buildChannels(client, ownerId, choice.id)
          show('channels')
        } else if (state.screen === 'channels' && state.guild) {
          state.destination = state.guild.id + '/' + choice.id
          state.label = escapeMarkdown(choice.title) + ' · ' + escapeMarkdown(state.guild.title)
          show('confirm')
        }
      }

      collector.on('collect', async component => {
        if (closed || !controls.ids.includes(component.customId) || !registry.owns(component)) return
        if (active) {
          await component.deferUpdate().catch(() => {})
          return
        }
        active = true
        let note: string | undefined
        try {
          await component.deferUpdate()
          const action = component.customId.split(':').pop()
          if (action === 'prev') state.page--
          if (action === 'next') state.page++
          if (action === 'cards') show('cards')
          if (action === 'contents') show('contents')
          if (action === 'presets') show('presets')
          if (action === 'back') show('preview')
          if (action === 'pick' && component.isStringSelectMenu()) await pick(component.values)
          if (action === 'edit') {
            await publication.edit(ownerId)
            state.preview = undefined
            state.destination = undefined
            show('cards')
          }
          if (action === 'preview' || action === 'link') {
            includeImages = action === 'preview'
            if (!draft.cards().some(card => card.selected)) note = 'Choose at least one card.'
            else {
              const measured = await dependencies.prepare(draft.snapshot(),artwork)
              const frozen = platform.freezeStudioDraftTitle(measured, draft.title())
              state.preview = await publication.preview(ownerId, frozen)
              show('preview')
            }
          }
          if (action === 'servers') {
            state.choices = await buildServers(client, ownerId, dependencies.allowedGuildId, dependencies.allowedGuildIds)
            show('servers')
            if (!state.choices.length) note = 'No eligible servers found.'
          }
          if (action === 'here' && interaction.guildId && interaction.channelId) {
            const destination = interaction.guildId + '/' + interaction.channelId
            const channel = await buildShareChannel(client, ownerId, destination)
            if (channel) {
              state.destination = destination
              state.label = '#' + escapeMarkdown(channel.name) + ' · ' + escapeMarkdown(channel.guild.name)
              show('confirm')
            } else note = 'You and the bot need permission to post here.'
          }
          if (action === 'share' && state.preview && state.destination) {
            const outcome = await publication.confirm(ownerId, state.preview.previewId, state.destination, delivery)
            collector.stop(outcome)
            const url = dependencies.functionPreviewUrl ? platform.buildStudioSharePreviewUrl(dependencies.functionPreviewUrl, state.preview.code) : platform.buildStudioSharePageUrl(dependencies.siteBaseUrl, state.preview.code)
            await interaction.editReply({
              content: outcome === 'sent' ? 'Shared to ' + state.label + '\n' + url : 'This share was already attempted.',
              components: [],
            })
          }
        } catch {
          if (publication.phase === 'failed') {
            collector.stop('uncertain')
            await interaction.editReply({ content: 'Sharing could not be confirmed. Check the destination before trying again.', components: [] }).catch(() => {})
          } else note = publication.phase === 'ready'
            ? 'Could not share to that destination. Check channel permissions.'
            : 'Could not prepare the build. Try a smaller collage or preview the link only.'
        } finally {
          if (!closed) {
            const payload = view(note)
            register()
            await interaction.editReply(payload).catch(() => collector.stop('unavailable'))
          }
          active = false
        }
      })
      collector.on('end', (_collected, reason) => {
        closed = true
        registry.unregister(sessionId)
        if (reason === 'time' || reason === 'unavailable') {
          if (state.preview && publication.phase === 'ready') void backend.discard(state.preview.code).catch(() => {})
          void interaction.editReply({ content: 'Build session closed.', components: [], embeds: [], attachments: [] }).catch(() => {})
        }
      })
    },
  }
}

export const buildCommand = createBuildCommand(() => runtime)
