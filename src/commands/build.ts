import { buildStudioCodesEqual, BUILD_STUDIO_DEFAULT_GLASS_OPACITY, studioDefaultPosterWidth, STUDIO_POSTER_WIDTH_CHOICES } from '@tmrxjd/platform/tools/build-studio'
import { randomUUID } from 'node:crypto'
import { EmbedBuilder, LabelBuilder, MessageFlags, ModalBuilder, SlashCommandBuilder, StringSelectMenuBuilder, TextInputBuilder, TextInputStyle, type Attachment, type ChatInputCommandInteraction, type ModalSubmitInteraction, type ButtonInteraction } from 'discord.js'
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

const surfaces = BUILD_STUDIO_BOARD_SURFACES.filter(item => item.value !== 'nebula-glass')
const shapes = [{value:'landscape',label:'Landscape',ratio:1.52},{value:'square',label:'Square',ratio:1},{value:'portrait',label:'Portrait',ratio:2/3}] as const
// The width hint comes from canonical measured pins, not an alternate packer.
const naturalHeight = (layout:BuildStudioSnapshot['layout']) => Math.max(320,...layout.pins.map(pin=>Math.ceil(pin.y+pin.height+64)))
const shapeWidth = (layout:BuildStudioSnapshot['layout'],ratio:number) => {
  const width=Math.max(720,Math.min(3200,Math.round(Math.sqrt((layout.canvasWidth??1360)*naturalHeight(layout)*ratio)/16)*16))
  // Wide landscape widths use the shared poster choices to avoid narrow tracks.
  return ratio>1.4&&width>1920 ? STUDIO_POSTER_WIDTH_CHOICES.reduce((best,item)=>Math.abs(item.value-width)<Math.abs(best-width)?item.value:best,3200) : width
}
const occupancy=(layout:BuildStudioSnapshot['layout'])=>{
  const extent=Math.max(1,...layout.pins.map(pin=>pin.y+pin.height))
  return layout.pins.reduce((n,pin)=>n+pin.width*pin.height,0)/((layout.canvasWidth??1360)*extent)
}
const shapeError = (layout:BuildStudioSnapshot['layout'], ratio:number) =>
  Math.abs(Math.log((layout.canvasWidth??1360)/naturalHeight(layout)/ratio))
const factCount = (snapshot:BuildStudioSnapshot) =>
  Object.values(snapshot.profile).reduce((n,domain)=>n+(domain?.facts??[]).reduce((m,group)=>m+group.rows.length,0),0)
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
      let shapeExplicit=false
      let lastSettingsContent:string|undefined
      let selectedPreset = 'current'
      let presetChoices: {title:string;values:Partial<Record<BuildStudioImportPresetDomain,string>>}[] = []

      if (operation === 'create') {
        const attachment = command.options.getAttachment('export')
        const scan = (async (): Promise<{ draft: Draft; available: ReturnType<Draft['cards']>; presets: ReturnType<Draft['presetChoices']>; catalog: ReturnType<Awaited<typeof platformPromise>['previewBuildStudioToolExport']>['presets'] } | { error: string }> => {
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
            return { draft, available, presets: draft.presetChoices(), catalog: imported.presets }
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
        presetChoices = [...presetsByName.values()].slice(0, 24)
        const modal = settingsModal(modalId)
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
          applySettings(submit)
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

      type Screen = 'existing' | 'preview' | 'retry'
      const state: { screen: Screen; page: number; choices: BuildChoice[]; preview?: StudioPreview } =
        { screen: operation === 'share' ? 'existing' : 'retry', page: 0, choices: [] }
      let backgroundPage=0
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

      function settingsModal(modalId:string) {
        const modal = new ModalBuilder().setCustomId(modalId).setTitle('Build settings')
        if (presetChoices.length) modal.addLabelComponents(new LabelBuilder().setLabel('Preset').setStringSelectMenuComponent(
          new StringSelectMenuBuilder().setCustomId('preset').setMinValues(1).setMaxValues(1)
            .addOptions({label:'Current loadout',value:'current',default:selectedPreset==='current'}, ...presetChoices.map((item,index)=>({label:item.title.slice(0,100),value:String(index),default:selectedPreset===String(index)})))))
        const cards=draft.cards()
        if(cards.length>1) modal.addLabelComponents(new LabelBuilder().setLabel('Sections').setStringSelectMenuComponent(
          new StringSelectMenuBuilder().setCustomId('sections').setMinValues(1).setMaxValues(cards.length)
            .setOptions(cards.map(card=>({label:card.title.slice(0,100),value:card.id,default:card.selected})))))
        modal.addLabelComponents(new LabelBuilder().setLabel('Build name').setTextInputComponent(
          new TextInputBuilder().setCustomId('name').setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(48).setValue(draft.title())))
        return modal
      }
      function applySettings(submit:ModalSubmitInteraction) {
        initialNote=undefined
        const available=draft.cards(),initialName=draft.title()
        if(presetChoices.length){
          const value=submit.fields.getStringSelectValues('preset')[0]
          if(value!==selectedPreset){
            const chosen=value==='current'?undefined:/^\d{1,2}$/.test(value??'')?presetChoices[Number(value)]:undefined
            if(value!=='current'&&!chosen)throw new Error('Invalid preset.')
            const next=Object.fromEntries((Object.keys(domains) as BuildStudioImportPresetDomain[]).filter(domain=>draft.presetChoices()[domain]?.length).map(domain=>[domain,chosen?.values[domain]??'current']))
            draft.setPresets(next)
            selectedPreset=value!
          }
        }
        const selected=available.length===1?[available[0]!.id]:submit.fields.getStringSelectValues('sections')
        const allowed=new Set(draft.cards().map(card=>card.id)),chosen=selected.filter(id=>allowed.has(id))
        if(chosen.length!==selected.length)initialNote='Some selected sections are not available for this preset.'
        if(!chosen.length)throw new Error('Choose at least one available section.')
        draft.setCards(chosen)
        const name=submit.fields.getTextInputValue('name').trim()
        if(name&&name!==initialName)draft.setTitle(name)
        const snapshot=draft.snapshot()
        const content=JSON.stringify(snapshot.profile)
        if(!shapeExplicit&&content!==lastSettingsContent)draft.setLayout({...snapshot.layout,canvasWidth:studioDefaultPosterWidth(factCount(snapshot))})
        lastSettingsContent=content
      }
      function view(note?: string) {
        const buttons: Parameters<typeof buildControls>[1]['buttons'] = []
        const menus:NonNullable<Parameters<typeof buildControls>[1]['menus']>=[]
        let title: string
        let picker: string | undefined
        let choices: BuildChoice[] = []
        if(state.screen==='existing'){
          title='Your published builds';choices=state.choices;picker='Choose a build'
          if(previousExistingCursors.length)buttons.push({id:'existing-prev',title:'Previous'})
          if(nextExistingCursor)buttons.push({id:'existing-next',title:'Next'})
        }else if(state.screen==='preview'){
          title=state.preview?.images.length?'Build preview':'Link preview'
          if(existingShare&&canChooseAnother)buttons.push({id:'existing',title:'Choose another'})
          if(!existingShare){
            const layout=draft.snapshot().layout
            menus.push({id:'shape',title:'Board shape',choices:shapes.map(item=>({id:item.value,title:item.label,selected:layout.orientation===item.value}))})
            menus.push({id:'style',title:'Card style',choices:surfaces.map(item=>({id:item.value,title:item.name,selected:(layout.surface??'solid')===item.value}))})
            if(dependencies!.gameBackground){
              const image=layout.background?.image,selectedId=image&&'assetId'in image?image.assetId:undefined
              const backgrounds=STUDIO_GAME_BACKGROUNDS.slice(backgroundPage*24,(backgroundPage+1)*24)
              menus.push({id:'background',title:'Background',choices:[{id:'none',title:'No background',selected:!image},...backgrounds.map(item=>({id:item.id,title:item.label,selected:item.id===selectedId}))]})
              if(backgroundPage>0)buttons.push({id:'background-prev',title:'Previous backgrounds'})
              if((backgroundPage+1)*24<STUDIO_GAME_BACKGROUNDS.length)buttons.push({id:'background-next',title:'More backgrounds'})
            }
            buttons.push({id:'edit',title:'Back to Edit'})
          }
          buttons.push({id:'share',title:'Share',success:true})
        }else{
          title='Build preview'
          buttons.push({id:'edit',title:'Back to Edit'},{id:'preview',title:'Retry preview',primary:true},{id:'link',title:'Preview link only'})
        }
        controls=buildControls('build:'+sessionId+':'+ ++revision,{choices,picker,page:state.page,buttons,menus})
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

      async function preparePreview(withImages: boolean, fitShape=false) {
        let snapshot = draft.snapshot(); const title = draft.title()
        let fingerprint = JSON.stringify({ snapshot, title, withImages })
        if (state.preview && previewFingerprint === fingerprint && publication.phase === 'ready') {
          show('preview')
          return
        }
        if (state.preview) {
          await publication.edit(ownerId)
          state.preview = undefined
          previewFingerprint = undefined
          show('retry')
        }
        includeImages = withImages
        const started = Date.now()
        let measured = await dependencies!.prepare(snapshot,artwork)
        // Dense defaults and explicit shape changes get at most one additional
        // canonical pack. Choose the closer natural frame, never pad a giant band.
        if(fitShape&&(shapeExplicit||factCount(snapshot)>500)){
          const ratio=shapes.find(shape=>shape.value===snapshot.layout.orientation)!.ratio
          const density=occupancy(measured.layout),previousWidth=snapshot.layout.canvasWidth??1360
          const width=density<.94?studioDefaultPosterWidth(factCount(snapshot)):shapeWidth(measured.layout,ratio)
          if((density<.94||shapeError(measured.layout,ratio)>.12)&&Math.abs(width-previousWidth)/previousWidth>.08){
            const {canvasHeight:_height,...layout}=snapshot.layout
            const alternative=await dependencies!.prepare({...snapshot,layout:{...layout,canvasWidth:width,pins:[]}},artwork).catch(()=>undefined)
            if(alternative&&((occupancy(alternative.layout)>density+.05&&density<.94)
              ||(occupancy(alternative.layout)>=density-.05&&shapeError(alternative.layout,ratio)<shapeError(measured.layout,ratio)))){
              measured=alternative
              draft.setLayout({...layout,canvasWidth:width,pins:[]})
              snapshot=draft.snapshot()
              fingerprint=JSON.stringify({snapshot,title,withImages})
            }
          }
        }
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
        try { await preparePreview(true,true) } catch { logger.warn('Build Studio preview unavailable.'); initialNote = 'Could not prepare the preview. Try a smaller collage or preview the link only.' }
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
        if (!buildStudioCodesEqual(share.code,code) || Date.parse(share.expiresAt) <= Date.now()) throw new Error('Build unavailable.')
        const image = share.pngAvailable && dependencies!.publishedCover ? await dependencies!.publishedCover(share.code, ownerId) : undefined
        existingShare = share
        state.preview = { code: share.code, snapshot: share.snapshot, images: image ? [{ boardId: 'cover', png: image }] : [], previewId: 'existing:' + share.code, revision: 0 }
        show('preview')
      }

      async function pick(values:string[]){
        const item=values.length===1&&/^(?:0|[1-9]\d?)$/.test(values[0]??'')?controls.pageChoices[Number(values[0])]:undefined
        if(item&&state.screen==='existing')await openExisting(item.id)
      }
      async function changeAppearance(action:string,value:string){
        const snapshot=draft.snapshot(),layout=snapshot.layout
        if(action==='shape'){
          const shape=shapes.find(item=>item.value===value)
          if(!shape)throw new Error('Invalid shape.')
          shapeExplicit=true
          if(layout.orientation===shape.value)return
          const {canvasHeight:_height,...rest}=layout
          const width=state.preview?shapeWidth(state.preview.snapshot.layout,shape.ratio):layout.canvasWidth??1360
          draft.setLayout({...rest,orientation:shape.value,canvasWidth:width,pins:[]})
        }else if(action==='style'){
          const surface=surfaces.find(item=>item.value===value)?.value
          if(!surface)throw new Error('Invalid style.')
          if((layout.surface??'solid')===surface)return
          const {glassOpacity:_opacity,...rest}=layout
          draft.setLayout({...rest,surface,...(surface==='glass'?{glassOpacity:BUILD_STUDIO_DEFAULT_GLASS_OPACITY}:{})})
        }else if(action==='background'){
          const {background:_previous,...rest}=layout
          if(value==='none'&&!layout.background)return
          if(value==='none')draft.setLayout(rest)
          else{
            if(!dependencies!.gameBackground||!STUDIO_GAME_BACKGROUNDS.slice(backgroundPage*24,(backgroundPage+1)*24).some(item=>item.id===value))throw new Error('Invalid background.')
            const previous=layout.background?.image
            if(previous&&'assetId'in previous&&previous.assetId===value)return
            const image=await dependencies!.gameBackground(value)
            draft.setLayout({...rest,background:{image,fit:'cover',dim:0.6,x:0.5,y:0.5}})
          }
        }
        await preparePreview(true,action==='shape')
      }
      collector.on('collect', async component => {
        if (closed || !controls.ids.includes(component.customId) || !registry.owns(component)) return
        if (active) {
          await component.deferUpdate().catch(() => {})
          return
        }
        active = true
        let note: string | undefined
        const action = component.customId.split(':').pop()
        try {
          if(action==='edit'&&component.isButton()&&!existingShare){
            const modalId='build:'+sessionId+':modal:'+revision
            register(modalId)
            await component.showModal(settingsModal(modalId))
            const submitted=await component.awaitModalSubmit({time:120_000,filter:item=>item.customId===modalId&&item.user.id===ownerId&&item.guildId===interaction.guildId&&item.channelId===interaction.channelId&&registry.owns(item)}).catch(()=>undefined)
            if(!submitted||!submitted.isFromMessage()||closed)return
            await submitted.deferUpdate()
            await interaction.editReply({content:'Updating preview.',components:[]})
            applySettings(submitted)
            await preparePreview(true,true)
            note=initialNote
            return
          }
          await component.deferUpdate()
          const loading = action === 'share' ? 'Sharing in this channel…'
            : action === 'preview' || action === 'link' ? 'Preparing your preview…'
            : action === 'existing' || action === 'existing-next' || action === 'existing-prev' ? 'Loading your saved builds…'
            : action === 'pick' && state.screen === 'existing' ? 'Loading build preview…'
            : action === 'background' ? 'Loading background…'
            : 'Updating…'
          await interaction.editReply({ content: loading, components: [] })
          if (action === 'existing') { previousExistingCursors.length = 0; await loadExisting(); if (!state.choices.length) note = 'No active published builds.' }
          if (action === 'existing-next' && nextExistingCursor) { previousExistingCursors.push(existingCursor); await loadExisting(nextExistingCursor) }
          if (action === 'existing-prev' && previousExistingCursors.length) await loadExisting(previousExistingCursors.pop())
          if(action==='background-prev'&&backgroundPage>0)backgroundPage--
          if(action==='background-next'&&(backgroundPage+1)*24<STUDIO_GAME_BACKGROUNDS.length)backgroundPage++
          if(action==='pick'&&component.isStringSelectMenu())await pick(component.values)
          if(!existingShare&&component.isStringSelectMenu()&&action&&['shape','style','background'].includes(action)&&component.values.length===1)await changeAppearance(action,component.values[0]!)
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
          if (action==='share'&&(publication.phase === 'failed' || (existingShare && shareStage === 'discord-send'))) {
            logger.warn('Build Studio share failed at ' + shareStage + '.')
            const wasBeforeDiscord = shareStage !== 'discord-send'
            // Discard only this newly reserved private draft; never discard existing published builds, or when Discord send may have happened.
            if (wasBeforeDiscord && !existingShare && state.preview) await rawBackend.discard(state.preview.code).catch(() => {})
            collector.stop('uncertain')
            const explanation = wasBeforeDiscord ? 'Build could not be published. Nothing was posted.' : 'Could not confirm the channel post. Check this channel before trying again.'
            await interaction.editReply({ content: explanation, components: [] }).catch(() => {})
          } else if (state.screen === 'existing') note = 'Could not open your published builds. Try again.'
          else if (action==='share' && (existingShare || publication.phase === 'ready')) { logger.warn('Build Studio share unavailable at ' + shareStage + '.'); note = 'Could not share in this channel. Check permissions.' }
          else if (shareStage==='idle') note = 'Could not update the preview. Try again.'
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
