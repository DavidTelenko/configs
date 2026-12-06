# Hides or restores the Windows Volume OSD (replicates HideVolumeOSD).
# Minimizing the OSD host window with SW_MINIMIZE keeps it hidden across
# subsequent volume changes without requiring a background process.

[CmdletBinding(DefaultParameterSetName = 'Hide')]
param(
    [Parameter(ParameterSetName = 'Hide')]
    [switch]$Hide,

    [Parameter(ParameterSetName = 'Show')]
    [switch]$Show,

    [Parameter(ParameterSetName = 'Toggle')]
    [switch]$Toggle,

    [Parameter(ParameterSetName = 'Status')]
    [switch]$Status,

    [ValidateRange(1, 30)]
    [int]$Retries = 8
)

$ErrorActionPreference = 'Stop'

if (-not ('VolumeOsd' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class VolumeOsd
{
    [Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IAudioEndpointVolume
    {
        int f(); int g(); int h(); int i();
        int SetMasterVolumeLevelScalar(float fLevel, Guid pguidEventContext);
        int j();
        int GetMasterVolumeLevelScalar(out float pfLevel);
        int k(); int l(); int m(); int n();
        int SetMute([MarshalAs(UnmanagedType.Bool)] bool bMute, Guid pguidEventContext);
        int GetMute(out bool pbMute);
    }

    [Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IMMDevice
    {
        int Activate(ref Guid id, int clsCtx, int activationParams, out IAudioEndpointVolume aev);
    }

    [Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IMMDeviceEnumerator
    {
        int f();
        int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice endpoint);
    }

    [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
    private class MMDeviceEnumeratorComObject { }

    private const byte VK_VOLUME_DOWN = 0xAE;
    private const byte VK_VOLUME_UP = 0xAF;
    private const uint KEYEVENTF_KEYUP = 0x0002;

    public const int SW_HIDE = 0;
    public const int SW_MINIMIZE = 6;
    public const int SW_RESTORE = 9;

    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr FindWindowEx(IntPtr hwndParent, IntPtr hwndChildAfter, string lpszClass, string lpszWindow);

    [DllImport("user32.dll")]
    public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

    [DllImport("user32.dll")]
    public static extern bool IsWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern bool IsIconic(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);

    public static IntPtr FindWindow(bool isWin11)
    {
        string outerClass = isWin11 ? "XamlExplorerHostIslandWindow" : "NativeHWNDHost";
        string outerName = "";
        string innerClass = isWin11 ? "Windows.UI.Composition.DesktopWindowContentBridge" : "DirectUIHWND";
        string innerName = isWin11 ? "DesktopWindowXamlSource" : "";

        IntPtr hWnd = IntPtr.Zero;
        while ((hWnd = FindWindowEx(IntPtr.Zero, hWnd, outerClass, outerName)) != IntPtr.Zero)
        {
            if (FindWindowEx(hWnd, IntPtr.Zero, innerClass, innerName) != IntPtr.Zero)
            {
                return hWnd;
            }
        }
        return IntPtr.Zero;
    }

    private static IAudioEndpointVolume GetEndpointVolume()
    {
        var enumerator = (IMMDeviceEnumerator)new MMDeviceEnumeratorComObject();
        IMMDevice device;
        Marshal.ThrowExceptionForHR(enumerator.GetDefaultAudioEndpoint(/*eRender*/ 0, /*eMultimedia*/ 1, out device));
        var iid = typeof(IAudioEndpointVolume).GUID;
        IAudioEndpointVolume volume;
        Marshal.ThrowExceptionForHR(device.Activate(ref iid, /*CLSCTX_ALL*/ 23, 0, out volume));
        return volume;
    }

    public static bool TryGetAudioState(out float volume, out bool muted)
    {
        volume = -1f;
        muted = false;
        try
        {
            var epv = GetEndpointVolume();
            Marshal.ThrowExceptionForHR(epv.GetMasterVolumeLevelScalar(out volume));
            Marshal.ThrowExceptionForHR(epv.GetMute(out muted));
            return true;
        }
        catch
        {
            return false;
        }
    }

    public static void TryRestoreAudioState(float savedVolume, bool savedMuted)
    {
        try
        {
            var epv = GetEndpointVolume();
            float currentVolume;
            bool currentMuted;
            if (savedVolume >= 0f && savedVolume <= 1f &&
                epv.GetMasterVolumeLevelScalar(out currentVolume) == 0 &&
                Math.Abs(currentVolume - savedVolume) > 0.001f)
            {
                epv.SetMasterVolumeLevelScalar(savedVolume, Guid.Empty);
            }
            if (epv.GetMute(out currentMuted) == 0 && currentMuted != savedMuted)
            {
                epv.SetMute(savedMuted, Guid.Empty);
            }
        }
        catch
        {
        }
    }

    private static void TapKey(byte vk)
    {
        keybd_event(vk, 0, 0, UIntPtr.Zero);
        keybd_event(vk, 0, KEYEVENTF_KEYUP, UIntPtr.Zero);
    }

    public static void TriggerOsd(bool hasAudio, float volume)
    {
        if (hasAudio && volume >= 0.99f)
        {
            TapKey(VK_VOLUME_UP);
        }
        else if (hasAudio && volume <= 0.01f)
        {
            TapKey(VK_VOLUME_DOWN);
        }
        else
        {
            TapKey(VK_VOLUME_UP);
            TapKey(VK_VOLUME_DOWN);
        }
    }
}
'@
}

$build = try {
    [int](Get-ItemPropertyValue 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion' 'CurrentBuildNumber')
} catch {
    [Environment]::OSVersion.Version.Build
}
$isWin11 = $build -ge 22000

function Find-OrSpawnOsdWindow {
    $hwnd = [VolumeOsd]::FindWindow($isWin11)
    if ($hwnd -ne [IntPtr]::Zero) {
        return $hwnd
    }

    $savedVol = -1.0
    $savedMuted = $false
    $hasAudio = [VolumeOsd]::TryGetAudioState([ref]$savedVol, [ref]$savedMuted)

    for ($attempt = 1; $attempt -le $Retries; $attempt++) {
        try {
            [VolumeOsd]::TriggerOsd($hasAudio, $savedVol)

            for ($poll = 0; $poll -lt 20; $poll++) {
                Start-Sleep -Milliseconds 50
                $hwnd = [VolumeOsd]::FindWindow($isWin11)
                if ($hwnd -ne [IntPtr]::Zero) {
                    return $hwnd
                }
            }
        } finally {
            if ($hasAudio) {
                [VolumeOsd]::TryRestoreAudioState($savedVol, $savedMuted)
            }
        }

        if ($attempt -lt $Retries) {
            Start-Sleep -Milliseconds ([Math]::Min(500 * $attempt, 2000))
        }
    }

    return [IntPtr]::Zero
}

function Hide-VolumeOsd {
    $hwnd = Find-OrSpawnOsdWindow
    if ($hwnd -eq [IntPtr]::Zero) {
        [Console]::Error.WriteLine('Volume OSD window could not be found.')
        exit 1
    }

    [void][VolumeOsd]::ShowWindow($hwnd, [VolumeOsd]::SW_MINIMIZE)

    # Guard against a brief race with Explorer's initial show animation
    if (-not [VolumeOsd]::IsIconic($hwnd)) {
        Start-Sleep -Milliseconds 50
        if ([VolumeOsd]::IsWindow($hwnd)) {
            [void][VolumeOsd]::ShowWindow($hwnd, [VolumeOsd]::SW_MINIMIZE)
        }
    }
}

function Show-VolumeOsd {
    $hwnd = [VolumeOsd]::FindWindow($isWin11)
    if ($hwnd -ne [IntPtr]::Zero -and [VolumeOsd]::IsIconic($hwnd)) {
        [void][VolumeOsd]::ShowWindow($hwnd, [VolumeOsd]::SW_RESTORE)
        [void][VolumeOsd]::ShowWindow($hwnd, [VolumeOsd]::SW_HIDE)
    }
}

switch ($PSCmdlet.ParameterSetName) {
    'Status' {
        $hwnd = [VolumeOsd]::FindWindow($isWin11)
        if ($hwnd -ne [IntPtr]::Zero -and [VolumeOsd]::IsIconic($hwnd)) {
            Write-Output 'hidden'
            exit 0
        }
        Write-Output 'visible'
        exit 1
    }
    'Show' {
        Show-VolumeOsd
    }
    'Toggle' {
        $hwnd = [VolumeOsd]::FindWindow($isWin11)
        if ($hwnd -ne [IntPtr]::Zero -and [VolumeOsd]::IsIconic($hwnd)) {
            Show-VolumeOsd
        } else {
            Hide-VolumeOsd
        }
    }
    default {
        Hide-VolumeOsd
    }
}

exit 0
