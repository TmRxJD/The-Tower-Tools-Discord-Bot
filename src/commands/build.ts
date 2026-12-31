import { buildStudioCodesEqual, BUILD_STUDIO_DEFAULT_GLASS_OPACITY, studioDefaultPosterWidth, STUDIO_POSTER_WIDTH_CHOICES, BUILD_STUDIO_APPEARANCE_PALETTE, studioSetAppearance } from '@tmrxjd/platform/tools/build-studio'
import { randomUUID } from 'node:crypto'
import { EmbedBuilder, FileUploadBuilder, LabelBuilder, MessageFlags, ModalBuilder, SlashCommandBuilder, StringSelectMenuBuilder, TextInputBuilder, TextInputStyle, type Attachment, type ButtonInteraction, type ChatInputCommandInteraction, type ModalSubmitInteraction } from 'discord.js'
import type { BuildStudioImportPresetDomain, BuildStudioSnapshot, StudioCanonicalRender, StudioDelivery, StudioPreview, StudioPublicationBackend, BuildStudioShare, BuildStudioShareSummary } from '@tmrxjd/platform/tools/build-studio'
import type { CommandModule } from '../core/command-types'
import type { ToolsBotClient } from '../core/tools-bot-client'
import { buildStudioDiscordMedia, createBuildDiscordDelivery, isBuildGuildAllowed, parseBuildPublicAction } from '../services/build-studio-adapter'
import { BuildExportAttachmentError, readBuildExportAttachment } from '../services/build-studio-adapter-source'
import { logger } from '../core/logger'
import { buildControls, type BuildChoice } from './build-controls'
import { STUDIO_GAME_BACKGROUNDS } from '@tmrxjd/platform/tools/build-studio/build-studio-background-catalog'
import type { StudioArtworkBytes,StudioGameArtwork } from '@tmrxjd/platform/tools/build-studio/build-studio-artwork'

const shapes = [{value:'landscape',label:'Landscape',ratio:1.52},{value:'square',label:'Square',ratio:1},{value:'portrait',label:'Portrait',ratio:2/3}] as const
// The width hint comes from canonical measured pins, not an alternate packer.
const naturalHeight = (layout:BuildStudioSnapshot['layout']) => Math.max(320,...layout.pins.map(pin=>Math.ceil(pin.y+pin.height+64)))
const shapeWidth = (layout:BuildStudioSnapshot['layout'],ratio:number,density=1) => {
  const previous=layout.canvasWidth??1360
  const ideal=Math.sqrt(previous*naturalHeight(layout)*density*ratio)
  // Empty poster area is not content. Bias a sparse layout toward a narrower
  // natural pack, rather than enlarging its gaps to hit the requested aspect.
  const target=density<.94?Math.min(ideal,previous*.75):ideal
  const width=Math.max(720,Math.min(3200,Math.round(target/16)*16))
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

export interface BuildRenderSession {
  prepare(snapshot:BuildStudioSnapshot,artwork?:StudioArtworkBytes[],options?:{targetSchemaVersion?:4}):Promise<BuildStudioSnapshot>
  render(snapshot:BuildStudioSnapshot,code?:string,artwork?:StudioArtworkBytes[]):ReturnType<StudioCanonicalRender>
  preview(snapshot:BuildStudioSnapshot,artwork?:StudioArtworkBytes[]):ReturnType<StudioCanonicalRender>
  gameBackground?(id:string):Promise<StudioGameArtwork>
  warmup():Promise<StudioGameArtwork[]>
  close():Promise<void>
}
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
  readPublishedWithCover?(ownerId:string,code:string):Promise<{share:BuildStudioShare;png?:Uint8Array}>
  readPublicWithCover?(code:string):Promise<{share:BuildStudioShare;png?:Uint8Array}>
  backendForOwner(ownerId: string, artwork?: StudioArtworkBytes[]): StudioPublicationBackend
  prepare(snapshot: BuildStudioSnapshot, artwork?: StudioArtworkBytes[], options?:{targetSchemaVersion?:4}): Promise<BuildStudioSnapshot>
  createRenderSession?():BuildRenderSession
  render(snapshot: BuildStudioSnapshot, code?: string, artwork?: StudioArtworkBytes[]): ReturnType<StudioCanonicalRender>
  gameBackground?(id: string): Promise<StudioGameArtwork>
  reserveDelivery: StudioDelivery['reserve']
  allowDeliveryDestination?: (destination: string) => boolean
}

let runtime: BuildCommandRuntime | undefined
export function configureBuildCommand(next: BuildCommandRuntime) { runtime = next }

type BuildEntryInteraction=ChatInputCommandInteraction|ButtonInteraction|ModalSubmitInteraction
type ComparisonSource={share:BuildStudioShare;png?:Uint8Array}
type BuildEntry={operation:'create'|'share'|'compare';attachment?:Attachment;allowUpload?:boolean;acknowledged?:boolean;comparisonCode?:string;comparisonSource?:ComparisonSource}

export function createBuildCommand(getRuntime: () => BuildCommandRuntime | undefined): CommandModule<ChatInputCommandInteraction> {
  return {data:data.toJSON(),skipAppwriteIdentityResolution:true,execute:command=>executeBuildEntry(command,getRuntime(),{operation:command.options.getSubcommand()==='share'?'share':'create',attachment:command.options.getAttachment('export')??undefined})}
}

export async function handleBuildPublicButton(interaction:ButtonInteraction,getRuntime:()=>BuildCommandRuntime|undefined=()=>runtime){
  const action=parseBuildPublicAction(interaction.customId),dependencies=getRuntime()
  if(!action||!dependencies||!interaction.client.user||interaction.message.author.id!==interaction.client.user.id||!isBuildGuildAllowed(interaction.guildId,dependencies.allowedGuildId,dependencies.allowedGuildIds)||!interaction.guildId||!interaction.channelId){
    await interaction.reply({content:'Build collages are unavailable here.',flags:MessageFlags.Ephemeral});return
  }
  return executeBuildEntry(interaction,dependencies,action.action==='compare'?{operation:'compare',comparisonCode:action.code}:{operation:'create',allowUpload:true})
}

async function executeBuildEntry(command:BuildEntryInteraction,dependencies:BuildCommandRuntime|undefined,entry:BuildEntry){
      if (!dependencies || !isBuildGuildAllowed(command.guildId, dependencies.allowedGuildId, dependencies.allowedGuildIds) || !command.guildId || !command.channelId) {
        await command.reply({ content: 'Build collages are unavailable here.', flags: MessageFlags.Ephemeral })
        return
      }
      const ownerId = command.user.id
      const client = command.client as ToolsBotClient
      const registry = client.scopedInteractionSessions
      const sessionId = randomUUID()
      const operation=entry.operation
      let comparisonSource=entry.comparisonSource
      let initialComparisonList:Promise<Awaited<ReturnType<NonNullable<BuildCommandRuntime['listPublished']>>>|undefined>|undefined
      let editing=operation==='create'
      let needsReplacement=false
      const platformPromise = import('@tmrxjd/platform/tools/build-studio')
      type Draft = ReturnType<Awaited<typeof platformPromise>['createStudioDraft']>
      let draft!: Draft
      let interaction:BuildEntryInteraction=command
      let existingShare: BuildStudioShare | undefined
      const artwork: StudioArtworkBytes[] = []
      let renderer:Pick<BuildCommandRuntime,'prepare'|'render'|'gameBackground'>&{preview?:BuildRenderSession['preview']}=dependencies
      let renderSession:BuildRenderSession|undefined
      function beginRenderer(){
        if(!renderSession&&dependencies!.createRenderSession){
          renderSession=dependencies!.createRenderSession()
          renderer=renderSession
          // Startup validates public assets once; private sessions load only their selected art.
        }
      }
      function closeRenderer(){
        const session=renderSession;renderSession=undefined
        if(session)void session.close().catch(()=>logger.warn('Build Studio renderer close unavailable.'))
      }
      let initialNote: string | undefined
      let shapeExplicit=false
      let lastSettingsContent:string|undefined
      let selectedPreset = 'current'
      let rememberedSolidColor:string|undefined
      let rememberedGlass:Pick<BuildStudioSnapshot['layout'],'background'|'backgroundColor'|'cardColor'|'glassOpacity'>={}
      let rememberedGlassPage=0
      let presetChoices: {title:string;values:Partial<Record<BuildStudioImportPresetDomain,string>>}[] = []

      if (operation === 'create') {
        const attachment=entry.attachment
        const scan=(async()=>{
          let bytes:Uint8Array|undefined
          try{bytes=attachment?await(dependencies.readUpload??readBuildExportAttachment)(attachment):await dependencies.latest?.(ownerId)}
          catch(error){
            const category=error instanceof BuildExportAttachmentError?error.category:'source-unavailable'
            logger.warn('Build Studio source unavailable: '+category)
            return {error:category==='attachment-size'?'Choose a tool_export.json of 10 MiB or less.':'Could not download the export. Choose the file again.',missing:!attachment}
          }
          if(!bytes)return {error:'No saved export found. Attach your tool_export.json to /build create.',missing:true}
          try{
            const platform=await platformPromise,imported=platform.previewBuildStudioToolExport(bytes)
            const model=platform.createStudioDraft({...imported,sdkVersion:dependencies.sdkVersion})
            return {draft:model,presets:model.presetChoices(),catalog:imported.presets}
          }catch{logger.warn('Build Studio source unavailable: export-parse');return {error:'Choose a valid official tool_export.json.'}}
        })()
        let timer:ReturnType<typeof setTimeout>|undefined
        const fast=entry.acknowledged||attachment&&attachment.size>1024*1024?undefined:await Promise.race([scan,new Promise<undefined>(resolve=>{timer=setTimeout(()=>resolve(undefined),1250)})]).finally(()=>{if(timer)clearTimeout(timer)})
        if(!fast&&!entry.acknowledged)await command.reply({content:'Reading your export.',flags:MessageFlags.Ephemeral})
        const result=fast??await scan
        async function fail(text:string){if(fast)await command.reply({content:text,flags:MessageFlags.Ephemeral});else await command.editReply({content:text,components:[]})}
        if('error'in result){
          if(result.missing&&entry.allowUpload&&!entry.attachment){
            const upload=await uploadExport(command,sessionId,registry,ownerId,!fast)
            if(upload)await executeBuildEntry(upload.interaction,dependencies,{operation:'create',attachment:upload.file,acknowledged:true,comparisonSource})
            return
          }
          await fail(result.error!);return
        }
        draft=result.draft!
        const available=draft.cards()
        if(!available.length){await fail('No shareable sections found in that export.');return}
        if(!available.some(card=>card.selected))draft.setCards([available[0]!.id])
        const member=command.member
        const nickname=member&&('nickname'in member?member.nickname:'nick'in member?member.nick:undefined)
        const name=nickname||command.user.globalName||command.user.username||'Player'
        draft.setTitle(('My Build - '+name).slice(0,48))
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
        draft.setLayout(studioSetAppearance(draft.snapshot().layout,{surface:'solid'}))
        rememberedSolidColor=draft.snapshot().layout.cardColor
        adjustWidth()
        let trigger:ChatInputCommandInteraction|ButtonInteraction=command as ChatInputCommandInteraction|ButtonInteraction
        if(!fast){
          const configure=buildControls('build:'+sessionId+':scan',{buttons:[{id:'customize',title:'Configure',primary:true}]})
          await command.editReply({content:'Export ready.',components:configure.rows})
          const sourceMessage=await command.fetchReply()
          registry.register({sessionId,ownerUserId:ownerId,messageId:sourceMessage.id,componentCustomIds:configure.ids,ttlMs:TTL})
          const clicked=await sourceMessage.awaitMessageComponent({time:120_000,filter:item=>item.isButton()&&configure.ids.includes(item.customId)&&registry.owns(item)}).catch(()=>undefined)
          if(!clicked?.isButton()){registry.unregister(sessionId);await command.editReply({content:'Build setup closed.',components:[]}).catch(()=>{});return}
          trigger=clicked
        }
        const modalId='build:'+sessionId+':initial'
        registry.register({sessionId,ownerUserId:ownerId,modalCustomIds:[modalId],ttlMs:TTL})
        try{
          await trigger.showModal(settingsModal(modalId))
          const submitted=await trigger.awaitModalSubmit({time:120_000,filter:item=>item.customId===modalId&&item.user.id===ownerId&&item.guildId===command.guildId&&item.channelId===command.channelId&&registry.owns(item)}).catch(()=>undefined)
          if(!submitted){if(!fast)await command.editReply({content:'Build setup closed.',components:[]}).catch(()=>{});return}
          if(fast){
            await submitted.reply({content:'Preparing your preview.',flags:MessageFlags.Ephemeral})
            interaction=submitted
          }else{
            if(!submitted.isFromMessage())return
            await submitted.deferUpdate()
            await command.editReply({content:'Preparing your preview.',components:[]})
          }
          applySettings(submitted)
          beginRenderer()
        }catch{
          if(interaction===command&&fast){await command.reply({content:'Could not open build settings. Try /build create again.',flags:MessageFlags.Ephemeral}).catch(()=>{});return}
          await interaction.editReply('Could not prepare the build. Run /build create again.').catch(()=>{})
          closeRenderer();return
        }finally{registry.unregister(sessionId)}
      } else if (operation === 'share'||operation==='compare') {
        await command.reply({content:operation==='compare'?'Loading the selected build and your saved builds.':'Loading your saved builds.',flags:MessageFlags.Ephemeral})
        if(operation==='compare'){
          initialComparisonList=dependencies.listPublished?.(ownerId).catch(()=>undefined)
          try{
            if(!entry.comparisonCode||!dependencies.readPublicWithCover)throw Error('Unavailable')
            comparisonSource=await dependencies.readPublicWithCover(entry.comparisonCode)
            if(!buildStudioCodesEqual(comparisonSource.share.code,entry.comparisonCode)||Date.parse(comparisonSource.share.expiresAt)<=Date.now())throw Error('Unavailable')
          }catch{await command.editReply({content:'This shared build is unavailable.',components:[]});return}
        }
      } else return

      const platform = await platformPromise
      const savedFactory=(platform as unknown as {createStudioDraftFromSnapshot?:(snapshot:BuildStudioSnapshot)=>Draft}).createStudioDraftFromSnapshot
      let includeImages = true
      let shareStage: 'idle' | 'authorize' | 'reserve' | 'finalize' | 'discord-send' = 'idle'
      const rawBackend = dependencies.backendForOwner(ownerId,artwork)
      const backend: StudioPublicationBackend = { ...rawBackend, async finalize(code, png) { shareStage = 'finalize'; return rawBackend.finalize(code,png) } }
      const publication = platform.createStudioPublicationSession({
        sessionId, ownerId, expiresAt: Date.now() + TTL, now: Date.now, backend, render: (snapshot, code) => includeImages ? renderer.render(snapshot, code,artwork) : Promise.resolve([]),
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

      type Screen = 'existing' | 'existing-loading' | 'preview' | 'retry'
      type VisiblePreview=Omit<StudioPreview,'code'>&{code?:string}
      const state: { screen: Screen; page: number; choices: BuildChoice[]; preview?: VisiblePreview } =
        { screen: operation !== 'create' ? 'existing' : 'retry', page: 0, choices: [] }
      let backgroundPage=0
      let existingCursor: string | undefined
      let nextExistingCursor: string | null = null
      let canChooseAnother = false
      let existingGeneration=0
      let pendingExisting:Promise<void>|undefined
      let pendingCode:string|undefined
      let pendingNote:string|undefined
      let hydrationEdit:Promise<unknown>|undefined
      const previousExistingCursors: (string | undefined)[] = []
      let revision = 0
      let controls: ReturnType<typeof buildControls>
      let shownPreviewId: string | undefined
      let previewFingerprint: string | undefined
      let localPreviewRevision=0
      let finalPrepared:StudioPreview|undefined
      const measuredGeometry=new Map<string,BuildStudioSnapshot['layout']>()
      let closed = false
      let active = false
      const show = (screen: Screen) => { state.screen = screen; state.page = 0 }

      function settingsModal(modalId:string){
        const modal=new ModalBuilder().setCustomId(modalId).setTitle('Build settings')
        if(presetChoices.length)modal.addLabelComponents(new LabelBuilder().setLabel('Preset').setStringSelectMenuComponent(new StringSelectMenuBuilder().setCustomId('preset').setMinValues(1).setMaxValues(1).setOptions([
          {value:'current',label:'Current loadout',default:selectedPreset==='current'},
          ...presetChoices.map((item,index)=>({value:String(index),label:item.title.slice(0,100),default:selectedPreset===String(index)}))
        ])))
        modal.addLabelComponents(new LabelBuilder().setLabel('Build name').setTextInputComponent(new TextInputBuilder().setCustomId('name').setStyle(TextInputStyle.Short).setRequired(true).setMinLength(1).setMaxLength(48).setValue(draft.title().slice(0,48))))
        return modal
      }
      function applySettings(submitted:ModalSubmitInteraction){
        const name=submitted.fields.getTextInputValue('name').trim()
        if(!name||name.length>48)throw Error('Invalid build name.')
        if(presetChoices.length){const values=submitted.fields.getStringSelectValues('preset');if(values.length!==1)throw Error('Invalid preset.');selectPreset(values[0]!)}
        draft.setTitle(name)
      }
      function adjustWidth(){
        const snapshot=draft.snapshot(),content=JSON.stringify(snapshot.profile)
        if(!shapeExplicit&&content!==lastSettingsContent)draft.setLayout({...snapshot.layout,canvasWidth:studioDefaultPosterWidth(factCount(snapshot))})
        lastSettingsContent=content
      }
      function selectPreset(value:string){
        if(value===selectedPreset)return
        const chosen=value==='current'?undefined:/^\d{1,2}$/.test(value)?presetChoices[Number(value)]:undefined
        if(value!=='current'&&!chosen)throw new Error('Invalid preset.')
        const before=new Set(draft.cards().filter(card=>card.selected).map(card=>card.id))
        const next=Object.fromEntries((Object.keys(domains) as BuildStudioImportPresetDomain[]).filter(domain=>draft.presetChoices()[domain]?.length).map(domain=>[domain,chosen?.values[domain]??'current']))
        draft.setPresets(next);selectedPreset=value
        const cards=draft.cards(),selected=cards.filter(card=>before.has(card.id))
        if(!selected.length&&cards.length)selected.push(cards[0]!)
        draft.setCards(selected.map(card=>card.id))
        adjustWidth()
      }
      function selectSections(values:string[]){
        const cards=draft.cards(),known=new Set(cards.map(card=>card.id))
        if(!values.length||new Set(values).size!==values.length||values.some(id=>!known.has(id)))throw new Error('Invalid sections.')
        draft.setCards(values);adjustWidth()
      }
      function glassChoices(layout:BuildStudioSnapshot['layout']):BuildChoice[]{
        const image=layout.background?.image,selectedId=image&&'assetId'in image?image.assetId:undefined
        return [
          ...(renderer.gameBackground?STUDIO_GAME_BACKGROUNDS.map(item=>({id:item.id,title:item.label,selected:item.id===selectedId})):[]),
          ...BUILD_STUDIO_APPEARANCE_PALETTE.map(item=>({id:'color:'+item.id,title:'Color: '+item.name,selected:!image&&layout.backgroundColor===item.value})),
        ]
      }
      function rememberAppearance(layout:BuildStudioSnapshot['layout']){
        if(layout.surface==='glass'){
          rememberedGlass={background:layout.background,backgroundColor:layout.backgroundColor,cardColor:layout.cardColor,glassOpacity:layout.glassOpacity}
          rememberedGlassPage=backgroundPage
        }else rememberedSolidColor=layout.cardColor
      }
      function view(note?: string,keepRevision=false) {
        const buttons: Parameters<typeof buildControls>[1]['buttons'] = []
        const menus:NonNullable<Parameters<typeof buildControls>[1]['menus']>=[]
        let title: string
        let picker: string | undefined
        let choices: BuildChoice[] = []
        if(state.screen==='existing'){
          title='Your published builds';choices=state.choices;picker='Choose a build'
          if(previousExistingCursors.length)buttons.push({id:'existing-prev',title:'Previous'})
          if(nextExistingCursor)buttons.push({id:'existing-next',title:'Next'})
          if(comparisonSource)buttons.push({id:'create-own',title:'Create Build',primary:true},{id:'upload-new',title:'Upload Export'})
        }else if(state.screen==='existing-loading'||existingShare){
          title=existingShare?'Build preview':'Loading build preview.'
          if(canChooseAnother){
            choices=state.choices.map(choice=>({...choice,selected:choice.id===pendingCode}))
            if(choices.length>1)picker='Switch build'
            if(previousExistingCursors.length)buttons.push({id:'existing-prev',title:'Previous builds'})
            if(nextExistingCursor)buttons.push({id:'existing-next',title:'More builds'})
          }
          if(comparisonSource)buttons.push({id:'create-own',title:'Create Build',primary:true},{id:'upload-new',title:'Upload Export'})
          else{
            if(existingShare&&savedFactory&&existingShare.snapshot.schemaVersion>=3)buttons.unshift({id:'edit-saved',title:(existingShare.snapshot.boards?.length??1)>1?'Edit as one board':'Edit'})
            buttons.push({id:'share',title:'Share',success:true})
          }
        }else{
          title='Build preview'
          const layout=draft.snapshot().layout,cards=draft.cards()
          if(cards.length>1)menus.push({id:'sections',title:'Sections',choices:cards,multiple:true})
          menus.push({id:'shape',title:'Board shape',choices:shapes.map(item=>({id:item.value,title:item.label,selected:layout.orientation===item.value}))})
          if(layout.surface==='glass'){
            const backgrounds=glassChoices(layout)
            menus.push({id:'background',title:'Background',choices:backgrounds.slice(backgroundPage*25,(backgroundPage+1)*25)})
            if(backgroundPage>0)buttons.push({id:'background-prev',title:'Previous backgrounds'})
            if((backgroundPage+1)*25<backgrounds.length)buttons.push({id:'background-next',title:'More backgrounds'})
          }else{
            menus.push({id:'card-color',title:'Card color',choices:BUILD_STUDIO_APPEARANCE_PALETTE.map(item=>({id:item.id,title:item.name,selected:layout.cardColor===item.value}))})
          }
          buttons.unshift({id:'edit',title:'Edit'},{id:'style-toggle',title:layout.surface==='glass'?'Style: Glass':'Style: Solid'})
          if(state.screen==='preview'&&entry.allowUpload&&!entry.attachment)buttons.push({id:'upload-new',title:'Upload Export'})
          if(state.screen==='preview'&&!needsReplacement)buttons.push({id:'share',title:comparisonSource?'Share Your Build':'Share',success:true})
          else if(state.screen!=='preview')buttons.push({id:'preview',title:'Retry preview',primary:true},{id:'link',title:'Preview link only'})
        }
        controls=buildControls('build:'+sessionId+':'+(keepRevision?revision:++revision),{choices,picker,page:state.page,buttons,menus})
        const preview = state.screen === 'preview' ? state.preview : undefined
        if(comparisonSource){
          const source=comparisonSource.share, own=preview?.snapshot
          const images=[...(comparisonSource.png?[{boardId:'reference',png:comparisonSource.png}]:[]),...(preview?.images.slice(0,1)??[])]
          const media=buildStudioDiscordMedia(images)
          const reference=(comparisonSource.png?media.embeds[0]:undefined)??new EmbedBuilder()
          reference.setColor(0x27c4db).setTitle('Shared build: '+(source.snapshot.boards?.[0]?.name??'Build collage')).setURL(platform.buildStudioSharePageUrl(dependencies!.siteBaseUrl,source.code)).setDescription('Code: '+source.code+(comparisonSource.png?'':'\nNo published image.'))
          const yourImage=preview?.images[0]
          const yours=(yourImage?media.embeds[comparisonSource.png?1:0]:undefined)??new EmbedBuilder()
          yours.setColor(0x27c4db).setTitle('Your build: '+(own?.boards?.[0]?.name??'Build collage'))
            .setDescription(preview?.code?'Code: '+preview.code:preview?'Private preview.':state.screen==='existing-loading'?'Loading your published collage.':'Choose a saved build or create one.')
          if(preview?.code)yours.setURL(platform.buildStudioSharePageUrl(dependencies!.siteBaseUrl,preview.code))
          const nextId='compare:'+source.code+':'+(preview?.previewId??state.screen+':'+(pendingCode??''))
          const replace=shownPreviewId!==nextId
          shownPreviewId=nextId
          return{content:note??'',components:controls.rows,embeds:[reference,yours],...(replace?{attachments:[],files:media.files}:{}),allowedMentions:{parse:[]}}
        }
        const media = preview ? buildStudioDiscordMedia(preview.images) : undefined
        const replaceFiles = shownPreviewId !== preview?.previewId
        shownPreviewId = preview?.previewId
        if (preview) {
          if(needsReplacement)note=note??'Choose a replacement background or solid card color. The original build is unchanged.'
          const embed = media?.embeds[0] ?? new EmbedBuilder()
          embed.setColor(0x27c4db).setTitle(preview.snapshot.boards?.[0]?.name ?? 'Build collage')
            .setDescription(preview.code?'Code: '+preview.code:'Preview only. Share creates the final collage and code.').setFooter({ text: 'Private preview • Share posts in this channel' })
          if (existingShare&&preview.code) embed.setURL(platform.buildStudioSharePageUrl(dependencies!.siteBaseUrl, preview.code))
          return { content: note ?? '', components: controls.rows, embeds: media?.embeds.length ? media.embeds : [embed], ...(replaceFiles ? { attachments: [], files: media?.files ?? [] } : {}), allowedMentions: { parse: [] } }
        }
        if(state.screen==='existing-loading'){
          const summary=state.choices.find(choice=>choice.id===pendingCode)
          const embed=new EmbedBuilder().setColor(0x27c4db).setTitle(summary?.title??'Saved build').setDescription('Loading your published collage.')
          return {content:note??'',components:controls.rows,embeds:[embed],attachments:[],files:[],allowedMentions:{parse:[]}}
        }
        return { content: title + (note ? '\n' + note : ''), components: controls.rows, embeds: [], ...(replaceFiles ? { attachments: [], files: [] } : {}), allowedMentions: { parse: [] } }
      }

      function geometryKey(snapshot:BuildStudioSnapshot,title:string){
        const {orientation,detail,labsPresentation,presentation,canvasHeight,cardFormats,graphicStyle,headerIcons,cardLayout,order,variants,surface,glassOpacity}=snapshot.layout
        return JSON.stringify({profile:snapshot.profile,title,orientation,detail,labsPresentation,presentation,canvasHeight,cardFormats,graphicStyle,headerIcons,cardLayout,order,variants,surface,glassOpacity})
      }
      async function preparePreview(withImages: boolean, fitShape=false) {
        let snapshot = draft.snapshot(); const title = draft.title()
        let fingerprint = JSON.stringify({ snapshot, title, withImages })
        if (state.preview && previewFingerprint === fingerprint && (renderer.preview||publication.phase === 'ready')) {
          show('preview')
          return
        }
        if (state.preview) {
          if(finalPrepared||!renderer.preview)await publication.edit(ownerId)
          finalPrepared=undefined
          state.preview = undefined
          previewFingerprint = undefined
          show('retry')
        }
        includeImages = withImages
        const started = Date.now()
        const geometry=geometryKey(snapshot,title),cached=measuredGeometry.get(geometry)
        let measured:BuildStudioSnapshot
        if(cached){
          const {pins,order,variants,canvasWidth,canvasHeight}=cached
          // Bot widths are automatic per shape. Recover the previous accepted
          // width for this identical title/profile/sections/shape rather than
          // deriving another width from the shape that was briefly displayed.
          if(snapshot.layout.canvasWidth!==canvasWidth){
            draft.setLayout({...snapshot.layout,canvasWidth,pins:[]})
            snapshot=draft.snapshot()
            fingerprint=JSON.stringify({snapshot,title,withImages})
          }
          measured={...snapshot,layout:{...snapshot.layout,pins,order,variants,canvasWidth,canvasHeight}}
        }else measured=await renderer.prepare(snapshot,artwork,{targetSchemaVersion:4})
        // All section combinations get one alternate canonical pack when warranted.
        // Only a still-sparse result earns one narrower fallback.
        if(!cached&&fitShape){
          const ratio=shapes.find(shape=>shape.value===snapshot.layout.orientation)!.ratio
          const density=occupancy(measured.layout),previousWidth=snapshot.layout.canvasWidth??1360
          const width=shapeWidth(measured.layout,ratio,density<.94?density:1)
          if(density<.94||shapeError(measured.layout,ratio)>.12){
            const {canvasHeight:_height,...layout}=snapshot.layout
            const measureWidth=(candidate:number)=>renderer.prepare({...snapshot,layout:{...layout,canvasWidth:candidate,pins:[]}},artwork,{targetSchemaVersion:4}).catch(()=>undefined)
            let alternateWidth=width
            let alternative=Math.abs(width-previousWidth)/previousWidth>.08?await measureWidth(width):undefined
            if(density<.94&&(!alternative||occupancy(alternative.layout)<.94)){
              const fallbackWidth=Math.max(720,Math.round(previousWidth*.65/16)*16)
              if(fallbackWidth!==width&&Math.abs(fallbackWidth-previousWidth)/previousWidth>.08){
                const fallback=await measureWidth(fallbackWidth)
                if(fallback&&(!alternative||occupancy(fallback.layout)>occupancy(alternative.layout))){
                  alternative=fallback
                  alternateWidth=fallbackWidth
                }
              }
            }
            if(alternative&&(density<.94
              ? occupancy(alternative.layout)>density+.05||occupancy(alternative.layout)>=.94
              : occupancy(alternative.layout)>=Math.max(.94,density-.05)&&shapeError(alternative.layout,ratio)<shapeError(measured.layout,ratio))){
              measured=alternative
              draft.setLayout({...layout,canvasWidth:alternateWidth,pins:[]})
              snapshot=draft.snapshot()
              fingerprint=JSON.stringify({snapshot,title,withImages})
            }
          }
        }
        const measuredKey=geometryKey(snapshot,title)
        measuredGeometry.delete(measuredKey)
        measuredGeometry.set(measuredKey,measured.layout)
        if(measuredGeometry.size>6)measuredGeometry.delete(measuredGeometry.keys().next().value!)
        const frozen = platform.freezeStudioDraftTitle(measured, title)
        if(renderer.preview){
          // A browser-painted UI preview is never reserved or finalized.
          // Only the confirmed Share below invokes the full canonical capture.
          const images=withImages?await renderer.preview(frozen,artwork):[]
          const revision=++localPreviewRevision
          state.preview={snapshot:frozen,images,revision,previewId:sessionId+':local:'+revision}
        }else state.preview = await publication.preview(ownerId, frozen)
        previewFingerprint = fingerprint
        show('preview')
        logger.info('Build Studio preview prepared in ' + (Date.now() - started) + 'ms.')
      }
      if (operation !== 'create') {
        try { await loadExisting(); if (!state.choices.length) initialNote = 'No active published builds.' }
        catch { initialNote = 'Could not open your published builds. Try again.' }
      } else if (draft.cards().some(card => card.selected)) {
        try { await preparePreview(true,true) } catch { logger.warn('Build Studio preview unavailable.'); initialNote = 'Could not prepare the preview. Try a smaller collage or preview the link only.' }
      }
      const initiallyLoadingExisting=state.screen==='existing-loading'
      await interaction.editReply(view(initialNote))
      const message = await interaction.fetchReply()
      const register = (modalId?:string) => registry.register({
        sessionId, ownerUserId: ownerId, messageId: message.id, componentCustomIds: controls.ids, modalCustomIds:modalId?[modalId]:undefined,ttlMs: TTL,
      })
      register()
      const collector = message.createMessageComponentCollector({
        time: TTL,
        filter: component => controls.ids.includes(component.customId) && registry.owns(component),
      })

      // A selected saved publication loads after a usable picker/placeholder is shown.
      function settleExisting(){
        const pending=pendingExisting
        if(!pending)return
        void pending.then(async()=>{if(closed||active||pendingExisting!==pending)return;const payload=view(pendingNote,true);register();const writing=interaction.editReply(payload).catch(()=>collector.stop('unavailable'));hydrationEdit=writing;await writing;if(hydrationEdit===writing)hydrationEdit=undefined})
      }
      if(initiallyLoadingExisting)settleExisting()
      async function loadExisting(cursor?: string) {
        if (!dependencies!.listPublished || !dependencies!.readPublished) throw new Error('Published builds unavailable.')
        const result=initialComparisonList&&!cursor?await initialComparisonList:await dependencies!.listPublished(ownerId,cursor)
        initialComparisonList=undefined
        if(!result)throw Error('Saved builds unavailable.')
        existingCursor = cursor
        nextExistingCursor = result.nextCursor
        state.choices = result.shares.filter(item=>!comparisonSource||!buildStudioCodesEqual(item.code,comparisonSource.share.code)).sort((a,b)=>Date.parse(b.publishedAt)-Date.parse(a.publishedAt)).map(item => ({ id: item.code, title: item.preset[0].toUpperCase() + item.preset.slice(1) + ' - ' + item.publishedAt.slice(0, 10) + ' - ' + item.code }))
        existingShare = undefined
        state.preview = undefined
        existingGeneration++;pendingExisting=undefined;pendingCode=undefined;pendingNote=undefined
        show('existing')
        canChooseAnother = state.choices.length > 1 || Boolean(nextExistingCursor) || previousExistingCursors.length > 0
        // A useful latest preview opens by default; other builds remain switchable below it.
        if(state.choices.length)stageExisting(state.choices[0]!.id)
      }
      function stageExisting(code:string){
        const generation=++existingGeneration
        existingShare=undefined;state.preview=undefined
        pendingCode=code;pendingNote=undefined;show('existing-loading')
        pendingExisting=(async()=>{
          const combined=dependencies!.readPublishedWithCover?await dependencies!.readPublishedWithCover(ownerId,code):undefined
          const share=combined?.share??await dependencies!.readPublished!(ownerId,code)
          if(!buildStudioCodesEqual(share.code,code)||Date.parse(share.expiresAt)<=Date.now())throw new Error('Build unavailable.')
          const image=combined?combined.png:share.pngAvailable&&dependencies!.publishedCover?await dependencies!.publishedCover(share.code,ownerId):undefined
          if(share.pngAvailable&&!image)throw new Error('Build cover unavailable.')
          if(closed||generation!==existingGeneration)return
          existingShare=share
          state.preview={code:share.code,snapshot:share.snapshot,images:image?[{boardId:'cover',png:image}]:[],previewId:'existing:'+share.code,revision:0}
          show('preview')
        })().catch(()=>{if(generation===existingGeneration){pendingNote='Could not load this build. Try again.';show('existing')}})
      }
      async function pick(values:string[]){
        const item=values.length===1&&/^(?:0|[1-9]\d?)$/.test(values[0]??'')?controls.pageChoices[Number(values[0])]:undefined
        if(item&&(state.screen==='existing'||((state.screen==='existing-loading'||existingShare)&&item.id!==pendingCode)))stageExisting(item.id)
      }
      async function beginSavedEdit(){
        if(!existingShare||!savedFactory)throw new Error('This build cannot be edited here.')
        const previous=existingShare
        const current=await dependencies!.readPublished!(ownerId,previous.code)
        if(!buildStudioCodesEqual(current.code,previous.code)||current.publishedAt!==previous.publishedAt||Date.parse(current.expiresAt)<=Date.now())throw new Error('Build unavailable.')
        const next=savedFactory(current.snapshot)
        const layout=next.snapshot().layout,image=layout.background?.image
        needsReplacement=!!image&&!('assetId'in image)||layout.surface==='nebula-glass'
        if(needsReplacement)next.setLayout(studioSetAppearance(layout,{surface:'glass',background:null,backgroundColor:BUILD_STUDIO_APPEARANCE_PALETTE[0].value}))
        rememberedSolidColor=undefined;rememberedGlass={};rememberedGlassPage=0
        draft=next;editing=true;existingGeneration++;pendingExisting=undefined;pendingCode=undefined;existingShare=undefined;state.preview=undefined
        measuredGeometry.clear();previewFingerprint=undefined;finalPrepared=undefined;presetChoices=[];selectedPreset='current';shapeExplicit=true
        lastSettingsContent=JSON.stringify(draft.snapshot().profile);backgroundPage=0;rememberAppearance(draft.snapshot().layout)
        beginRenderer();show('retry');await preparePreview(true,true)
        return needsReplacement?'The original build is unchanged. Its saved background cannot be copied here. Choose a replacement background or solid card color before sharing.':'To change presets, create from a tool export.'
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
        }else if(action==='style-toggle'){
          rememberAppearance(layout)
          if(layout.surface==='glass'){
            const {glassOpacity:_opacity,...rest}=layout
            draft.setLayout(studioSetAppearance(rest,{surface:'solid',cardColor:rememberedSolidColor??BUILD_STUDIO_APPEARANCE_PALETTE[0].value}))
            backgroundPage=0
          }else{
            const background=rememberedGlass.background
            draft.setLayout(studioSetAppearance({...layout,glassOpacity:rememberedGlass.glassOpacity??BUILD_STUDIO_DEFAULT_GLASS_OPACITY},{
              surface:'glass',cardColor:rememberedGlass.cardColor??BUILD_STUDIO_APPEARANCE_PALETTE[0].value,
              ...(background?{background}:{backgroundColor:rememberedGlass.backgroundColor??BUILD_STUDIO_APPEARANCE_PALETTE[0].value}),
            }))
            backgroundPage=rememberedGlassPage
          }
        }else if(action==='card-color'){
          if(layout.surface==='glass')throw new Error('Choose Solid for card color.')
          const color=BUILD_STUDIO_APPEARANCE_PALETTE.find(item=>item.id===value)
          if(!color)throw new Error('Invalid card color.')
          draft.setLayout(studioSetAppearance(layout,{surface:'solid',cardColor:color.value}))
          rememberedSolidColor=color.value;needsReplacement=false
        }else if(action==='background'){
          if(layout.surface!=='glass'||!glassChoices(layout).slice(backgroundPage*25,(backgroundPage+1)*25).some(item=>item.id===value))throw new Error('Invalid background.')
          const color=BUILD_STUDIO_APPEARANCE_PALETTE.find(item=>'color:'+item.id===value)
          if(color)draft.setLayout(studioSetAppearance(layout,{backgroundColor:color.value}))
          else{
            if(!renderer.gameBackground)throw new Error('Invalid background.')
            const previous=layout.background?.image
            if(previous&&'assetId'in previous&&previous.assetId===value&&!needsReplacement)return
            const image=await renderer.gameBackground(value)
            draft.setLayout(studioSetAppearance(layout,{background:{image,fit:'cover',dim:0.6,x:0.5,y:0.5}}))
          }
          needsReplacement=false;rememberAppearance(draft.snapshot().layout)
        }
        await preparePreview(true,action==='shape')
      }
      collector.on('collect', async component => {
        if (closed || !controls.ids.includes(component.customId) || !registry.owns(component)) return
        if(comparisonSource&&Date.parse(comparisonSource.share.expiresAt)<=Date.now()){await component.update({content:'This shared build has expired.',components:[],embeds:[],attachments:[]}).catch(()=>{});collector.stop('expired');return}
        if (active) {
          await component.deferUpdate().catch(() => {})
          return
        }
        active = true
        let note: string | undefined
        let skipFinalUpdate=false
        const action = component.customId.split(':').pop()
        try {
          if(action==='upload-new'&&component.isButton()&&(comparisonSource||entry.allowUpload&&!entry.attachment)){
            skipFinalUpdate=true
            const upload=await uploadExport(component,randomUUID(),registry,ownerId,false)
            if(upload)await executeBuildEntry(upload.interaction,dependencies,{operation:'create',attachment:upload.file,acknowledged:true,comparisonSource})
            return
          }
          if(action==='create-own'&&comparisonSource&&component.isButton()){
            if(Date.parse(comparisonSource.share.expiresAt)<=Date.now())throw Error('Build unavailable.')
            skipFinalUpdate=true
            await executeBuildEntry(component,dependencies,{operation:'create',allowUpload:true,comparisonSource})
            return
          }
          if(action==='edit'&&editing&&component.isButton()){
            const modalId='build-settings:'+sessionId+':'+randomUUID().slice(0,8)
            register(modalId)
            await component.showModal(settingsModal(modalId))
            const submitted=await component.awaitModalSubmit({time:60_000,filter:item=>!closed&&item.customId===modalId&&item.user.id===ownerId&&item.guildId===command.guildId&&item.channelId===command.channelId&&item.isFromMessage()&&item.message.id===message.id&&registry.owns(item)}).catch(()=>undefined)
            if(!submitted||closed){skipFinalUpdate=true;return}
            await submitted.deferUpdate()
            const prior=JSON.stringify({snapshot:draft.snapshot(),name:draft.title()})
            applySettings(submitted)
            if(prior===JSON.stringify({snapshot:draft.snapshot(),name:draft.title()})){skipFinalUpdate=true;return}
            await interaction.editReply({content:'Updating preview.',components:[]})
            await preparePreview(true,true)
            return
          }
          if(editing&&component.isStringSelectMenu()&&action){
            const layout=draft.snapshot().layout,values=component.values
            const existingImage=layout.background?.image
            const selectedCards=action==='sections'?new Set(draft.cards().filter(card=>card.selected).map(card=>card.id)):undefined
            const sameSections=selectedCards&&values.length===selectedCards.size&&new Set(values).size===values.length&&values.every(value=>selectedCards.has(value))
            const selectedColor=BUILD_STUDIO_APPEARANCE_PALETTE.find(item=>item.id===values[0])
            const selectedBackgroundColor=BUILD_STUDIO_APPEARANCE_PALETTE.find(item=>'color:'+item.id===values[0])
            const noChange=sameSections||values.length===1&&(action==='shape'&&layout.orientation===values[0]
              ||action==='card-color'&&layout.surface==='solid'&&!needsReplacement&&selectedColor&&selectedColor.value===layout.cardColor
              ||action==='background'&&layout.surface==='glass'&&!needsReplacement&&(existingImage&&'assetId'in existingImage&&existingImage.assetId===values[0]||!existingImage&&selectedBackgroundColor&&selectedBackgroundColor.value===layout.backgroundColor))
            if(noChange){await component.deferUpdate();skipFinalUpdate=true;return}
          }
          if(editing&&(action==='background-prev'||action==='background-next')){
            if(action==='background-prev'&&backgroundPage>0)backgroundPage--
            if(action==='background-next'&&(backgroundPage+1)*25<glassChoices(draft.snapshot().layout).length)backgroundPage++
            const payload=view()
            register()
            await component.update(payload)
            skipFinalUpdate=true;return
          }
          const loading = action === 'share' ? 'Sharing in this channel.'
            : action === 'preview' || action === 'link' ? 'Preparing your preview…'
            : action === 'existing' || action === 'existing-next' || action === 'existing-prev' ? 'Loading your saved builds…'
            : action === 'pick' && state.screen === 'existing' ? 'Loading build preview…'
            : action === 'background' ? 'Loading background…'
            : 'Updating…'
          // A single Discord component update both acknowledges and exposes the
          // working state. Only a concurrent saved-cover hydration needs fencing.
          if(hydrationEdit){await component.deferUpdate();await hydrationEdit;await interaction.editReply({content:loading,components:[]})}
          else await component.update({content:loading,components:[]})
          if (action === 'existing') { previousExistingCursors.length = 0; await loadExisting(); if (!state.choices.length) note = 'No active published builds.' }
          if (action === 'existing-next' && nextExistingCursor) { previousExistingCursors.push(existingCursor); await loadExisting(nextExistingCursor) }
          if (action === 'existing-prev' && previousExistingCursors.length) await loadExisting(previousExistingCursors.pop())
          if(action==='pick'&&component.isStringSelectMenu())await pick(component.values)
          if(editing&&component.isStringSelectMenu()){
            if(action==='sections'){selectSections(component.values);await preparePreview(true,true)}
            if(action&&['shape','background','card-color'].includes(action)&&component.values.length===1)await changeAppearance(action,component.values[0]!)
          }
          if(editing&&action==='style-toggle'&&component.isButton())await changeAppearance(action,'')
          if(action==='edit-saved'&&component.isButton()){note=await beginSavedEdit()}
          if (action === 'preview' || action === 'link') {
            if (!draft.cards().some(card => card.selected)) note = 'Choose at least one card.'
            else {
              await preparePreview(action === 'preview')
            }
          }
          if(action==='share'&&state.screen==='existing-loading'){await pendingExisting;if(state.screen==='existing-loading'||!state.preview){note=pendingNote??'Could not load this build.';return}}
          if (action === 'share' && state.screen === 'preview' && state.preview && !needsReplacement&&(!comparisonSource||editing)) {
            shareStage = 'idle'
            let outcome: 'sent' | 'duplicate'
            let sharedCode:string|undefined=state.preview.code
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
            } else if(renderer.preview){
              if(!finalPrepared){
                // Freeze the exact selected draft. Reserve only now and render
                // the full code-bearing publication once using the warm session.
                finalPrepared=await publication.preview(ownerId,state.preview.snapshot)
                await interaction.editReply({content:'Posting your collage.',components:[]})
              }
              sharedCode=finalPrepared.code
              outcome=await publication.confirm(ownerId,finalPrepared.previewId,destination,delivery)
            }else outcome=await publication.confirm(ownerId,state.preview.previewId,destination,delivery)
            collector.stop(outcome)
            if(!sharedCode)throw new Error('Build code unavailable.')
            const url = dependencies.functionPreviewUrl ? platform.buildStudioSharePreviewUrl(dependencies.functionPreviewUrl, sharedCode) : platform.buildStudioSharePageUrl(dependencies.siteBaseUrl, sharedCode)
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
            const reservedCode=finalPrepared?.code??state.preview?.code
            if (wasBeforeDiscord && !existingShare && reservedCode) await rawBackend.discard(reservedCode).catch(() => {})
            collector.stop('uncertain')
            const explanation = wasBeforeDiscord ? 'Build could not be published. Nothing was posted.' : 'Could not confirm the channel post. Check this channel before trying again.'
            await interaction.editReply({ content: explanation, components: [] }).catch(() => {})
          } else if (state.screen === 'existing') note = 'Could not open your published builds. Try again.'
          else if(action==='share'&&renderer.preview&&publication.phase==='editing')note='Could not prepare the final image. Nothing was posted. Try again.'
          else if (action==='share' && (existingShare || publication.phase === 'ready')) { logger.warn('Build Studio share unavailable at ' + shareStage + '.'); note = 'Could not share in this channel. Check permissions.' }
          else if (shareStage==='idle') note = 'Could not update the preview. Try again.'
          else note = 'Could not prepare the build. Try a smaller collage or preview the link only.'
        } finally {
          const loadingExisting=state.screen==='existing-loading'
          if (!closed) {
            if(skipFinalUpdate)register()
            else {
              const payload = view(note)
              register()
              await interaction.editReply(payload).catch(() => collector.stop('unavailable'))
            }
          }
          active = false
          if(loadingExisting)settleExisting()
        }
      })
      collector.on('end', (_collected, reason) => {
        closed = true
        closeRenderer()
        registry.unregister(sessionId)
        if (reason === 'time' || reason === 'unavailable') {
          const reservedCode=finalPrepared?.code??state.preview?.code
          if (!existingShare && reservedCode && publication.phase === 'ready') void backend.discard(reservedCode).catch(() => {})
          void interaction.editReply({ content: 'Build session closed.', components: [], embeds: [], attachments: [] }).catch(() => {})
        }
      })
}

async function uploadExport(command:BuildEntryInteraction,sessionId:string,registry:ToolsBotClient['scopedInteractionSessions'],ownerId:string,acknowledged:boolean){
  let trigger=command as ChatInputCommandInteraction|ButtonInteraction
  if(acknowledged){
    const controls=buildControls('build:'+sessionId+':upload',{buttons:[{id:'upload',title:'Upload export',primary:true}]})
    await command.editReply({content:'No saved export found. Upload your tool_export.json.',components:controls.rows})
    const message=await command.fetchReply()
    registry.register({sessionId,ownerUserId:ownerId,messageId:message.id,componentCustomIds:controls.ids,ttlMs:TTL})
    const button=await message.awaitMessageComponent({time:120_000,filter:item=>item.isButton()&&controls.ids.includes(item.customId)&&registry.owns(item)}).catch(()=>undefined)
    if(!button?.isButton()){registry.unregister(sessionId);await command.editReply({content:'Build setup closed.',components:[]}).catch(()=>{});return}
    trigger=button
  }
  const modalId='build-upload:'+sessionId
  const modal=new ModalBuilder().setCustomId(modalId).setTitle('Import build')
    .addLabelComponents(new LabelBuilder().setLabel('tool_export.json').setFileUploadComponent(new FileUploadBuilder().setCustomId('export').setRequired(true).setMinValues(1).setMaxValues(1)))
  registry.register({sessionId,ownerUserId:ownerId,modalCustomIds:[modalId],ttlMs:TTL})
  try{
    await trigger.showModal(modal)
    const submitted=await trigger.awaitModalSubmit({time:120_000,filter:item=>item.customId===modalId&&item.user.id===ownerId&&item.guildId===command.guildId&&item.channelId===command.channelId&&registry.owns(item)}).catch(()=>undefined)
    if(!submitted){if(acknowledged)await command.editReply({content:'Build setup closed.',components:[]}).catch(()=>{});return}
    const files=submitted.fields.getUploadedFiles('export',true)
    if(files.size!==1){await submitted.reply({content:'Choose one tool_export.json.',flags:MessageFlags.Ephemeral});return}
    if(acknowledged&&submitted.isFromMessage()){
      await submitted.deferUpdate();await submitted.editReply({content:'Reading your export.',components:[]})
    }else await submitted.reply({content:'Reading your export.',flags:MessageFlags.Ephemeral})
    return{interaction:submitted,file:files.first()!}
  }finally{registry.unregister(sessionId)}
}

export const buildCommand = createBuildCommand(() => runtime)
