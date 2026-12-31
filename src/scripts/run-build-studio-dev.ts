import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync,realpathSync } from 'node:fs'
import path from 'node:path'
import { Events,GatewayIntentBits,MessageFlags,REST } from 'discord.js'
import { loadConfig,getAppConfig } from '../config'
import { ToolsBotClient } from '../core/tools-bot-client'
import { buildCommand,configureBuildCommand,handleBuildPublicButton } from '../commands/build'
import { installBuildStudioRuntime } from '../services/build-studio-runtime'
import { readBuildStudioRuntimeConfig } from '../services/build-studio-runtime-config'
import { BUILD_PUBLIC_ACTION_PREFIX,createBuildShareReservation } from '../services/build-studio-adapter'
import { createBuildStudioJobHandler, createStudioDevQueueGate, startBuildStudioJobPoller } from '../services/build-studio-jobs'
import { createBuildStudioFunction } from '../services/build-studio-function'
import { registerBuildGuildCommands } from './register-build-guild-command'
const appId='1442568481227673666', guildId='1442569793948352574', channelId='1469298903508717628'
const destination=guildId+'/'+channelId
const home='D:/Actions/ToolsBot-Dev', norm=(p:string)=>path.resolve(p).replace(/\\/g,'/').toLowerCase()
const branch='refs/heads/platform-registry-check/build-studio-dev-20261230'
function assertRunner(){const e=process.env;assert.equal(e.GITHUB_ACTIONS,'true');assert.equal(e.GITHUB_EVENT_NAME,'push');assert.equal(e.GITHUB_REPOSITORY,'TmRxJD/The-Tower-Tools-Discord-Bot');assert.equal(e.GITHUB_REF,branch);assert.equal(e.RUNNER_NAME,'JD-PC-ToolsBot-Dev-20261230');assert.equal(e.COMPUTERNAME?.toUpperCase(),'JD-PC');assert.match(e.GITHUB_SHA??'',/^[a-f0-9]{40}$/);assert.equal(execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),e.GITHUB_SHA);assert.ok(norm(realpathSync(process.cwd())).startsWith(norm(home+'/_work')+'/'));assert.equal(norm(e.TOOLSBOT_ENV_DIR??''),norm(home+'/private'));assert.ok(existsSync(home+'/private/.env.dev'));assert.equal(e.DEPLOYMENT_MODE,'dev');assert.equal(e.BUILD_STUDIO_MODE,'dev')}
async function run(){
  assertRunner();loadConfig();assertRunner();const app=getAppConfig(), config=readBuildStudioRuntimeConfig(app,process.env)
  assert.equal(app.deploymentMode,'dev');assert.equal(app.discord.clientId,appId);assert.equal(app.discord.guildId,guildId);assert.ok(!app.appwrite?.apiKey&&!app.ai.cloudApiKey);assert.ok(config?.sdkOnlyDev&&!config.functionUrl);assert.equal(config.applicationId,appId);assert.deepEqual(config.guildIds,[guildId]);assert.ok(!config.latestExport);assert.equal(norm(config.renderModule),norm(path.resolve('.data/build-studio-renderer/current.json')));assert.equal(norm(config.deliveryDirectory),norm(path.resolve('.data/build-studio-dev-delivery')))
  const until=Date.parse(process.env.BUILD_STUDIO_DEV_GUEST_UNTIL??'');assert.ok(Number.isFinite(until)&&until>Date.now()+60_000&&until-Date.now()<=15*60_000)
  const active=()=>Date.now()<until
  const actor=process.env.BUILD_STUDIO_DEV_TEST_DISCORD_ID, owner=process.env.BUILD_STUDIO_DEV_TEST_OWNER_ID
  assert.match(actor??'',/^\d{17,20}$/);assert.match(owner??'',/^[A-Za-z0-9][A-Za-z0-9._-]{0,35}$/)
  const backend=createBuildStudioFunction(config);assert.equal(await backend.owner(actor!),owner,'The approved disposable test owner is not linked to the approved Discord identity.')
  const client=new ToolsBotClient({intents:[GatewayIntentBits.Guilds]},app)
  let activated=false, runtimeReady!:()=>void;const runtimePrepared=new Promise<void>(resolve=>{runtimeReady=resolve});const stop=installBuildStudioRuntime({client,config,pollJobs:false,onReady: runtime=>{configureBuildCommand({...runtime,allowDeliveryDestination:channel=>channel===destination&&active(),reserveDelivery:(key,channel)=>{if(channel!==destination||!active())throw new Error('Dev acceptance is restricted to #dev-announcements and the approved test window.');return runtime.reserveDelivery(key,channel)}});activated=true;runtimeReady()},onError:()=>{console.error('Dev Build Studio runtime unavailable.');runtimeReady()}})
  let stopQueue:(()=>void)|undefined
  let timer:NodeJS.Timeout|undefined,finish!:()=>void
  const done=new Promise<void>(resolve=>{finish=resolve});const shutdown=()=>finish();process.once('SIGINT',shutdown);process.once('SIGTERM',shutdown)
  try{
    client.on(Events.InteractionCreate,async interaction=>{
      if(interaction.isButton()&&interaction.customId.startsWith(BUILD_PUBLIC_ACTION_PREFIX)&&interaction.user.id===actor&&interaction.guildId===guildId&&interaction.channelId===channelId&&active()){
        try{await handleBuildPublicButton(interaction)}catch{if(!interaction.replied&&!interaction.deferred)await interaction.reply({content:'Build collages are unavailable here.',flags:MessageFlags.Ephemeral}).catch(()=>{})}
        return
      }
      if(!interaction.isChatInputCommand()||interaction.commandName!=='build'||interaction.user.id!==actor)return
      if(interaction.guildId!==guildId||interaction.channelId!==channelId||!active()){console.warn('Dev /build ignored: approved guild, channel or deadline mismatch.');return}
      console.log('Dev /build received from approved actor and channel.')
      try{await buildCommand.execute(interaction);console.log('Dev /build entry acknowledged.')}catch{console.warn('Dev /build entry failed.');if(interaction.isChatInputCommand()&&interaction.isRepliable())try{if(interaction.deferred||interaction.replied)await interaction.editReply('Dev Build Studio acceptance unavailable.');else await interaction.reply({content:'Dev Build Studio acceptance unavailable.',flags:MessageFlags.Ephemeral})}catch{/* A failed private error reply must not escape the scoped Dev handler. */}}
    })
    const ready=new Promise<void>((resolve,reject)=>{const t=setTimeout(()=>reject(new Error('Dev bot readiness timed out.')),30000);client.once(Events.ClientReady,()=>{clearTimeout(t);resolve()})})
    await client.login(app.discord.token);await ready
    let warmTimer:NodeJS.Timeout|undefined
    try{await Promise.race([runtimePrepared,new Promise<never>((_,reject)=>{warmTimer=setTimeout(()=>reject(new Error('Dev renderer preflight timed out.')),45_000)})])}finally{if(warmTimer)clearTimeout(warmTimer)}
    assert.ok(active()&&activated&&client.application?.id===appId&&client.guilds.cache.get(guildId)?.available)
    const channel=await client.channels.fetch(channelId);assert.ok(channel&&!channel.isDMBased()&&channel.guildId===guildId&&channel.isSendable())
    assert.ok(active());const rest=new REST({version:'10'}).setToken(app.discord.token);await registerBuildGuildCommands(rest,appId,[guildId],buildCommand.data)
    if(process.env.BUILD_STUDIO_DEV_TEST_WEBSITE_SHARE==='1'){
      const gate=createStudioDevQueueGate({ownerId:owner!,actorId:actor!,applicationId:appId,guildId,channelId,startedAt:Date.now(),deadline:until,
        ready:()=>active()&&client.isReady()&&client.application?.id===appId&&client.guilds.cache.get(guildId)?.available===true,
        reserve:createBuildShareReservation(config.deliveryDirectory)})
      const handler=createBuildStudioJobHandler({client,backend,applicationId:appId,allowedGuildId:guildId,siteBaseUrl:config.siteBaseUrl,
        reserve:gate.reserve,ready:gate.ready,allowDestination:gate.allowDestination})
      stopQueue=startBuildStudioJobPoller({backend,applicationId:appId,handle:gate.wrap(handler),ready:gate.ready,accept:gate.accept,
        onError:()=>console.warn('Isolated Dev website share queue unavailable.')})
      console.log('READY: isolated website share queue, one approved linked tester and destination only.')
    }
    console.log('READY: exact pushed Dev /build, private Dev guild and #dev-announcements only; bounded acceptance window until the approved deadline.')
    timer=setTimeout(finish,Math.max(0,until-Date.now()));await done
  }finally{if(timer)clearTimeout(timer);stopQueue?.();stop();await client.destroy();process.off('SIGINT',shutdown);process.off('SIGTERM',shutdown);console.log('Stopped isolated Dev acceptance; no production services affected.')}
}
void run().catch(()=>{console.error('Isolated Dev acceptance failed a preflight or runtime guard. No production fallback.');process.exitCode=1})
