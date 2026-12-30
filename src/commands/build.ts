import { BUILD_STUDIO_DEFAULT_GLASS_OPACITY } from '@tmrxjd/platform/tools/build-studio'
import { randomUUID } from 'node:crypto'
import { escapeMarkdown, EmbedBuilder, LabelBuilder, MessageFlags, ModalBuilder, SlashCommandBuilder, StringSelectMenuBuilder, TextInputBuilder, TextInputStyle, type Attachment, type ChatInputCommandInteraction, type ModalSubmitInteraction, type ButtonInteraction } from 'discord.js'
import type { BuildStudioImportPresetDomain, BuildStudioSnapshot, StudioCanonicalRender, StudioDelivery, StudioPreview, StudioPublicationBackend, BuildStudioShare, BuildStudioShareSummary } from '@tmrxjd/platform/tools/build-studio'
import type { CommandModule } from '../core/command-types'
import type { ToolsBotClient } from '../core/tools-bot-client'
import { buildStudioDiscordMedia, createBuildDiscordDelivery, isBuildGuildAllowed } from '../services/build-studio-adapter'
import { BuildExportAttachmentError, readBuildExportAttachment } from '../services/build-studio-adapter-source'
import { logger } from '../core/logger'
import { buildControls, type BuildChoice } from './build-controls'
import { BUILD_STUDIO_BOARD_SURFACES } from '@tmrxjd/platform/tools/build-studio/build-studio-surfaces'
import { STUDIO_GAME_BACKGROUNDS } from '@tmrxjd/platform/tools/build-studio/build-studio-background-catalog'
import type { StudioArtworkBytes,StudioGameArtwork } from '@tmrxjd/platform/tools/build-studio/build-studio-artwork'

const TTL = 10 * 60_000
const domains = { cards: 'Cards', modules: 'Modules', workshop: 'Workshop', bots: 'Bots' }
const data = new SlashCommandBuilder().setName('build').setDescription('Create or share a build collage')
  .addSubcommand(command => command.setName('create').setDescription('Create a build collage')
    .addAttachmentOption(option => option.setName('export').setDescription('tool_export.json (omit to use your latest export)')))
  .addSubcommand(command => command.setName('share').setDescription('Share one of your saved build collages'))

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
    async execute(command) {
      const dependencies = getRuntime()
      if (!dependencies || !isBuildGuildAllowed(command.guildId, dependencies.allowedGuildId, dependencies.allowedGuildIds) || !command.guildId || !command.channelId) {
        await command.reply({ content: 'Build collages are unavailable here.', flags: MessageFlags.Ephemeral })
        return
      }
      const ownerId = command.user.id
      const client = command.client as ToolsBotClient
      const registry = client.scopedInteractionSessions
      const sessionId = randomUUID()
      const operation = command.options.getSubcommand()
      const platformPromise = import('@tmrxjd/platform/tools/build-studio')
      type Draft = ReturnType<Awaited<typeof platformPromise>['createStudioDraft']>
      let draft!: Draft
      let interaction: ChatInputCommandInteraction | ModalSubmitInteraction = command
      let existingShare: BuildStudioShare | undefined
      const artwork: StudioArtworkBytes[] = []
      let initialNote: string | undefined
      let autoPreview = true
      const selectedPresets: Partial<Record<BuildStudioImportPresetDomain, string>> = {}

      if (operation === 'create') {
        const attachment = command.options.getAttachment('export')
        const scan = (async (): Promise<{ draft: Draft; available: ReturnType<Draft['cards']>; presets: ReturnType<Draft['presetChoices']>; catalog: ReturnType<Awaited<typeof platformPromise>['previewBuildStudioToolExport']>['presets']; surface: BuildStudioSnapshot['layout']['surface'] } | { error: string }> => {
          let bytes: Uint8Array | undefined
          try {
            bytes = attachment ? await (dependencies.readUpload ?? readBuildExportAttachment)(attachment) : await dependencies.latest?.(ownerId)
          } catch (error) {
            const category = error instanceof BuildExportAttachmentError ? error.category : 'source-unavailable'
            logger.warn('Build Studio source unavailable: ' + category)
            return { error: category === 'attachment-size' ? 'Choose a tool_export.json of 10 MiB or less.' : 'Could not download the export. Choose the file again.' }
          }
          if (!bytes) return { error: 'No saved export found. Attach your tool_export.json to /build create.' }
          try {
            const platform = await platformPromise
            const imported = platform.previewBuildStudioToolExport(bytes)
            const draft = platform.createStudioDraft({ ...imported, sdkVersion: dependencies.sdkVersion })
            const available = draft.cards()
            return { draft, available, presets: draft.presetChoices(), catalog: imported.presets, surface: available.some(card=>card.selected) ? draft.snapshot().layout.surface : undefined }
          } catch {
            logger.warn('Build Studio source unavailable: export-parse')
            return { error: 'Choose a valid official tool_export.json.' }
          }
        })()
        // A Discord modal must be the initial acknowledgement. If source discovery
        // needs longer than the safe ack budget, acknowledge visibly first.
        let scanTimer: ReturnType<typeof setTimeout> | undefined
        const scannedFast = attachment && attachment.size > 1024 * 1024 ? undefined : await Promise.race([scan, new Promise<undefined>(resolve => { scanTimer = setTimeout(() => resolve(undefined), 1500) })]).finally(() => { if (scanTimer) clearTimeout(scanTimer) })
        let trigger: ChatInputCommandInteraction | ButtonInteraction = command
        if (!scannedFast) await command.reply({ content: 'Scanning your export…', flags: MessageFlags.Ephemeral })
        const result = scannedFast ?? await scan
        if ('error' in result) {
          if (scannedFast) await command.reply({ content: result.error, flags: MessageFlags.Ephemeral })
          else await command.editReply({ content: result.error, components: [] })
          return
        }
        draft = result.draft
        const available = result.available
        if (!available.length) {
          if (scannedFast) await command.reply({ content: 'No shareable sections found in that export.', flags: MessageFlags.Ephemeral })
          else await command.editReply('No shareable sections found in that export.')
          return
        }
        if (!scannedFast) {
          const controls = buildControls('build:' + sessionId + ':scan', { buttons: [{ id: 'customize', title: 'Customize', primary: true }] })
          await command.editReply({ content: 'Export ready.', components: controls.rows })
          const message = await command.fetchReply()
          registry.register({ sessionId, ownerUserId: ownerId, messageId: message.id, componentCustomIds: controls.ids, ttlMs: TTL })
          const selected = await message.awaitMessageComponent({ time: 120_000, filter: item => item.isButton() && controls.ids.includes(item.customId) && registry.owns(item) }).catch(() => undefined)
          if (!selected?.isButton()) { registry.unregister(sessionId); return }
          trigger = selected
        }
        const modalId = 'build:' + sessionId + ':create'
        const modal = new ModalBuilder().setCustomId(modalId).setTitle('Create build collage')
        const presetsByName = new Map<string, { title: string; values: Partial<Record<BuildStudioImportPresetDomain, string>> }>()
        for (const domain of Object.keys(domains) as BuildStudioImportPresetDomain[]) {
          for (const preset of result.presets[domain] ?? []) {
            if (preset.id === 'current') continue
            // Only names actually supplied by the export; SDK padding/default names are not saved user presets.
            const title = result.catalog?.[domain]?.find(choice => choice.id === preset.id && !choice.unavailable)?.sourceName?.trim()
            if (!title) continue
            const key = title.toLowerCase()
            const entry = presetsByName.get(key) ?? { title, values: {} }
            if (entry.values[domain]) continue
            entry.values[domain] = preset.id
            presetsByName.set(key, entry)
          }
        }
        const presetChoices = [...presetsByName.values()].slice(0, 24)
        if (presetChoices.length) modal.addLabelComponents(new LabelBuilder().setLabel('Preset').setStringSelectMenuComponent(
          new StringSelectMenuBuilder().setCustomId('preset').setMinValues(1).setMaxValues(1)
            .addOptions({ label: 'Current loadout', value: 'current', default: true }, ...presetChoices.map((item, index) => ({ label: item.title.slice(0, 100), value: String(index) })))))
        if (available.length > 1) modal.addLabelComponents(new LabelBuilder().setLabel('Sections').setStringSelectMenuComponent(
          new StringSelectMenuBuilder().setCustomId('sections').setMinValues(1).setMaxValues(available.length)
            .setOptions(available.map(card => ({ label: card.title.slice(0, 100), value: card.id, default: card.selected })))))
        const initialName = draft.title()
        modal.addLabelComponents(new LabelBuilder().setLabel('Build name').setTextInputComponent(
          new TextInputBuilder().setCustomId('name').setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(48).setValue(initialName)))
        modal.addLabelComponents(new LabelBuilder().setLabel('Card style').setStringSelectMenuComponent(
          new StringSelectMenuBuilder().setCustomId('style').setMinValues(1).setMaxValues(1)
            .setOptions(BUILD_STUDIO_BOARD_SURFACES.map(item => ({ label: item.name, value: item.value, default: item.value === (result.surface ?? 'solid') })))))
        const backgrounds = STUDIO_GAME_BACKGROUNDS.slice(0, 24)
        if (dependencies.gameBackground && backgrounds.length) modal.addLabelComponents(new LabelBuilder().setLabel('Background').setDescription('More backgrounds are available in the editor.').setStringSelectMenuComponent(
          new StringSelectMenuBuilder().setCustomId('background').setMinValues(1).setMaxValues(1)
            .addOptions({ label: 'No background', value: 'none', default: true }, ...backgrounds.map(item => ({ label: item.label, value: item.id })))))
        registry.register({ sessionId, ownerUserId: ownerId, modalCustomIds: [modalId], ttlMs: TTL })
        let modalAccepted = false
        try {
          await trigger.showModal(modal)
          const submit = await trigger.awaitModalSubmit({ time: 120_000, filter: item => item.customId === modalId && item.user.id === ownerId && item.guildId === command.guildId && item.channelId === command.channelId && registry.owns(item) }).catch(() => undefined)
          if (!submit) return
          if (scannedFast) {
            await submit.reply({ content: 'Preparing your preview…', flags: MessageFlags.Ephemeral })
            interaction = submit
          } else {
            if (!submit.isFromMessage()) return
            await submit.deferUpdate()
            await command.editReply({ content: 'Preparing your preview…', components: [] })
          }
          modalAccepted = true
          if (presetChoices.length) {
            const value = submit.fields.getStringSelectValues('preset')[0]
            if (value !== 'current') {
              const chosen = /^\d{1,2}$/.test(value ?? '') ? presetChoices[Number(value)] : undefined
              if (!chosen) throw new Error('Invalid preset.')
              draft.setPresets(chosen.values)
              Object.assign(selectedPresets, chosen.values)
            }
          }
          const selected = available.length === 1 ? [available[0]!.id] : submit.fields.getStringSelectValues('sections')
          const allowed = new Set(draft.cards().map(card => card.id))
          const chosen = selected.filter(id => allowed.has(id))
          if (chosen.length !== selected.length) initialNote = 'Some selected sections are not available for this preset.'
          if (!chosen.length) initialNote = 'Choose at least one available section.'
          draft.setCards(chosen)
          const name = submit.fields.getTextInputValue('name').trim()
          if (name && name !== initialName) draft.setTitle(name)
          const style = submit.fields.getStringSelectValues('style')[0]
          if (!BUILD_STUDIO_BOARD_SURFACES.some(item => item.value === style)) throw new Error('Invalid style.')
          if (chosen.length) {
            const surface = style as NonNullable<BuildStudioSnapshot['layout']['surface']>
            let layout = { ...draft.snapshot().layout, surface, ...(surface === 'glass' ? { glassOpacity: BUILD_STUDIO_DEFAULT_GLASS_OPACITY } : {}) }
            if (dependencies.gameBackground && backgrounds.length) {
              const value = submit.fields.getStringSelectValues('background')[0]
              if (value !== 'none') {
                if (!backgrounds.some(item => item.id === value)) throw new Error('Invalid background.')
                layout = { ...layout, background: { image: await dependencies.gameBackground(value), fit: 'cover', dim: 0.6, x: 0.5, y: 0.5 } }
              }
            }
            draft.setLayout(layout)
          }
        } catch {
          logger.warn('Build Studio create settings could not be applied.')
          if (!modalAccepted) {
            if (!scannedFast) await command.editReply({ content: 'Could not open customization. Run /build create again.', components: [] }).catch(() => {})
            return
          }
          // Source and any valid choices remain private in the draft; let the owner correct settings.
          initialNote = 'Some settings could not be applied. Review your available options.'
          autoPreview = false
        } finally { registry.unregister(sessionId) }
      } else if (operation === 'share') {
        await command.reply({ content: 'Loading your saved builds…', flags: MessageFlags.Ephemeral })
      } else return

      const platform = await platformPromise
      let includeImages = true
      let shareStage: 'idle' | 'authorize' | 'reserve' | 'finalize' | 'discord-send' = 'idle'
      const rawBackend = dependencies.backendForOwner(ownerId,artwork)
      const backend: StudioPublicationBackend = { ...rawBackend, async finalize(code, png) { shareStage = 'finalize'; return rawBackend.finalize(code,png) } }
      const publication = platform.createStudioPublicationSession({
        sessionId, ownerId, expiresAt: Date.now() + TTL, now: Date.now, backend, render: (snapshot, code) => includeImages ? dependencies.render(snapshot, code,artwork) : Promise.resolve([]),
      })
      const rawDelivery = createBuildDiscordDelivery({
        client, ownerId, siteBaseUrl: dependencies.siteBaseUrl, functionPreviewUrl: dependencies.functionPreviewUrl, allowedGuildId: dependencies.allowedGuildId, allowedGuildIds: dependencies.allowedGuildIds, reserve: dependencies.reserveDelivery, allowDestination: dependencies.allowDeliveryDestination,
      })
      const delivery: StudioDelivery = {
        async authorize(owner,destination) { shareStage = 'authorize'; return rawDelivery.authorize(owner,destination) },
        async reserve(key,destination) { shareStage = 'reserve'; return rawDelivery.reserve(key,destination) },
        async send(value) { shareStage = 'discord-send'; return rawDelivery.send(value) },
      }
      const destination = command.guildId + '/' + command.channelId

      type Screen = 'existing' | 'appearance' | 'style' | 'background' | 'cards' | 'contents' | 'options' | 'presets' | 'preset' | 'preview'
      const state: {
        screen: Screen; page: number; domain: BuildStudioImportPresetDomain; choices: BuildChoice[]; cardId?: string;
        preview?: StudioPreview;
      } = { screen: operation === 'share' ? 'existing' : 'cards', page: 0, domain: 'cards', choices: [] }
      let existingCursor: string | undefined
      let nextExistingCursor: string | null = null
      let canChooseAnother = false
      const previousExistingCursors: (string | undefined)[] = []
      let revision = 0
      let controls: ReturnType<typeof buildControls>
      let shownPreviewId: string | undefined
      let previewFingerprint: string | undefined
      let closed = false
      let active = false
      const show = (screen: Screen) => { state.screen = screen; state.page = 0 }

      function view(note?: string) {
        const buttons: Parameters<typeof buildControls>[1]['buttons'] = []
        let title: string
        let picker: string | undefined
        let choices: BuildChoice[] = []
        const presets = state.screen === 'cards' || state.screen === 'presets' || state.screen === 'preset' ? draft.presetChoices() : {}
        switch (state.screen) {
          case 'existing':
            title = 'Your published builds'
            choices = state.choices
            picker = 'Choose a build'
            if (previousExistingCursors.length) buttons.push({ id: 'existing-prev', title: 'Previous' })
            if (nextExistingCursor) buttons.push({ id: 'existing-next', title: 'Next' })

            break
          case 'appearance':
            title = 'Appearance - ' + escapeMarkdown(draft.title())
            buttons.push({ id: 'rename', title: 'Name' }, { id: 'style', title: 'Card style' }, { id: 'background', title: 'Background' }, { id: 'cards', title: 'Done', primary: true })
            break
          case 'style': {
            title = 'Card style'
            const surface = draft.snapshot().layout.surface
            choices = BUILD_STUDIO_BOARD_SURFACES.map(item => ({ id: item.value, title: item.name, selected: surface === item.value }))
            picker = 'Choose a style'
            buttons.push({ id: 'appearance', title: 'Back' })
            break
          }
          case 'background': {
            title = 'Background'
            const image = draft.snapshot().layout.background?.image
            const selectedId = image && 'assetId' in image ? image.assetId : undefined
            choices = [{ id: 'none', title: 'No background', selected: !image }, ...STUDIO_GAME_BACKGROUNDS.map(item => ({ id: item.id, title: item.label, selected: selectedId === item.id }))]
            picker = 'Choose a background'
            buttons.push({ id: 'appearance', title: 'Back' })
            break
          }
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
            title = state.preview?.images.length ? 'Build preview' : 'Link preview'
            if (existingShare && canChooseAnother) buttons.push({ id: 'existing', title: 'Choose another' })
            if (!existingShare) buttons.push({ id: 'edit', title: 'Back to Edit' })
            buttons.push({ id: 'share', title: 'Share', success: true })
            break
        }
        controls = buildControls('build:' + sessionId + ':' + ++revision, {
          choices, picker, page: state.page, multiple: state.screen === 'cards' || state.screen === 'options', buttons,
        })
        const preview = state.screen === 'preview' ? state.preview : undefined
        const media = preview ? buildStudioDiscordMedia(preview.images) : undefined
        const replaceFiles = shownPreviewId !== preview?.previewId
        shownPreviewId = preview?.previewId
        if (preview) {
          const embed = media?.embeds[0] ?? new EmbedBuilder()
          embed.setColor(0x27c4db).setTitle(preview.snapshot.boards?.[0]?.name ?? 'Build collage')
            .setDescription('Code: ' + preview.code).setFooter({ text: 'Private preview • Share posts in this channel' })
          if (existingShare) embed.setURL(platform.buildStudioSharePageUrl(dependencies!.siteBaseUrl, preview.code))
          return { content: note ?? '', components: controls.rows, embeds: media?.embeds.length ? media.embeds : [embed], ...(replaceFiles ? { attachments: [], files: media?.files ?? [] } : {}), allowedMentions: { parse: [] } }
        }
        return { content: title + (note ? '\n' + note : ''), components: controls.rows, embeds: [], ...(replaceFiles ? { attachments: [], files: [] } : {}), allowedMentions: { parse: [] } }
      }

      async function preparePreview(withImages: boolean) {
        const snapshot = draft.snapshot(), title = draft.title()
        const fingerprint = JSON.stringify({ snapshot, title, withImages })
        if (state.preview && previewFingerprint === fingerprint && publication.phase === 'ready') {
          show('preview')
          return
        }
        if (state.preview) {
          await publication.edit(ownerId)
          state.preview = undefined
          previewFingerprint = undefined
        }
        includeImages = withImages
        const started = Date.now()
        const measured = await dependencies!.prepare(snapshot,artwork)
        const frozen = platform.freezeStudioDraftTitle(measured, title)
        state.preview = await publication.preview(ownerId, frozen)
        previewFingerprint = fingerprint
        show('preview')
        logger.info('Build Studio preview prepared in ' + (Date.now() - started) + 'ms.')
      }
      if (operation === 'share') {
        try { await loadExisting(); if (!state.choices.length) initialNote = 'No active published builds.' }
        catch { initialNote = 'Could not open your published builds. Try again.' }
      } else if (autoPreview && draft.cards().some(card => card.selected)) {
        try { await preparePreview(true) } catch { logger.warn('Build Studio preview unavailable.'); initialNote = 'Could not prepare the preview. Try a smaller collage or preview the link only.' }
      }
      await interaction.editReply(view(initialNote))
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
        canChooseAnother = state.choices.length > 1 || Boolean(nextExistingCursor) || previousExistingCursors.length > 0
        // If there is exactly one saved build, skip an unnecessary select.
        if (state.choices.length === 1 && !canChooseAnother) await openExisting(state.choices[0]!.id)
      }
      async function openExisting(code: string) {
        const share = await dependencies!.readPublished!(ownerId, code)
        if (share.code !== code || Date.parse(share.expiresAt) <= Date.now()) throw new Error('Build unavailable.')
        const image = share.pngAvailable && dependencies!.publishedCover ? await dependencies!.publishedCover(share.code, ownerId) : undefined
        existingShare = share
        state.preview = { code: share.code, snapshot: share.snapshot, images: image ? [{ boardId: 'cover', png: image }] : [], previewId: 'existing:' + share.code, revision: 0 }
        show('preview')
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
          await openExisting(choice.id)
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
          if (action === 'rename' && component.isButton()) {
            const modalId = 'build:' + sessionId + ':modal:' + revision
            register(modalId)
            const modal = new ModalBuilder().setCustomId(modalId).setTitle('Build name')
            modal.addLabelComponents(new LabelBuilder().setLabel('Build name').setTextInputComponent(new TextInputBuilder().setCustomId('name').setStyle(TextInputStyle.Short).setRequired(true).setMinLength(1).setMaxLength(48).setValue(draft.title())))
            await component.showModal(modal)
            const submitted = await component.awaitModalSubmit({ time: 120_000, filter: item => item.customId === modalId && item.user.id === ownerId && item.guildId === interaction.guildId && item.channelId === interaction.channelId && registry.owns(item) }).catch(() => undefined)
            if (!submitted || !submitted.isFromMessage() || closed) return
            await submitted.deferUpdate()
            draft.setTitle(submitted.fields.getTextInputValue('name'))
            return
          }
          await component.deferUpdate()
          const loading = action === 'share' ? 'Sharing in this channel…'
            : action === 'preview' || action === 'link' ? 'Preparing your preview…'
            : action === 'existing' || action === 'existing-next' || action === 'existing-prev' ? 'Loading your saved builds…'
            : action === 'pick' && state.screen === 'existing' ? 'Loading build preview…'
            : action === 'pick' && state.screen === 'background' ? 'Loading background…'
            : 'Updating…'
          await interaction.editReply({ content: loading, components: [] })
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
          if (action === 'pick' && component.isStringSelectMenu()) {
            await pick(component.values)
          }
          if (action === 'edit') show('cards')
          if (action === 'preview' || action === 'link') {
            if (!draft.cards().some(card => card.selected)) note = 'Choose at least one card.'
            else {
              await preparePreview(action === 'preview')
            }
          }
          if (action === 'share' && state.screen === 'preview' && state.preview) {
            shareStage = 'idle'
            let outcome: 'sent' | 'duplicate'
            if (existingShare) {
              const frozen = await dependencies!.readPublished!(ownerId, existingShare.code)
              if (frozen.code !== existingShare.code || frozen.publishedAt !== existingShare.publishedAt || frozen.pngAvailable !== existingShare.pngAvailable || Date.parse(frozen.expiresAt) <= Date.now()) throw new Error('Published build changed.')
              if (!await delivery.authorize(ownerId, destination)) throw new Error('Destination unavailable.')
              const key = 'build:' + frozen.code + ':' + destination
              if (!await delivery.reserve(key, destination)) outcome = 'duplicate'
              else {
                if (!await delivery.authorize(ownerId, destination)) throw new Error('Destination unavailable.')
                try { await delivery.send({ key, destination: destination, share: frozen, images: state.preview.images }) }
                catch { logger.warn('Build Studio share failed at discord-send.'); collector.stop('uncertain'); await interaction.editReply({ content: 'Could not confirm the channel post. Check this channel before trying again.', components: [] }).catch(() => {}); return }
                outcome = 'sent'
              }
            } else outcome = await publication.confirm(ownerId, state.preview.previewId, destination, delivery)
            collector.stop(outcome)
            const url = dependencies.functionPreviewUrl ? platform.buildStudioSharePreviewUrl(dependencies.functionPreviewUrl, state.preview.code) : platform.buildStudioSharePageUrl(dependencies.siteBaseUrl, state.preview.code)
            await interaction.editReply({
              content: outcome === 'sent' ? 'Shared in this channel.\n' + url : 'This share was already attempted.',
              components: [],
            })
          }
        } catch {
          if (publication.phase === 'failed' || (existingShare && shareStage === 'discord-send')) {
            logger.warn('Build Studio share failed at ' + shareStage + '.')
            const wasBeforeDiscord = shareStage !== 'discord-send'
            // Discard only this newly reserved private draft; never discard existing published builds, or when Discord send may have happened.
            if (wasBeforeDiscord && !existingShare && state.preview) await rawBackend.discard(state.preview.code).catch(() => {})
            collector.stop('uncertain')
            const explanation = wasBeforeDiscord ? 'Build could not be published. Nothing was posted.' : 'Could not confirm the channel post. Check this channel before trying again.'
            await interaction.editReply({ content: explanation, components: [] }).catch(() => {})
          } else if (state.screen === 'existing') note = 'Could not open your published builds. Try again.'
          else if (existingShare || publication.phase === 'ready') { logger.warn('Build Studio share unavailable at ' + shareStage + '.'); note = 'Could not share in this channel. Check permissions.' }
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
