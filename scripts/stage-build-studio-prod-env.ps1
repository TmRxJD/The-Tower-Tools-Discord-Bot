param()
$ErrorActionPreference = 'Stop'
$header = '# Managed by the reviewed ToolsBot production runner: Build Studio only'

function New-BuildStudioProductionText([hashtable]$Values,[hashtable]$Base,[string]$Root,[string]$SdkVersion) {
    if ($SdkVersion -cnotmatch '^\d+\.\d+\.\d+$') { throw 'Missing exact installed SDK version.' }
    $expected = @{
        BUILD_STUDIO_PROD_ENABLED = '1'
        BUILD_STUDIO_PROD_SDK_ONLY = 'true'
        BUILD_STUDIO_PROD_FUNCTION_ID = 'build-studio-prod-links'
        BUILD_STUDIO_PROD_APPWRITE_ENDPOINT = 'https://appwrite.the-tower-run-tracker.com/v1'
        BUILD_STUDIO_PROD_PUBLIC_STORAGE_ENDPOINT = 'https://appwrite.the-tower-run-tracker.com/v1'
        BUILD_STUDIO_PRODUCTION_APPWRITE_PROJECT_ID = '68190de700097b8f59df'
        BUILD_STUDIO_PROD_DISCORD_APPLICATION_ID = '1375255117216874677'
        BUILD_STUDIO_PROD_DISCORD_GUILD_IDS = '850137217828388904,1343406545920196608'
        BUILD_STUDIO_DEV_DISCORD_APPLICATION_ID = '1442568481227673666'
        BUILD_STUDIO_DEV_DISCORD_GUILD_ID = '1442569793948352574'
        BUILD_STUDIO_SITE_URL = 'https://the-tower-run-tracker.com/'
    }
    foreach ($key in $expected.Keys) {
        if ($Values[$key] -cne $expected[$key]) { throw "Invalid approved production setting: $key" }
    }
    if ($Base.CLIENT_ID -cne $expected.BUILD_STUDIO_PROD_DISCORD_APPLICATION_ID -or
        $Base.APPWRITE_ENDPOINT -cne $expected.BUILD_STUDIO_PROD_APPWRITE_ENDPOINT -or
        $Base.APPWRITE_PROJECT_ID -cne $expected.BUILD_STUDIO_PRODUCTION_APPWRITE_PROJECT_ID) {
        throw 'Production host identity does not match approved Build Studio configuration.'
    }
    if (@($Base.Keys | Where-Object { $_ -like 'BUILD_STUDIO_*' }).Count -ne 0) {
        throw 'Existing unmanaged Build Studio config requires review.'
    }
    if ($Values.BUILD_STUDIO_FUNCTION_TOKEN -cnotmatch '^[A-Za-z0-9_-]{32,256}$') {
        throw 'Missing or invalid independent production Build Studio bearer.'
    }
    if ($Values.BUILD_STUDIO_ASSET_REVISION -cnotmatch '^[a-f0-9]{40}$') { throw 'Missing approved artwork revision.' }
    $runtime = [ordered]@{ BUILD_STUDIO_MODE = 'prod' }
    foreach ($key in ($expected.Keys | Sort-Object)) { $runtime[$key] = $expected[$key] }
    $runtime.BUILD_STUDIO_SDK_VERSION = $SdkVersion
    $runtime.BUILD_STUDIO_DELIVERY_DIRECTORY = (Join-Path $Root '.data/build-studio-delivery').Replace('\','/')
    $runtime.BUILD_STUDIO_FUNCTION_TOKEN = $Values.BUILD_STUDIO_FUNCTION_TOKEN
    return $header + "`n" + (($runtime.GetEnumerator() | ForEach-Object { "$($_.Key)=$($_.Value)" }) -join "`n") + "`n"
}

function Write-BuildStudioProtectedOverride([string]$Root,[string]$Text) {
    $target = Join-Path $Root '.env.prod.local'
    $identity = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
    $allowed = @($identity.Value,'S-1-5-18','S-1-5-32-544') | Sort-Object -Unique
    if (Test-Path -LiteralPath $target) {
        if ((Get-Item -LiteralPath $target).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Refuse redirected runtime config.' }
        $first = Get-Content -LiteralPath $target -TotalCount 1
        if ($first -cne $header) { throw 'Refuse to overwrite an unmanaged production override.' }
        $existing = Get-Acl -LiteralPath $target
        $existingRules = @($existing.GetAccessRules($true,$true,[System.Security.Principal.SecurityIdentifier]))
        if (!$existing.AreAccessRulesProtected -or @($existingRules | Where-Object { $_.IsInherited -or $_.IdentityReference.Value -notin $allowed }).Count -ne 0) {
            throw 'Existing managed override ACL requires review.'
        }
    }
    $temp = Join-Path $Root ('.env.prod.local.build-studio-' + [Guid]::NewGuid().ToString('N') + '.tmp')
    $backup = $temp + '.previous'
    try {
        # Create an empty file first; never write the bearer through inherited ACLs.
        [IO.File]::WriteAllBytes($temp,[byte[]]@())
        $acl = New-Object System.Security.AccessControl.FileSecurity
        $acl.SetOwner($identity)
        $acl.SetAccessRuleProtection($true,$false)
        foreach ($sid in $allowed) {
            $principal = New-Object System.Security.Principal.SecurityIdentifier($sid)
            $rule = New-Object System.Security.AccessControl.FileSystemAccessRule($principal,'FullControl','Allow')
            $acl.AddAccessRule($rule)
        }
        Set-Acl -LiteralPath $temp -AclObject $acl
        $verified = Get-Acl -LiteralPath $temp
        $rules = @($verified.GetAccessRules($true,$true,[System.Security.Principal.SecurityIdentifier]))
        if (!$verified.AreAccessRulesProtected -or $rules.Count -ne $allowed.Count -or @($rules | Where-Object { $_.IsInherited -or $_.IdentityReference.Value -notin $allowed }).Count -ne 0) {
            throw 'Could not verify restrictive Build Studio override ACL.'
        }
        [IO.File]::WriteAllText($temp,$Text,[Text.UTF8Encoding]::new($false))
        if (Test-Path -LiteralPath $target) { [IO.File]::Replace($temp,$target,$backup) }
        else { [IO.File]::Move($temp,$target) }
        $finalAcl=Get-Acl -LiteralPath $target
        $finalRules=@($finalAcl.GetAccessRules($true,$true,[System.Security.Principal.SecurityIdentifier]))
        if(!$finalAcl.AreAccessRulesProtected -or $finalRules.Count -ne $allowed.Count -or @($finalRules | Where-Object {$_.IsInherited -or $_.IdentityReference.Value -notin $allowed}).Count -ne 0) {
            throw 'Could not verify restrictive final Build Studio override ACL.'
        }
    } finally {
        if(Test-Path -LiteralPath $temp){Remove-Item -LiteralPath $temp -Force}
        if(Test-Path -LiteralPath $backup){Remove-Item -LiteralPath $backup -Force}
    }
}

# Dot-sourcing exposes only pure staging helpers for isolated tests.
if ($MyInvocation.InvocationName -eq '.') { return }
if ($env:COMPUTERNAME -cne 'JD-OPTIPLEX' -or $env:RUNNER_NAME -cne 'Runner-Toolsbot' -or
    $env:GITHUB_REPOSITORY -cne 'TmRxJD/The-Tower-Tools-Discord-Bot' -or $env:GITHUB_REF -cne 'refs/heads/main') {
    throw 'Production config staging requires the approved normal ToolsBot runner.'
}
$root = (Get-Location).Path
if ($root.Replace('\','/') -ine 'C:/bots/TowerTools/The-Tower-Tools-Discord-Bot') { throw 'Unexpected production checkout.' }
node scripts/runner-policy.mjs
if ($LASTEXITCODE -ne 0) { throw 'Runner verification failed.' }
$base = @{}
foreach($line in Get-Content -LiteralPath (Join-Path $root '.env.prod')) {
    if($line -match '^([A-Za-z_][A-Za-z0-9_]*)=(.*)$') {
        $base[$Matches[1]]=$Matches[2].Trim().Trim('"').Trim("'")
    }
}
$values = @{}
Get-ChildItem Env: | Where-Object Name -like 'BUILD_STUDIO_*' | ForEach-Object { $values[$_.Name]=$_.Value }
$pinnedSdk = (Get-Content -LiteralPath (Join-Path $root 'package.json') -Raw | ConvertFrom-Json).dependencies.thetowersdk
$installedSdk = (Get-Content -LiteralPath (Join-Path $root 'node_modules/thetowersdk/package.json') -Raw | ConvertFrom-Json).version
if ($pinnedSdk -cne $installedSdk) { throw 'Installed SDK does not match the exact production pin.' }
$text = New-BuildStudioProductionText -Values $values -Base $base -Root $root -SdkVersion $installedSdk
Write-BuildStudioProtectedOverride -Root $root -Text $text
Write-Output 'Approved Build Studio feature-only production override staged securely; existing base config unchanged.'
