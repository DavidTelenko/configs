# Hides, restores, or toggles the Windows taskbar by adjusting its layered
# window opacity via user32.dll (replaces the previous nircmd-based script).

[CmdletBinding(DefaultParameterSetName = 'Toggle')]
param(
    [Parameter(ParameterSetName = 'Toggle')]
    [switch]$Toggle,

    [Parameter(ParameterSetName = 'Hide')]
    [switch]$Hide,

    [Parameter(ParameterSetName = 'Show')]
    [switch]$Show,

    [Parameter(ParameterSetName = 'Status')]
    [switch]$Status
)

$ErrorActionPreference = 'Stop'

if (-not ('TaskbarOpacity' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Runtime.InteropServices;

public static class TaskbarOpacity
{
    private const int GWL_EXSTYLE = -20;
    private const long WS_EX_LAYERED = 0x00080000L;
    private const uint LWA_ALPHA = 0x00000002u;

    [DllImport("kernel32.dll")]
    private static extern void SetLastError(uint dwErrCode);

    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr FindWindowEx(IntPtr hwndParent, IntPtr hwndChildAfter, string lpszClass, string lpszWindow);

    [DllImport("user32.dll", EntryPoint = "GetWindowLong", SetLastError = true)]
    private static extern IntPtr GetWindowLong32(IntPtr hWnd, int nIndex);

    [DllImport("user32.dll", EntryPoint = "GetWindowLongPtr", SetLastError = true)]
    private static extern IntPtr GetWindowLongPtr64(IntPtr hWnd, int nIndex);

    [DllImport("user32.dll", EntryPoint = "SetWindowLong", SetLastError = true)]
    private static extern IntPtr SetWindowLong32(IntPtr hWnd, int nIndex, IntPtr dwNewLong);

    [DllImport("user32.dll", EntryPoint = "SetWindowLongPtr", SetLastError = true)]
    private static extern IntPtr SetWindowLongPtr64(IntPtr hWnd, int nIndex, IntPtr dwNewLong);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool SetLayeredWindowAttributes(IntPtr hWnd, uint crKey, byte bAlpha, uint dwFlags);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool GetLayeredWindowAttributes(IntPtr hWnd, out uint pcrKey, out byte pbAlpha, out uint pdwFlags);

    private static long GetWindowLongPtr(IntPtr hWnd, int nIndex)
    {
        return IntPtr.Size == 8
            ? GetWindowLongPtr64(hWnd, nIndex).ToInt64()
            : GetWindowLong32(hWnd, nIndex).ToInt64();
    }

    private static void SetWindowLongPtr(IntPtr hWnd, int nIndex, long dwNewLong)
    {
        // SetWindowLongPtr returns 0 on error, or if the previous value was 0.
        // Clear last error beforehand so we only throw on an actual Win32 failure.
        SetLastError(0);
        IntPtr prev = IntPtr.Size == 8
            ? SetWindowLongPtr64(hWnd, nIndex, new IntPtr(dwNewLong))
            : SetWindowLong32(hWnd, nIndex, new IntPtr(dwNewLong));

        if (prev == IntPtr.Zero)
        {
            int err = Marshal.GetLastWin32Error();
            if (err != 0)
            {
                throw new Win32Exception(err);
            }
        }
    }

    public static IntPtr[] FindTaskbarWindows()
    {
        var handles = new List<IntPtr>();
        foreach (string className in new[] { "Shell_TrayWnd", "Shell_SecondaryTrayWnd" })
        {
            IntPtr hWnd = IntPtr.Zero;
            while ((hWnd = FindWindowEx(IntPtr.Zero, hWnd, className, null)) != IntPtr.Zero)
            {
                handles.Add(hWnd);
            }
        }
        return handles.ToArray();
    }

    public static bool IsHidden(IntPtr hWnd)
    {
        long exStyle = GetWindowLongPtr(hWnd, GWL_EXSTYLE);
        if ((exStyle & WS_EX_LAYERED) == 0)
        {
            return false;
        }

        uint crKey;
        byte alpha;
        uint flags;
        if (!GetLayeredWindowAttributes(hWnd, out crKey, out alpha, out flags))
        {
            return false;
        }

        return (flags & LWA_ALPHA) != 0 && alpha == 0;
    }

    public static void SetOpacity(IntPtr hWnd, byte alpha)
    {
        long exStyle = GetWindowLongPtr(hWnd, GWL_EXSTYLE);
        bool isLayered = (exStyle & WS_EX_LAYERED) != 0;

        if (!isLayered)
        {
            if (alpha == 255)
            {
                return;
            }
            SetWindowLongPtr(hWnd, GWL_EXSTYLE, exStyle | WS_EX_LAYERED);
        }

        if (!SetLayeredWindowAttributes(hWnd, 0, alpha, LWA_ALPHA))
        {
            throw new Win32Exception(Marshal.GetLastWin32Error());
        }
    }
}
'@
}

function Get-TaskbarWindows {
    $handles = [TaskbarOpacity]::FindTaskbarWindows()
    if ($handles.Length -eq 0) {
        [Console]::Error.WriteLine('Taskbar window could not be found.')
        exit 1
    }
    return ,$handles
}

function Test-TaskbarHidden {
    param([IntPtr[]]$Handles)
    foreach ($hwnd in $Handles) {
        if (-not [TaskbarOpacity]::IsHidden($hwnd)) {
            return $false
        }
    }
    return $true
}

function Set-TaskbarOpacity {
    param(
        [IntPtr[]]$Handles,
        [byte]$Alpha
    )
    foreach ($hwnd in $Handles) {
        [TaskbarOpacity]::SetOpacity($hwnd, $Alpha)
    }
}

switch ($PSCmdlet.ParameterSetName) {
    'Status' {
        $handles = [TaskbarOpacity]::FindTaskbarWindows()
        if ($handles.Length -gt 0 -and (Test-TaskbarHidden $handles)) {
            Write-Output 'hidden'
            exit 0
        }
        Write-Output 'visible'
        exit 1
    }
    'Hide' {
        $handles = Get-TaskbarWindows
        Set-TaskbarOpacity $handles 0
    }
    'Show' {
        $handles = Get-TaskbarWindows
        Set-TaskbarOpacity $handles 255
    }
    default {
        $handles = Get-TaskbarWindows
        if (Test-TaskbarHidden $handles) {
            Set-TaskbarOpacity $handles 255
        } else {
            Set-TaskbarOpacity $handles 0
        }
    }
}

exit 0
