import { BUILD_STUDIO_DEFAULT_GLASS_OPACITY } from '@tmrxjd/platform/tools/build-studio'
import { randomUUID } from 'node:crypto'
import { escapeMarkdown, FileUploadBuilder, LabelBuilder, MessageFlags, ModalBuilder, SlashCommandBuilder, TextInputBuilder, TextInputStyle, type Attachment, type ChatInputCommandInteraction } from 'discord.js'
import type { BuildStudioImportPresetDomain, BuildStudioSnapshot, StudioCanonicalRender, StudioDelivery, StudioPreview, StudioPublicationBackend, BuildStudioShare, BuildStudioShareSummary } from '@tmrxjd/platform/tools/build-studio'
import type { CommandModule } from '../core/command-types'
import type { ToolsBotClient } from '../core/tools-bot-client'
import { buildShareChannel, buildStudioDiscordMedia, createBuildDiscordDelivery, isBuildGuildAllowed } from '../services/build-studio-adapter'
import { BuildExportAttachmentError, readBuildExportAttachment } from '../services/build-studio-adapter-source'
import { logger } from '../core/logger'
import { buildControls, type BuildChoice } from './build-controls'
import { buildChannels, buildServers } from './build-destinations'
import { BUILD_STUDIO_BOARD_SURFACES } from '@tmrxjd/platform/tools/build-studio/build-studio-surfaces'
import { STUDIO_GAME_BACKGROUNDS } from '@tmrxjd/platform/tools/build-studio/build-studio-background-catalog'
import type { StudioArtworkBytes,StudioGameArtwork } from '@tmrxjd/platform/tools/build-studio/build-studio-artwork'

const TTL = 10 * 60_000
const domains = { cards: 'Cards', modules: 'Modules', workshop: 'Workshop', bots: 'Bots' }
const data = new SlashCommandBuilder().setName('build').setDescription('Create or share a build collage')

export interface BuildCommandRuntime {
  sdkVersion: string
  siteBaseUrl: string
  functionPreviewUrl?: string
  allowedGuildId?: string
  allowedGuildIds?: readonly string[]
  /** Resolve only the invoking owner’s authorized latest export. */
  latest?(ownerId: string): Promise<Uint8Array | undefined>
  readUpload?(attachment: Attachment): Promise<Uint8Array>
  listPublished?(ownerId: string, cursor?: string): Promise<{ shares: BuildStudioShareSummary[]; nextCursor: string | null }>
  readPublished?(ownerId: string, code: string): Promise<BuildStudioShare>
  publishedCover?(code: string, ownerId: string): Promise<Uint8Array>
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
    skipAppwriteIdentityResolution: true,
    async execute(interaction) {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral })
      const dependencies = getRuntime()
      if (!dependencies || !isBuildGuildAllowed(interaction.guildId, dependencies.allowedGuildId, dependencies.allowedGuildIds)) {
        await interaction.editReply('Build previews are currently unavailable.')
        return
      }
      const ownerId = interaction.user.id
      const platform = await import('@tmrxjd/platform/tools/build-studio')
      let draft: ReturnType<typeof platform.createStudioDraft>
      let existingShare: BuildStudioShare | undefined
      const artwork: StudioArtworkBytes[] = []
      async function importSource(attachment?: Attachment) {
        let bytes: Uint8Array | undefined
        try { bytes = attachment ? await (dependencies!.readUpload ?? readBuildExportAttachment)(attachment) : await dependencies!.latest?.(ownerId) }
        catch (error) {
          const category = error instanceof BuildExportAttachmentError ? error.category : 'source-unavailable'
          logger.warn('Build Studio source unavailable: ' + category)
          return category === 'attachment-size' ? 'Choose a tool_export.json of 10 MiB or less.' : 'Could not download the export. Choose the file again.'
        }
        if (!bytes) return 'No saved export found. Upload your tool_export.json.'
        try { draft = platform.createStudioDraft({ ...platform.previewBuildStudioToolExport(bytes), sdkVersion: dependencies!.sdkVersion }) }
        catch { logger.warn('Build Studio source unavailable: export-parse'); return 'Choose a valid official tool_export.json.' }
        show('cards')
      }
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

      type Screen = 'home' | 'source' | 'existing' | 'appearance' | 'style' | 'background' | 'cards' | 'contents' | 'options' | 'presets' | 'preset' | 'preview' | 'servers' | 'channels' | 'confirm'
      const state: {
        screen: Screen; page: number; domain: BuildStudioImportPresetDomain; choices: BuildChoice[]; cardId?: string;
        guild?: BuildChoice; destination?: string; label?: string; preview?: StudioPreview;
      } = { screen: 'home', page: 0, domain: 'cards', choices: [] }
      let existingCursor: string | undefined
      let nextExistingCursor: string | null = null
      const previousExistingCursors: (string | undefined)[] = []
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
        const presets = draft?.presetChoices() ?? {}
        switch (state.screen) {
          case 'home':
            title = 'Build collage'
            buttons.push({ id: 'create', title: 'Create New', primary: true }, { id: 'existing', title: 'Share Existing' })
            break
          case 'source':
            title = 'Create a build collage'
            buttons.push({ id: 'upload', title: 'Upload tool_export.json', primary: true })
            if (dependencies!.latest) buttons.push({ id: 'latest', title: 'Use latest export' })
            buttons.push({ id: 'home', title: 'Back' })
            break
          case 'existing':
            title = 'Your published builds'
            choices = state.choices
            picker = 'Choose a build'
            if (previousExistingCursors.length) buttons.push({ id: 'existing-prev', title: 'Previous' })
            if (nextExistingCursor) buttons.push({ id: 'existing-next', title: 'Next' })
            buttons.push({ id: 'home', title: 'Back' })
            break
          case 'appearance':
            title = 'Appearance - ' + escapeMarkdown(draft.title())
            buttons.push({ id: 'rename', title: 'Name' }, { id: 'style', title: 'Card style' }, { id: 'background', title: 'Background' }, { id: 'cards', title: 'Done', primary: true })
            break
          case 'style':
            title = 'Card style'
            choices = BUILD_STUDIO_BOARD_SURFACES.map(item => ({ id: item.value, title: item.name, selected: draft.snapshot().layout.surface === item.value }))
            picker = 'Choose a style'
            buttons.push({ id: 'appearance', title: 'Back' })
            break
          case 'background':
            title = 'Background'
            choices = [{ id: 'none', title: 'No background', selected: !draft.snapshot().layout.background?.image }, ...STUDIO_GAME_BACKGROUNDS.map(item => ({ id: item.id, title: item.label, selected: draft.snapshot().layout.background?.image && 'assetId' in draft.snapshot().layout.background!.image! && (draft.snapshot().layout.background!.image as StudioGameArtwork).assetId === item.id }))]
            picker = 'Choose a background'
            buttons.push({ id: 'appearance', title: 'Back' })
            break
          case 'cards':
            choices = draft.cards()
            title = 'Build cards · ' + choices.filter(card => card.selected).length + ' selected'
            picker = 'Choose cards'
            buttons.push({ id: 'contents', title: 'Card options' }, { id: 'appearance', title: 'Appearance' })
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
            title = existingShare
              ? 'Private preview: ' + escapeMarkdown(existingShare.snapshot.boards?.[0]?.name ?? existingShare.code)
              : state.preview?.images.length ? 'Private build preview' : 'Private link preview'
            buttons.push(existingShare ? { id: 'existing', title: 'Choose another' } : { id: 'edit', title: 'Back to Edit' }, { id: 'servers', title: 'Choose server', primary: true })
            if (interaction.guildId && interaction.channelId) buttons.push({ id: 'here', title: 'This channel' })
            break
          case 'servers':
          case 'channels':
            title = state.screen === 'servers' ? 'Choose a server' : 'Choose a channel in ' + escapeMarkdown(state.guild?.title ?? '')
            picker = state.screen === 'servers' ? 'Server' : 'Channel'
            choices = state.choices
            buttons.push(...(existingShare ? [] : [{ id: 'edit', title: 'Back to Edit' }]), { id: 'back', title: 'Preview' })
            break
          case 'confirm':
            title = 'Share to ' + state.label
            buttons.push(...(existingShare ? [] : [{ id: 'edit', title: 'Back to Edit' }]), { id: 'back', title: 'Change destination' }, { id: 'share', title: 'Share', primary: true })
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
      const register = (modalCustomId?: string) => registry.register({
        sessionId, ownerUserId: ownerId, messageId: message.id, componentCustomIds: controls.ids, ...(modalCustomId ? { modalCustomIds: [modalCustomId] } : {}), ttlMs: TTL,
      })
      register()
      const collector = message.createMessageComponentCollector({
        time: TTL,
        filter: component => controls.ids.includes(component.customId) && registry.owns(component),
      })

      async function loadExisting(cursor?: string) {
        if (!dependencies!.listPublished || !dependencies!.readPublished) throw new Error('Published builds unavailable.')
        const result = await dependencies!.listPublished(ownerId, cursor)
        existingCursor = cursor
        nextExistingCursor = result.nextCursor
        state.choices = result.shares.map(item => ({ id: item.code, title: item.preset[0].toUpperCase() + item.preset.slice(1) + ' - ' + item.publishedAt.slice(0, 10) + ' - ' + item.code }))
        existingShare = undefined
        state.preview = undefined
        show('existing')
      }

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
        if (state.screen === 'existing') {
          const share = await dependencies!.readPublished!(ownerId, choice.id)
          if (share.code !== choice.id || Date.parse(share.expiresAt) <= Date.now()) throw new Error('Build unavailable.')
          const image = share.pngAvailable && dependencies!.publishedCover ? await dependencies!.publishedCover(share.code, ownerId) : undefined
          existingShare = share
          state.preview = { code: share.code, snapshot: share.snapshot, images: image ? [{ boardId: 'cover', png: image }] : [], previewId: 'existing:' + share.code, revision: 0 }
          show('preview')
        } else if (state.screen === 'style') {
          const surface = choice.id as NonNullable<BuildStudioSnapshot['layout']['surface']>
          draft.setLayout({ ...draft.snapshot().layout, surface, ...(surface === 'glass' ? { glassOpacity: BUILD_STUDIO_DEFAULT_GLASS_OPACITY } : {}) })
          show('appearance')
        } else if (state.screen === 'background') {
          const { background: _previous, ...layout } = draft.snapshot().layout
          if (choice.id === 'none') draft.setLayout(layout)
          else {
            if (!dependencies!.gameBackground) throw new Error('Background unavailable.')
            const image = await dependencies!.gameBackground(choice.id)
            draft.setLayout({ ...layout, background: { image, fit: 'cover', dim: 0.6, x: 0.5, y: 0.5 } })
          }
          show('appearance')
        } else if (state.screen === 'contents') {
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
          const action = component.customId.split(':').pop()
          if ((action === 'upload' || action === 'rename') && component.isButton()) {
            const modalId = 'build:' + sessionId + ':modal:' + revision
            register(modalId)
            const modal = new ModalBuilder().setCustomId(modalId).setTitle(action === 'upload' ? 'Import tool export' : 'Build name')
            if (action === 'upload') modal.addLabelComponents(new LabelBuilder().setLabel('tool_export.json').setFileUploadComponent(new FileUploadBuilder().setCustomId('export').setMinValues(1).setMaxValues(1).setRequired(true)))
            else modal.addLabelComponents(new LabelBuilder().setLabel('Build name').setTextInputComponent(new TextInputBuilder().setCustomId('name').setStyle(TextInputStyle.Short).setRequired(true).setMinLength(1).setMaxLength(48).setValue(draft.title())))
            await component.showModal(modal)
            const submitted = await component.awaitModalSubmit({ time: 120_000, filter: item => item.customId === modalId && item.user.id === ownerId && item.guildId === interaction.guildId && item.channelId === interaction.channelId && registry.owns(item) }).catch(() => undefined)
            if (!submitted || !submitted.isFromMessage() || closed) return
            await submitted.deferUpdate()
            if (action === 'upload') {
              const files = submitted.fields.getUploadedFiles('export', true)
              if (files.size !== 1) note = 'Choose one tool_export.json.'
              else note = await importSource(files.first()!)
            } else draft.setTitle(submitted.fields.getTextInputValue('name'))
            return
          }
          await component.deferUpdate()
          if (action === 'home') { existingShare = undefined; state.preview = undefined; show('home') }
          if (action === 'create') show('source')
          if (action === 'latest') note = await importSource()
          if (action === 'existing') { previousExistingCursors.length = 0; await loadExisting(); if (!state.choices.length) note = 'No active published builds.' }
          if (action === 'existing-next' && nextExistingCursor) { previousExistingCursors.push(existingCursor); await loadExisting(nextExistingCursor) }
          if (action === 'existing-prev' && previousExistingCursors.length) await loadExisting(previousExistingCursors.pop())
          if (action === 'appearance') show('appearance')
          if (action === 'style') show('style')
          if (action === 'background') show('background')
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
            let outcome: 'sent' | 'duplicate'
            if (existingShare) {
              const frozen = await dependencies!.readPublished!(ownerId, existingShare.code)
              if (frozen.code !== existingShare.code || frozen.publishedAt !== existingShare.publishedAt || frozen.pngAvailable !== existingShare.pngAvailable || Date.parse(frozen.expiresAt) <= Date.now()) throw new Error('Published build changed.')
              if (!await delivery.authorize(ownerId, state.destination)) throw new Error('Destination unavailable.')
              const key = 'build:' + frozen.code + ':' + state.destination
              if (!await delivery.reserve(key, state.destination)) outcome = 'duplicate'
              else {
                if (!await delivery.authorize(ownerId, state.destination)) throw new Error('Destination unavailable.')
                try { await delivery.send({ key, destination: state.destination, share: frozen, images: state.preview.images }) }
                catch { collector.stop('uncertain'); await interaction.editReply({ content: 'Sharing could not be confirmed. Check the destination before trying again.', components: [] }).catch(() => {}); return }
                outcome = 'sent'
              }
            } else outcome = await publication.confirm(ownerId, state.preview.previewId, state.destination, delivery)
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
          } else if (state.screen === 'home' || state.screen === 'existing') note = 'Could not open your published builds. Try again.'
          else if (existingShare || publication.phase === 'ready') note = 'Could not share to that destination. Check channel permissions.'
          else if (state.screen === 'appearance' || state.screen === 'style' || state.screen === 'background') note = 'Could not update the appearance.'
          else note = 'Could not prepare the build. Try a smaller collage or preview the link only.'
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
          if (!existingShare && state.preview && publication.phase === 'ready') void backend.discard(state.preview.code).catch(() => {})
          void interaction.editReply({ content: 'Build session closed.', components: [], embeds: [], attachments: [] }).catch(() => {})
        }
      })
    },
  }
}

export const buildCommand = createBuildCommand(() => runtime)
