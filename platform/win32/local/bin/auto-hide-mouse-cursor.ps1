# Automatically hides the Windows mouse cursor after a period of inactivity
# and restores it immediately on mouse movement, clicks, or scroll input.

[CmdletBinding(DefaultParameterSetName = 'Run')]
param(
    [Parameter(ParameterSetName = 'Run')]
    [switch]$Run,

    [Parameter(ParameterSetName = 'Start')]
    [switch]$Start,

    [Parameter(ParameterSetName = 'Stop')]
    [switch]$Stop,

    [Parameter(ParameterSetName = 'Status')]
    [switch]$Status,

    [Parameter(ParameterSetName = 'Restore')]
    [switch]$Restore,

    [ValidateRange(0.1, 3600)]
    [double]$TimeoutSeconds = 2
)

$ErrorActionPreference = 'Stop'

if (-not ('MouseCursorAutoHide' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Threading;

public static class MouseCursorAutoHide
{
    public const string WindowClassName = "AutoHideMouseCursorHostWindow";
    private const string MutexName = "Local\\AutoHideMouseCursorHost";

    private const uint WM_DESTROY = 0x0002;
    private const uint WM_CLOSE = 0x0010;
    private const uint WM_ENDSESSION = 0x0016;
    private const uint WM_INPUT = 0x00FF;
    private const uint WM_TIMER = 0x0113;

    private const uint RIM_TYPEMOUSE = 0;
    private const uint RID_INPUT = 0x10000003;
    private const uint RIDEV_INPUTSINK = 0x00000100;
    private const ushort HID_USAGE_PAGE_GENERIC = 0x01;
    private const ushort HID_USAGE_GENERIC_MOUSE = 0x02;

    private const uint SPI_SETCURSORS = 0x0057;

    private const int VK_LBUTTON = 0x01;
    private const int VK_RBUTTON = 0x02;
    private const int VK_MBUTTON = 0x04;
    private const int VK_XBUTTON1 = 0x05;
    private const int VK_XBUTTON2 = 0x06;

    private static readonly IntPtr TIMER_ID = new IntPtr(1);

    private static readonly uint[] StandardCursorIds = new uint[]
    {
        32512, // OCR_NORMAL
        32513, // OCR_IBEAM
        32514, // OCR_WAIT
        32515, // OCR_CROSS
        32516, // OCR_UP
        32642, // OCR_SIZENWSE
        32643, // OCR_SIZENESW
        32644, // OCR_SIZEWE
        32645, // OCR_SIZENS
        32646, // OCR_SIZEALL
        32648, // OCR_NO
        32649, // OCR_HAND
        32650, // OCR_APPSTARTING
        32651, // OCR_HELP
        32671, // OCR_PIN
        32672  // OCR_PERSON
    };

    private static readonly byte[] BlankAndMask = CreateMask(0xFF);
    private static readonly byte[] BlankXorMask = CreateMask(0x00);

    private static byte[] CreateMask(byte fill)
    {
        byte[] mask = new byte[128]; // 32x32 monochrome = 128 bytes
        if (fill != 0)
        {
            for (int i = 0; i < mask.Length; i++)
            {
                mask[i] = fill;
            }
        }
        return mask;
    }

    private delegate IntPtr WndProcDelegate(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);
    private static readonly WndProcDelegate ActiveWndProc = WndProc;

    private static IntPtr hostHwnd = IntPtr.Zero;
    private static ulong timeoutMs = 2000;
    private static ulong lastActivityTick = 0;
    private static POINT lastCursorPos;
    private static bool isHidden = false;

    [StructLayout(LayoutKind.Sequential)]
    private struct POINT
    {
        public int X;
        public int Y;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct MSG
    {
        public IntPtr hwnd;
        public uint message;
        public IntPtr wParam;
        public IntPtr lParam;
        public uint time;
        public POINT pt;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct WNDCLASSEX
    {
        public uint cbSize;
        public uint style;
        public WndProcDelegate lpfnWndProc;
        public int cbClsExtra;
        public int cbWndExtra;
        public IntPtr hInstance;
        public IntPtr hIcon;
        public IntPtr hCursor;
        public IntPtr hbrBackground;
        public string lpszMenuName;
        public string lpszClassName;
        public IntPtr hIconSm;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct RAWINPUTDEVICE
    {
        public ushort usUsagePage;
        public ushort usUsage;
        public uint dwFlags;
        public IntPtr hwndTarget;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct RAWINPUTHEADER
    {
        public uint dwType;
        public uint dwSize;
        public IntPtr hDevice;
        public IntPtr wParam;
    }

    [StructLayout(LayoutKind.Explicit)]
    private struct RAWMOUSE
    {
        [FieldOffset(0)] public ushort usFlags;
        [FieldOffset(4)] public uint ulButtons;
        [FieldOffset(4)] public ushort usButtonFlags;
        [FieldOffset(6)] public ushort usButtonData;
        [FieldOffset(8)] public uint ulRawButtons;
        [FieldOffset(12)] public int lLastX;
        [FieldOffset(16)] public int lLastY;
        [FieldOffset(20)] public uint ulExtraInformation;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct RAWINPUT
    {
        public RAWINPUTHEADER header;
        public RAWMOUSE mouse;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr GetModuleHandle(string lpModuleName);

    [DllImport("kernel32.dll")]
    private static extern ulong GetTickCount64();

    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern ushort RegisterClassEx(ref WNDCLASSEX lpwcx);

    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool UnregisterClass(string lpClassName, IntPtr hInstance);

    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr CreateWindowEx(
        uint dwExStyle,
        string lpClassName,
        string lpWindowName,
        uint dwStyle,
        int x, int y, int nWidth, int nHeight,
        IntPtr hWndParent,
        IntPtr hMenu,
        IntPtr hInstance,
        IntPtr lpParam);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool DestroyWindow(IntPtr hWnd);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr DefWindowProc(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetMessage(out MSG lpMsg, IntPtr hWnd, uint wMsgFilterMin, uint wMsgFilterMax);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr DispatchMessage(ref MSG lpMsg);

    [DllImport("user32.dll")]
    private static extern void PostQuitMessage(int nExitCode);

    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern IntPtr FindWindow(string lpClassName, string lpWindowName);

    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool PostMessage(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern IntPtr SetTimer(IntPtr hWnd, IntPtr nIDEvent, uint uElapse, IntPtr lpTimerFunc);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool KillTimer(IntPtr hWnd, IntPtr uIDEvent);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool RegisterRawInputDevices(RAWINPUTDEVICE[] pRawInputDevices, uint uiNumDevices, uint cbSize);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern uint GetRawInputData(IntPtr hRawInput, uint uiCommand, out RAWINPUT pData, ref uint pcbSize, uint cbSizeHeader);

    [DllImport("user32.dll")]
    private static extern bool GetCursorPos(out POINT lpPoint);

    [DllImport("user32.dll")]
    private static extern short GetAsyncKeyState(int vKey);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern IntPtr CreateCursor(IntPtr hInst, int xHotSpot, int yHotSpot, int nWidth, int nHeight, byte[] pvANDPlane, byte[] pvXORPlane);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool DestroyCursor(IntPtr hCursor);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool SetSystemCursor(IntPtr hcur, uint id);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool SystemParametersInfo(uint uiAction, uint uiParam, IntPtr pvParam, uint fWinIni);

    private static bool IsAnyMouseButtonPressed()
    {
        return (GetAsyncKeyState(VK_LBUTTON) & 0x8000) != 0
            || (GetAsyncKeyState(VK_RBUTTON) & 0x8000) != 0
            || (GetAsyncKeyState(VK_MBUTTON) & 0x8000) != 0
            || (GetAsyncKeyState(VK_XBUTTON1) & 0x8000) != 0
            || (GetAsyncKeyState(VK_XBUTTON2) & 0x8000) != 0;
    }

    private static void HideCursors()
    {
        if (isHidden)
        {
            return;
        }

        for (int i = 0; i < StandardCursorIds.Length; i++)
        {
            IntPtr blank = CreateCursor(IntPtr.Zero, 0, 0, 32, 32, BlankAndMask, BlankXorMask);
            if (blank != IntPtr.Zero)
            {
                if (!SetSystemCursor(blank, StandardCursorIds[i]))
                {
                    DestroyCursor(blank);
                }
            }
        }

        isHidden = true;
    }

    public static void RestoreCursors()
    {
        SystemParametersInfo(SPI_SETCURSORS, 0, IntPtr.Zero, 0);
        isHidden = false;
    }

    private static void OnMouseActivity(IntPtr hWnd)
    {
        lastActivityTick = GetTickCount64();
        GetCursorPos(out lastCursorPos);

        if (isHidden)
        {
            RestoreCursors();
            SetTimer(hWnd, TIMER_ID, (uint)timeoutMs, IntPtr.Zero);
        }
    }

    private static void OnTimer(IntPtr hWnd)
    {
        POINT currentPos;
        if (GetCursorPos(out currentPos) && (currentPos.X != lastCursorPos.X || currentPos.Y != lastCursorPos.Y))
        {
            lastCursorPos = currentPos;
            lastActivityTick = GetTickCount64();
        }
        else if (IsAnyMouseButtonPressed())
        {
            lastActivityTick = GetTickCount64();
        }

        ulong now = GetTickCount64();
        ulong elapsed = now >= lastActivityTick ? (now - lastActivityTick) : 0;

        if (elapsed >= timeoutMs)
        {
            KillTimer(hWnd, TIMER_ID);
            HideCursors();
        }
        else
        {
            ulong remaining = timeoutMs - elapsed;
            uint nextDelay = remaining < 50 ? 50u : (remaining > uint.MaxValue ? uint.MaxValue : (uint)remaining);
            SetTimer(hWnd, TIMER_ID, nextDelay, IntPtr.Zero);
        }
    }

    private static IntPtr WndProc(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam)
    {
        switch (msg)
        {
            case WM_INPUT:
            {
                RAWINPUT raw;
                uint size = (uint)Marshal.SizeOf(typeof(RAWINPUT));
                uint headerSize = (uint)Marshal.SizeOf(typeof(RAWINPUTHEADER));
                uint bytes = GetRawInputData(lParam, RID_INPUT, out raw, ref size, headerSize);
                if (bytes != uint.MaxValue && raw.header.dwType == RIM_TYPEMOUSE)
                {
                    if (raw.mouse.lLastX != 0 || raw.mouse.lLastY != 0 || raw.mouse.usButtonFlags != 0)
                    {
                        OnMouseActivity(hWnd);
                    }
                }
                return IntPtr.Zero;
            }
            case WM_TIMER:
            {
                if (wParam == TIMER_ID)
                {
                    OnTimer(hWnd);
                }
                return IntPtr.Zero;
            }
            case WM_ENDSESSION:
            {
                if (wParam != IntPtr.Zero && isHidden)
                {
                    RestoreCursors();
                }
                return IntPtr.Zero;
            }
            case WM_CLOSE:
            {
                DestroyWindow(hWnd);
                return IntPtr.Zero;
            }
            case WM_DESTROY:
            {
                KillTimer(hWnd, TIMER_ID);
                if (isHidden)
                {
                    RestoreCursors();
                }
                PostQuitMessage(0);
                return IntPtr.Zero;
            }
        }

        return DefWindowProc(hWnd, msg, wParam, lParam);
    }

    public static bool IsRunning()
    {
        return FindWindow(WindowClassName, null) != IntPtr.Zero;
    }

    public static bool StopRunning()
    {
        IntPtr hWnd = FindWindow(WindowClassName, null);
        if (hWnd == IntPtr.Zero)
        {
            return false;
        }
        return PostMessage(hWnd, WM_CLOSE, IntPtr.Zero, IntPtr.Zero);
    }

    public static void Run(double seconds)
    {
        bool createdNew;
        using (var mutex = new Mutex(true, MutexName, out createdNew))
        {
            if (!createdNew)
            {
                return;
            }

            timeoutMs = (ulong)Math.Max(100.0, Math.Round(seconds * 1000.0));
            lastActivityTick = GetTickCount64();
            GetCursorPos(out lastCursorPos);
            isHidden = false;

            IntPtr hInstance = GetModuleHandle(null);
            WNDCLASSEX wc = new WNDCLASSEX();
            wc.cbSize = (uint)Marshal.SizeOf(typeof(WNDCLASSEX));
            wc.lpfnWndProc = ActiveWndProc;
            wc.hInstance = hInstance;
            wc.lpszClassName = WindowClassName;

            ushort atom = RegisterClassEx(ref wc);
            if (atom == 0)
            {
                int err = Marshal.GetLastWin32Error();
                if (err != 1410) // ERROR_CLASS_ALREADY_EXISTS
                {
                    throw new Win32Exception(err);
                }
            }

            ConsoleCancelEventHandler cancelHandler = delegate(object sender, ConsoleCancelEventArgs e)
            {
                e.Cancel = true;
                if (hostHwnd != IntPtr.Zero)
                {
                    PostMessage(hostHwnd, WM_CLOSE, IntPtr.Zero, IntPtr.Zero);
                }
            };
            EventHandler exitHandler = delegate(object sender, EventArgs e)
            {
                if (isHidden)
                {
                    RestoreCursors();
                }
            };

            Console.CancelKeyPress += cancelHandler;
            AppDomain.CurrentDomain.ProcessExit += exitHandler;

            try
            {
                hostHwnd = CreateWindowEx(
                    0,
                    WindowClassName,
                    WindowClassName,
                    0,
                    0, 0, 0, 0,
                    IntPtr.Zero,
                    IntPtr.Zero,
                    hInstance,
                    IntPtr.Zero);

                if (hostHwnd == IntPtr.Zero)
                {
                    throw new Win32Exception(Marshal.GetLastWin32Error());
                }

                RAWINPUTDEVICE[] devices = new RAWINPUTDEVICE[1];
                devices[0].usUsagePage = HID_USAGE_PAGE_GENERIC;
                devices[0].usUsage = HID_USAGE_GENERIC_MOUSE;
                devices[0].dwFlags = RIDEV_INPUTSINK;
                devices[0].hwndTarget = hostHwnd;

                if (!RegisterRawInputDevices(devices, 1, (uint)Marshal.SizeOf(typeof(RAWINPUTDEVICE))))
                {
                    throw new Win32Exception(Marshal.GetLastWin32Error());
                }

                uint initialDelay = timeoutMs > uint.MaxValue ? uint.MaxValue : (uint)timeoutMs;
                SetTimer(hostHwnd, TIMER_ID, initialDelay, IntPtr.Zero);

                MSG msg;
                while (GetMessage(out msg, IntPtr.Zero, 0, 0) > 0)
                {
                    DispatchMessage(ref msg);
                }
            }
            finally
            {
                Console.CancelKeyPress -= cancelHandler;
                AppDomain.CurrentDomain.ProcessExit -= exitHandler;
                if (isHidden)
                {
                    RestoreCursors();
                }
                hostHwnd = IntPtr.Zero;
                UnregisterClass(WindowClassName, hInstance);
            }
        }
    }
}
'@
}

switch ($PSCmdlet.ParameterSetName) {
    'Status' {
        if ([MouseCursorAutoHide]::IsRunning()) {
            Write-Output 'running'
            exit 0
        }
        Write-Output 'stopped'
        exit 1
    }
    'Restore' {
        [MouseCursorAutoHide]::RestoreCursors()
    }
    'Stop' {
        if ([MouseCursorAutoHide]::StopRunning()) {
            for ($i = 0; $i -lt 30; $i++) {
                Start-Sleep -Milliseconds 50
                if (-not [MouseCursorAutoHide]::IsRunning()) {
                    break
                }
            }
        }
        [MouseCursorAutoHide]::RestoreCursors()
    }
    'Start' {
        if (-not [MouseCursorAutoHide]::IsRunning()) {
            $scriptPath = $PSCommandPath
            $argList = @(
                '--headless',
                'powershell.exe',
                '-NoProfile',
                '-NonInteractive',
                '-ExecutionPolicy', 'Bypass',
                '-File', $scriptPath,
                '-Run',
                '-TimeoutSeconds', $TimeoutSeconds
            )
            Start-Process -FilePath 'C:\Windows\System32\conhost.exe' -ArgumentList $argList | Out-Null

            for ($i = 0; $i -lt 40; $i++) {
                Start-Sleep -Milliseconds 100
                if ([MouseCursorAutoHide]::IsRunning()) {
                    break
                }
            }

            if (-not [MouseCursorAutoHide]::IsRunning()) {
                [Console]::Error.WriteLine('Auto-hide mouse cursor daemon failed to start.')
                exit 1
            }
        }
    }
    default {
        [MouseCursorAutoHide]::Run($TimeoutSeconds)
    }
}

exit 0
