import { createHash, randomUUID } from 'node:crypto'
import { EmbedBuilder, escapeMarkdown, FileUploadBuilder, LabelBuilder, MessageFlags, ModalBuilder, type ButtonInteraction, type ModalSubmitInteraction } from 'discord.js'
import { buildStudioCodesEqual, type BuildStudioImportPresetDomain, type BuildStudioShare, type BuildStudioSnapshot, type StudioCanonicalRender } from '@tmrxjd/platform/tools/build-studio'
import type { ToolsBotClient } from '../core/tools-bot-client'
import { buildShareChannel, buildStudioDiscordMedia, type BuildPublicAttribution } from '../services/build-studio-adapter'
import { readBuildExportAttachment } from '../services/build-studio-adapter-source'
import { buildControls, type BuildChoice } from './build-controls'
import type { BuildCommandRuntime, BuildComparisonOptions } from './build'

const TTL=10*60_000, MAX_BYTES=7_500_000
const presetDomains=['cards','modules','workshop','bots'] as const
type RendererOutput=Awaited<ReturnType<StudioCanonicalRender>>
type Draft=ReturnType<typeof import('@tmrxjd/platform/tools/build-studio')['createStudioDraft']>
type Preset={title:string;values:Partial<Record<BuildStudioImportPresetDomain,string>>}
const alive=(share:BuildStudioShare)=>Date.parse(share.expiresAt)>Date.now()
const same=(one:BuildStudioShare,two:BuildStudioShare)=>buildStudioCodesEqual(one.code,two.code)&&JSON.stringify(one)===JSON.stringify(two)&&alive(two)
const hash=(value:Uint8Array|string)=>createHash('sha256').update(value).digest('hex')

/** Public reference + private viewer target. Neither source is ever published or edited. */
export async function executeBuildComparison(command:ButtonInteraction,dependencies:BuildCommandRuntime,code:string,attribution?:BuildPublicAttribution){
  const actor=command.user.id,destination=command.guildId+'/'+command.channelId
  const registry=(command.client as ToolsBotClient).scopedInteractionSessions
  const sessionId=randomUUID()
  await command.reply({content:'Loading comparison.',flags:MessageFlags.Ephemeral})
  const platform=await import('@tmrxjd/platform/tools/build-studio')
  if(!dependencies.readPublic||!dependencies.listPublished||!dependencies.readPublished||!dependencies.createRenderSession){await command.editReply({content:'Build comparison is unavailable.',components:[]});return}
  let source:BuildStudioShare
  let savedChoices:BuildChoice[]=[]
  let cursor:string|undefined,nextCursor:string|null=null
  const pages:(string|undefined)[]=[]
  const renderer=dependencies.createRenderSession()
  if(!renderer.compare){await renderer.close();await command.editReply({content:'Build comparison is unavailable.',components:[]});return}
  let target:BuildStudioSnapshot|undefined,owned:BuildStudioShare|undefined,draft:Draft|undefined
  let presets:Preset[]=[],preset='current',selectedCode:string|undefined
  let selectedSections:string[]|undefined,sectionChoices:BuildChoice[]=[],images:RendererOutput=[]
  let shownImage:Uint8Array|undefined
  let controls:ReturnType<typeof buildControls>,revision=0,active=false,closed=false,editing=false
  const sourceTitle=()=>source.snapshot.boards?.[0]?.name??'Build collage'
  const targetTitle=()=>owned?.snapshot.boards?.[0]?.name??(preset==='current'?'Your current loadout':presets[Number(preset)]?.title??'Your build')
  const sourceMention=()=>attribution?'<@'+attribution.id+">’s **"+escapeMarkdown(sourceTitle())+'**':'**'+escapeMarkdown(sourceTitle())+'**'
  const comparisonText=()=>sourceMention()+' vs. **'+escapeMarkdown(targetTitle())+'**'
  const comparisonOptions=():BuildComparisonOptions=>({left:attribution?.name?attribution.name+'’s '+sourceTitle():sourceTitle(),right:targetTitle(),sections:selectedSections})
  async function list(cursorValue?:string){
    const result=await dependencies.listPublished!(actor,cursorValue)
    cursor=cursorValue;nextCursor=result.nextCursor
    savedChoices=result.shares.filter(item=>!buildStudioCodesEqual(item.code,source.code)).sort((a,b)=>Date.parse(b.publishedAt)-Date.parse(a.publishedAt)).map(item=>({id:item.code,title:item.preset+' - '+item.publishedAt.slice(0,10)+' - '+item.code}))
  }
  function importedSnapshot(){
    if(!draft)throw Error('No imported build')
    draft.setCards(draft.cards().map(item=>item.id))
    return draft.snapshot()
  }
  function choosePreset(value:string){
    const option=value==='current'?undefined:presets[Number(value)]
    if(!draft||value!=='current'&&!option)throw Error('Invalid preset')
    draft.setPresets(Object.fromEntries(presetDomains.filter(domain=>draft!.presetChoices()[domain]?.length).map(domain=>[domain,option?.values[domain]??'current'])))
    preset=value;target=importedSnapshot()
  }
  async function ensureSource(){
    if(!same(source,await dependencies.readPublic!(source.code)))throw Error('Shared build changed')
  }
  async function attach(file:import('discord.js').Attachment){
    images=[]
    const [bytes]=await Promise.all([(dependencies.readUpload??readBuildExportAttachment)(file),ensureSource()])
    const imported=platform.previewBuildStudioToolExport(bytes)
    draft=platform.createStudioDraft({...imported,sdkVersion:dependencies.sdkVersion})
    const names=new Map<string,Preset>()
    for(const domain of presetDomains)for(const choice of imported.presets?.[domain]??[]){
      const title=choice.sourceName?.trim()
      if(choice.unavailable||choice.id==='current'||!title)continue
      const item=names.get(title.toLowerCase())??{title,values:{}}
      item.values[domain]??=choice.id;names.set(title.toLowerCase(),item)
    }
    presets=[...names.values()].slice(0,24);preset='current';owned=undefined;selectedCode=undefined;selectedSections=undefined
    // Current equipment is immediately useful; named sets can be switched without another modal.
    target=importedSnapshot()
  }
  async function chooseSaved(value:string,checkSource=true){
    images=[]
    const [current]=await Promise.all([dependencies.readPublished!(actor,value),checkSource?ensureSource():Promise.resolve()])
    if(!alive(current)||!buildStudioCodesEqual(current.code,value))throw Error('Build unavailable')
    owned=current;target=current.snapshot;selectedCode=value;draft=undefined;presets=[];selectedSections=undefined
    const savedTitle=current.snapshot.boards?.[0]?.name?.trim()
    if(savedTitle)savedChoices=savedChoices.map(choice=>buildStudioCodesEqual(choice.id,current.code)?{...choice,title:savedTitle+' - '+current.code}:choice)
  }
  async function render(){
    images=[]
    if(!target||!alive(source)||owned&&!alive(owned))throw Error('Build unavailable')
    const options=comparisonOptions()
    const poster=platform.buildStudioComparisonPoster(source.snapshot,target,{...options,sections:undefined})
    sectionChoices=poster.sections.slice(0,25).map(section=>({id:section.id,title:section.title,selected:!selectedSections||selectedSections.includes(section.id)}))
    const result=await renderer.compare!(source.snapshot,target,options)
    if(result.length!==1||result[0]?.boardId!=='comparison'||!result[0].png.byteLength||result[0].png.byteLength>MAX_BYTES)throw Error('Comparison image unavailable')
    images=result
  }
  function view(note=''){
    const buttons:Parameters<typeof buildControls>[1]['buttons']=[{id:'upload',title:'Upload Export'}]
    const menus:NonNullable<Parameters<typeof buildControls>[1]['menus']>=[]
    if(pages.length)buttons.push({id:'previous',title:'Previous'})
    if(nextCursor)buttons.push({id:'next',title:'More builds'})
    if(draft&&presets.length)menus.push({id:'preset',title:'Preset',choices:[{id:'current',title:'Current loadout',selected:preset==='current'},...presets.map((item,i)=>({id:String(i),title:item.title,selected:preset===String(i)}))]})
    if(editing&&sectionChoices.length>1)menus.push({id:'sections',title:'Compare sections',choices:sectionChoices,multiple:true})
    if(images.length){buttons.unshift({id:'edit',title:editing?'Done':'Edit'});buttons.push({id:'share',title:'Share Comparison',success:true})}
    controls=buildControls('build:'+sessionId+':'+(++revision),{choices:savedChoices.map(x=>({...x,selected:x.id===selectedCode})),picker:'Compare with a saved build',menus,buttons})
    const media=buildStudioDiscordMedia(images)
    const embed=media.embeds[0]??new EmbedBuilder()
    embed.setColor(0x27c4db).setTitle('Build comparison').setDescription(images.length?comparisonText()+'\nShare Comparison posts only this image.':'Choose your saved build or upload an export to compare with '+sourceMention()+'.')
    const replace=shownImage!==images[0]?.png
    shownImage=images[0]?.png
    return {content:note,components:controls.rows,...(replace?{files:media.files,attachments:[]}:{}),embeds:[embed],allowedMentions:{parse:[] as never[]}}
  }
  try{
    const [shared,listed]=await Promise.all([dependencies.readPublic(code),dependencies.listPublished(actor)])
    source=shared
    if(!buildStudioCodesEqual(source.code,code)||!alive(source))throw Error('Build unavailable')
    nextCursor=listed.nextCursor
    savedChoices=listed.shares.filter(item=>!buildStudioCodesEqual(item.code,source.code)).sort((a,b)=>Date.parse(b.publishedAt)-Date.parse(a.publishedAt)).map(item=>({id:item.code,title:item.preset+' - '+item.publishedAt.slice(0,10)+' - '+item.code}))
    // Default to latest owned saved target, but only the selected snapshot is fetched.
    if(savedChoices.length){await command.editReply({content:'Preparing comparison with your latest saved build.',components:[]});try{await chooseSaved(savedChoices[0]!.id,false);await render()}catch{target=undefined;owned=undefined;images=[]}}
    await command.editReply(view())
  }catch{await renderer.close();await command.editReply({content:'This shared build is unavailable.',components:[]});return}
  const message=await command.fetchReply()
  const register=(modalId?:string)=>registry.register({sessionId,ownerUserId:actor,messageId:message.id,componentCustomIds:controls.ids,modalCustomIds:modalId?[modalId]:undefined,ttlMs:TTL})
  register()
  const collector=message.createMessageComponentCollector({time:TTL,filter:component=>controls.ids.includes(component.customId)&&registry.owns(component)})
  collector.on('collect',async component=>{
    if(closed||!registry.owns(component)||!controls.ids.includes(component.customId))return
    if(active){await component.deferUpdate().catch(()=>{});return}
    active=true
    let note='',update=true
    const action=component.customId.split(':').pop()
    try{
      if(!alive(source))throw Error('Shared build expired')
      if(action==='upload'&&component.isButton()){
        const modalId='build-compare-upload:'+sessionId+':'+revision
        register(modalId)
        const modal=new ModalBuilder().setCustomId(modalId).setTitle('Compare export').addLabelComponents(new LabelBuilder().setLabel('tool_export.json').setFileUploadComponent(new FileUploadBuilder().setCustomId('export').setRequired(true).setMinValues(1).setMaxValues(1)))
        await component.showModal(modal)
        const result=await component.awaitModalSubmit({time:120_000,filter:(item:ModalSubmitInteraction)=>!closed&&item.user.id===actor&&item.guildId===command.guildId&&item.channelId===command.channelId&&item.customId===modalId&&item.isFromMessage()&&item.message.id===message.id&&registry.owns(item)}).catch(()=>undefined)
        if(!result||closed){update=false;return}
        await result.deferUpdate()
        await command.editReply({content:'Reading your comparison export.',components:[]})
        const files=result.fields.getUploadedFiles('export',true)
        if(files.size!==1)throw Error('Choose one export')
        await attach(files.first()!);await render()
      }else if(action==='edit'&&images.length){
        editing=!editing
        const payload=view();register()
        await component.update(payload);update=false
      }else{
        if(action==='preset'&&component.isStringSelectMenu()&&component.values[0]===preset||action==='pick'&&component.isStringSelectMenu()&&controls.pageChoices[Number(component.values[0])]?.id===selectedCode||action==='sections'&&component.isStringSelectMenu()&&component.values.length===sectionChoices.filter(x=>x.selected).length&&component.values.every(id=>sectionChoices.some(x=>x.selected&&x.id===id))){await component.deferUpdate();update=false;return}
        await component.update({content:action==='share'?'Sharing comparison in this channel.':'Updating comparison.',components:[]})
        if(action==='pick'&&component.isStringSelectMenu()){
          const value=component.values.length===1&&/^\d{1,2}$/.test(component.values[0]??'')?controls.pageChoices[Number(component.values[0])]:undefined
          if(!value)throw Error('Invalid saved build')
          await chooseSaved(value.id);await render()
        }else if(action==='preset'&&component.isStringSelectMenu()&&component.values.length===1){
          if(component.values[0]!==preset){images=[];await ensureSource();choosePreset(component.values[0]!);selectedSections=undefined;await render()}
        }else if(action==='sections'&&component.isStringSelectMenu()&&editing){
          if(!component.values.length||new Set(component.values).size!==component.values.length||component.values.some(id=>!sectionChoices.some(x=>x.id===id)))throw Error('Invalid sections')
          images=[];await ensureSource();selectedSections=[...component.values];await render()
        }else if(action==='next'&&nextCursor){pages.push(cursor);await list(nextCursor)}
        else if(action==='previous'&&pages.length)await list(pages.pop())
        else if(action==='share'&&images.length&&target){
          if(dependencies.allowDeliveryDestination?.(destination)===false)throw Error('Destination unavailable')
          const [fresh,own]=await Promise.all([dependencies.readPublic!(source.code),owned?dependencies.readPublished!(actor,owned.code):Promise.resolve(undefined)])
          if(!same(source,fresh)||owned&&(!own||!same(owned,own)))throw Error('A compared build changed')
          const channel=await buildShareChannel(command.client,actor,destination)
          if(!channel||dependencies.allowDeliveryDestination?.(destination)===false)throw Error('Destination unavailable')
          const key='build-comparison:'+source.code+':'+actor+':'+destination+':'+hash(images[0]!.png)
          if(!await dependencies.reserveDelivery(key,destination)){note='This comparison was already attempted.';return}
          const rechecked=await buildShareChannel(command.client,actor,destination)
          if(!rechecked||dependencies.allowDeliveryDestination?.(destination)===false)throw Error('Destination unavailable')
          const media=buildStudioDiscordMedia(images),embed=media.embeds[0]!.setTitle('Build comparison').setDescription(comparisonText()).setColor(0x27c4db).setFooter({text:'Made with The Tower Run Tracker Build Studio\nUse /build to create a collage.'})
          try{await rechecked.send({files:media.files,embeds:[embed],allowedMentions:{parse:[]},nonce:hash(key).slice(0,25),enforceNonce:true})}
          catch{note='Could not confirm this post. Check the channel before trying again.';return}
          note='Comparison shared in this channel.'
        }
      }
    }catch{note='Could not update this comparison. Check that both builds are available and try again.'}
    finally{
      if(!closed){if(update){const payload=view(note);register();await command.editReply(payload).catch(()=>collector.stop('unavailable'))}else register()}
      active=false
    }
  })
  collector.on('end',()=>{closed=true;registry.unregister(sessionId);void renderer.close().catch(()=>{});void command.editReply({content:'Comparison closed.',components:[],embeds:[],attachments:[]}).catch(()=>{})})
}
