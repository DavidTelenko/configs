# Native Windows Toast notification wrapper compatible with notify-send flags.
# Resolves named SVG icons from ~/.configs/platform/.resources/icons/<name>.svg and
# rasterizes them into %LOCALAPPDATA%\notify-icons (outside the configs repo).

$ErrorActionPreference = 'Stop'

function Show-Usage {
    @"
Usage:
  notify [OPTIONS] <summary> [body]

Options:
  -i, --icon <name|path>      Icon name (resolved from platform/.resources/icons/*.svg) or path
  -a, --app-name <name>       Accepted for compatibility
  -u, --urgency <level>       Accepted for compatibility (low, normal, critical)
  -t, --expire-time <ms>      Accepted for compatibility
  -h, --help                  Show this help message
"@
}

function Get-IconsDir {
    $self = $PSCommandPath
    $item = Get-Item -LiteralPath $self -ErrorAction SilentlyContinue
    if ($item -and $item.Target) {
        $target = if ($item.Target -is [array]) { $item.Target[0] } else { $item.Target }
        if ([System.IO.Path]::IsPathRooted($target)) {
            $self = $target
        } else {
            $self = Join-Path (Split-Path -Parent $self) $target
        }
    }
    $platformDir = Split-Path -Parent (Split-Path -Parent (Split-Path -Parent (Split-Path -Parent $self)))
    $candidate = Join-Path $platformDir '.resources\icons'
    if (Test-Path -LiteralPath $candidate) {
        return $candidate
    }
    return Join-Path $HOME '.configs\platform\.resources\icons'
}

function Find-Edge {
    $candidates = @(
        (Join-Path ${env:ProgramFiles(x86)} 'Microsoft\Edge\Application\msedge.exe'),
        (Join-Path $env:ProgramFiles 'Microsoft\Edge\Application\msedge.exe')
    )
    foreach ($path in $candidates) {
        if ($path -and (Test-Path -LiteralPath $path)) {
            return $path
        }
    }
    $cmd = Get-Command msedge -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    return $null
}

function Resolve-IconPng {
    param([string]$Icon, [string]$IconsDir)
    if ([string]::IsNullOrWhiteSpace($Icon)) { return $null }

    $svgCandidate = Join-Path $IconsDir ($Icon.ToLowerInvariant() + '.svg')
    $source = $null
    if (Test-Path -LiteralPath $svgCandidate) {
        $source = $svgCandidate
    } elseif (Test-Path -LiteralPath $Icon) {
        $source = (Resolve-Path -LiteralPath $Icon).Path
    } else {
        return $null
    }

    if ([System.IO.Path]::GetExtension($source).ToLowerInvariant() -ne '.svg') {
        return $source
    }

    $cacheDir = Join-Path $env:LOCALAPPDATA 'notify-icons'
    New-Item -ItemType Directory -Force -Path $cacheDir | Out-Null
    $stem = [System.IO.Path]::GetFileNameWithoutExtension($source)
    $png = Join-Path $cacheDir ($stem + '.png')

    $needsRender = -not (Test-Path -LiteralPath $png) -or
        ((Get-Item -LiteralPath $source).LastWriteTimeUtc -gt (Get-Item -LiteralPath $png).LastWriteTimeUtc)

    if ($needsRender) {
        $rsvg = Get-Command rsvg-convert -ErrorAction SilentlyContinue
        if ($rsvg) {
            & $rsvg.Source -w 128 -h 128 $source -o $png 2>$null
        } else {
            $edge = Find-Edge
            if ($edge) {
                $uri = ([System.Uri]$source).AbsoluteUri
                & $edge --headless --disable-gpu --hide-scrollbars `
                    --default-background-color=00000000 --window-size=128,128 `
                    "--screenshot=$png" $uri 2>$null | Out-Null
            }
        }
    }

    if (Test-Path -LiteralPath $png) { return $png }
    return $null
}

$icon = ''
$positional = [System.Collections.Generic.List[string]]::new()
$i = 0
while ($i -lt $args.Count) {
    $arg = [string]$args[$i]
    switch -Wildcard ($arg) {
        '-i' { $icon = [string]$args[++$i] }
        '--icon' { $icon = [string]$args[++$i] }
        '--icon=*' { $icon = $arg.Substring(7) }
        '-a' { $i++ }
        '--app-name' { $i++ }
        '--app-name=*' { }
        '-u' { $i++ }
        '--urgency' { $i++ }
        '--urgency=*' { }
        '-t' { $i++ }
        '--expire-time' { $i++ }
        '--expire-time=*' { }
        '-c' { $i++ }
        '--category' { $i++ }
        '--category=*' { }
        '-h' { $i++ }
        '--hint' { $i++ }
        '--hint=*' { }
        '--help' { Show-Usage; exit 0 }
        '--' {
            for ($j = $i + 1; $j -lt $args.Count; $j++) {
                $positional.Add([string]$args[$j])
            }
            $i = $args.Count
        }
        default {
            if ($arg.StartsWith('-')) {
                # Ignore unknown notify-send flags for compatibility
            } else {
                $positional.Add($arg)
            }
        }
    }
    $i++
}

if ($positional.Count -eq 0) {
    Show-Usage
    exit 1
}

$summary = [System.Security.SecurityElement]::Escape($positional[0])
$body = if ($positional.Count -gt 1) { [System.Security.SecurityElement]::Escape($positional[1]) } else { '' }

$iconsDir = Get-IconsDir
$iconPng = Resolve-IconPng -Icon $icon -IconsDir $iconsDir

$imageXml = ''
if ($iconPng) {
    $iconUri = [System.Security.SecurityElement]::Escape(([System.Uri]$iconPng).AbsoluteUri)
    $imageXml = "<image placement=`"appLogoOverride`" src=`"$iconUri`"/>"
}

$bodyXml = if ($body) { "<text>$body</text>" } else { '' }
$toastXmlString = @"
<toast>
  <visual>
    <binding template="ToastGeneric">
      $imageXml
      <text>$summary</text>
      $bodyXml
    </binding>
  </visual>
</toast>
"@

[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null

$xmlDoc = [Windows.Data.Xml.Dom.XmlDocument]::new()
$xmlDoc.LoadXml($toastXmlString)

$toast = [Windows.UI.Notifications.ToastNotification]::new($xmlDoc)
$appId = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe'
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($appId).Show($toast)
