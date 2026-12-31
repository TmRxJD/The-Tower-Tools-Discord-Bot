$ErrorActionPreference='Stop'
. "$PSScriptRoot/stage-build-studio-prod-env.ps1"
$values=@{
 BUILD_STUDIO_PROD_ENABLED='1'; BUILD_STUDIO_PROD_SDK_ONLY='true'; BUILD_STUDIO_PROD_FUNCTION_ID='build-studio-prod-links'
 BUILD_STUDIO_PROD_APPWRITE_ENDPOINT='https://appwrite.the-tower-run-tracker.com/v1'; BUILD_STUDIO_PROD_PUBLIC_STORAGE_ENDPOINT='https://appwrite.the-tower-run-tracker.com/v1'
 BUILD_STUDIO_PRODUCTION_APPWRITE_PROJECT_ID='68190de700097b8f59df'; BUILD_STUDIO_PROD_DISCORD_APPLICATION_ID='1375255117216874677'
 BUILD_STUDIO_PROD_DISCORD_GUILD_IDS='850137217828388904,1343406545920196608'; BUILD_STUDIO_DEV_DISCORD_APPLICATION_ID='1442568481227673666'; BUILD_STUDIO_DEV_DISCORD_GUILD_ID='1442569793948352574'
 BUILD_STUDIO_SITE_URL='https://the-tower-run-tracker.com/'; BUILD_STUDIO_ASSET_REVISION=('a'*40); BUILD_STUDIO_FUNCTION_TOKEN=('x'*48)
}
$base=@{CLIENT_ID='1375255117216874677';APPWRITE_ENDPOINT='https://appwrite.the-tower-run-tracker.com/v1';APPWRITE_PROJECT_ID='68190de700097b8f59df'}
$root=Join-Path $env:TEMP ('toolsbot-build-studio-stage-test-'+[Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $root | Out-Null
$dest=Join-Path $root '.env.prod.local'
function Expect-Throws([scriptblock]$Action){$failed=$false;try{&$Action|Out-Null}catch{$failed=$true};if(!$failed){throw 'Expected fail closed'}}
try {
 $text=New-BuildStudioProductionText $values $base $root '0.14.5'
 if($text -notmatch '(?m)^BUILD_STUDIO_SDK_VERSION=0\.14\.5$'){throw 'Wrong pinned SDK version'}
 Expect-Throws {New-BuildStudioProductionText $values $base $root 'latest'}
 if($text -match '(DEV_GUEST|SERVICE_USER_ID|FUNCTION_SESSION|APPWRITE_API_KEY|DISCORD_TOKEN|FUNCTION_URL)='){throw 'Unexpected credential or mode'}
 Write-BuildStudioProtectedOverride $root $text
 if((Get-Content -LiteralPath $dest -Raw) -cne $text){throw 'Failed exact secure write'}
 $values.BUILD_STUDIO_FUNCTION_TOKEN='z'*48
 $updated=New-BuildStudioProductionText $values $base $root '0.14.5'
 Write-BuildStudioProtectedOverride $root $updated
 if((Get-Content -LiteralPath $dest -Raw) -cne $updated){throw 'Failed exact secure replacement'}
 foreach($key in @('BUILD_STUDIO_PROD_DISCORD_GUILD_IDS','BUILD_STUDIO_PROD_FUNCTION_ID','BUILD_STUDIO_PROD_APPWRITE_ENDPOINT','BUILD_STUDIO_FUNCTION_TOKEN','BUILD_STUDIO_ASSET_REVISION')){
   $bad=$values.Clone();$bad[$key]='invalid'
   Expect-Throws {New-BuildStudioProductionText $bad $base $root '0.14.5'}
 }
 $wrongBase=$base.Clone();$wrongBase.CLIENT_ID='1442568481227673666'
 Expect-Throws {New-BuildStudioProductionText $values $wrongBase $root '0.14.5'}
 $wrongBase=$base.Clone();$wrongBase.BUILD_STUDIO_FUNCTION_TOKEN='fixture'
 Expect-Throws {New-BuildStudioProductionText $values $wrongBase $root '0.14.5'}
 [IO.File]::WriteAllText($dest,'# existing unrelated override')
 Expect-Throws {Write-BuildStudioProtectedOverride $root $updated}
 if((Get-Content -LiteralPath $dest -Raw) -ne '# existing unrelated override'){throw 'Unmanaged file was changed'}
 Write-Output 'PASS: exact feature-only override, restrictive ACL create/replace, wrong env/guild/host/token rejection, unmanaged config unchanged.'
}finally{
 if(Test-Path -LiteralPath $dest){Remove-Item -LiteralPath $dest -Force}
 if(Test-Path -LiteralPath $root){Remove-Item -LiteralPath $root}
}
