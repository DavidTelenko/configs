Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
[ComImport, Guid("87CE5498-68D6-44E5-9215-6DA47EF883D8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface ISimpleAudioVolume
{
    int SetMasterVolume(float fLevel, ref Guid pguidEventContext);
    int GetMasterVolume(out float pfLevel);
    int SetMute([MarshalAs(UnmanagedType.Bool)] bool bMute, ref Guid pguidEventContext);
    int GetMute([MarshalAs(UnmanagedType.Bool)] out bool pbMute);
}
[ComImport, Guid("BFB7FF88-7239-4FC9-8FA2-07C950BE9C6D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioSessionControl2
{
    // f(), g(), ... are unused IAudioSessionControl(2) COM method slots
    int f(); int g(); int h(); int i(); int j(); int k(); int l(); int m(); int n();
    int o(); int p();
    int GetProcessId(out uint pRetVal);
}
[ComImport, Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioSessionEnumerator
{
    int GetCount(out int SessionCount);
    int GetSession(int SessionCount, out IAudioSessionControl2 Session);
}
[ComImport, Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioSessionManager2
{
    int f(); int g(); // Unused
    int GetSessionEnumerator(out IAudioSessionEnumerator SessionEnum);
}
[ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDevice
{
    int Activate(ref Guid iid, int dwClsCtx, IntPtr pActivationParams, [MarshalAs(UnmanagedType.IUnknown)] out object ppInterface);
}
[ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDeviceEnumerator
{
    int f(); // Unused
    int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice endpoint);
}
[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumeratorComObject { }
public class AppAudio
{
    static List<ISimpleAudioVolume> Sessions(uint pid)
    {
        var enumerator = new MMDeviceEnumeratorComObject() as IMMDeviceEnumerator;
        IMMDevice dev = null;
        Marshal.ThrowExceptionForHR(enumerator.GetDefaultAudioEndpoint(/*eRender*/ 0, /*eMultimedia*/ 1, out dev));
        var iid = typeof(IAudioSessionManager2).GUID;
        object manager = null;
        Marshal.ThrowExceptionForHR(dev.Activate(ref iid, /*CLSCTX_ALL*/ 23, IntPtr.Zero, out manager));
        IAudioSessionEnumerator sessions = null;
        Marshal.ThrowExceptionForHR(((IAudioSessionManager2)manager).GetSessionEnumerator(out sessions));
        int count = 0;
        Marshal.ThrowExceptionForHR(sessions.GetCount(out count));
        var result = new List<ISimpleAudioVolume>();
        for (int index = 0; index < count; index++)
        {
            IAudioSessionControl2 session = null;
            Marshal.ThrowExceptionForHR(sessions.GetSession(index, out session));
            uint sessionPid = 0;
            session.GetProcessId(out sessionPid);
            if (sessionPid == pid) result.Add((ISimpleAudioVolume)session);
        }
        return result;
    }
    // Both return the number of affected audio sessions of the process
    public static int SetVolume(uint pid, float level)
    {
        var context = Guid.Empty;
        var sessions = Sessions(pid);
        foreach (var session in sessions) Marshal.ThrowExceptionForHR(session.SetMasterVolume(level, ref context));
        return sessions.Count;
    }
    public static int SetMute(uint pid, bool mute)
    {
        var context = Guid.Empty;
        var sessions = Sessions(pid);
        foreach (var session in sessions) Marshal.ThrowExceptionForHR(session.SetMute(mute, ref context));
        return sessions.Count;
    }
}
'@
