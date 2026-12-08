using System;
using System.Collections.Concurrent;
using System.Runtime.InteropServices;
using System.Threading;

internal static partial class CaptureHelper
{
    private sealed class PacketMonitorFeed : IDisposable
    {
        [UnmanagedFunctionPointer(CallingConvention.Winapi)]
        private delegate void StreamEvent(IntPtr context, IntPtr info, int kind);
        [UnmanagedFunctionPointer(CallingConvention.Winapi)]
        private delegate void StreamData(IntPtr context, ref Descriptor data);

        [StructLayout(LayoutKind.Sequential)]
        private struct Configuration
        {
            public IntPtr Context;
            public StreamEvent OnEvent;
            public StreamData OnData;
            public ushort BufferMultiplier;
            public ushort Truncation;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct Descriptor
        {
            public IntPtr Data;
            public uint DataSize, MetadataOffset, PacketOffset, PacketLength, WritesMissed, ReadsMissed;
        }

        // PACKETMONITOR_PROTOCOL_CONSTRAINT, x64, with two network-order IPv4 addresses.
        [StructLayout(LayoutKind.Explicit, Size = 216, CharSet = CharSet.Unicode)]
        private struct Constraint
        {
            [FieldOffset(0), MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)] public string Name;
            [FieldOffset(128)] public uint Present;
            [FieldOffset(150)] public byte Protocol;
            [FieldOffset(152)] public uint RemoteAddress;
            [FieldOffset(168)] public uint LocalAddress;
        }

        [DllImport("Pktmonapi.dll")]
        private static extern int PacketMonitorInitialize(uint version, IntPtr reserved, out IntPtr handle);
        [DllImport("Pktmonapi.dll")]
        private static extern void PacketMonitorUninitialize(IntPtr handle);
        [DllImport("Pktmonapi.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
        private static extern int PacketMonitorCreateLiveSession(IntPtr handle, string name, out IntPtr session);
        [DllImport("Pktmonapi.dll")]
        private static extern void PacketMonitorCloseSessionHandle(IntPtr session);
        [DllImport("Pktmonapi.dll")]
        private static extern int PacketMonitorEnumDataSources(IntPtr handle, int kind, byte hidden,
            UIntPtr capacity, out UIntPtr needed, IntPtr sources);
        [DllImport("Pktmonapi.dll")]
        private static extern int PacketMonitorAddSingleDataSourceToSession(IntPtr session, IntPtr source);
        [DllImport("Pktmonapi.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
        private static extern int PacketMonitorAddCaptureConstraint(IntPtr session, ref Constraint constraint);
        [DllImport("Pktmonapi.dll")]
        private static extern int PacketMonitorCreateRealtimeStream(IntPtr handle, ref Configuration configuration, out IntPtr stream);
        [DllImport("Pktmonapi.dll")]
        private static extern void PacketMonitorCloseRealtimeStream(IntPtr stream);
        [DllImport("Pktmonapi.dll")]
        private static extern int PacketMonitorAttachOutputToSession(IntPtr session, IntPtr stream);
        [DllImport("Pktmonapi.dll")]
        private static extern int PacketMonitorSetSessionActive(IntPtr session, byte active);

        private readonly Flow flow;
        private readonly BlockingCollection<string> records = new BlockingCollection<string>(1024);
        private readonly StreamData onData;
        private readonly StreamEvent onEvent;
        private IntPtr handle, session, stream;
        private int interrupted;
        private bool active;

        public PacketMonitorFeed(Flow target)
        {
            flow = target;
            onData = Collect;
            onEvent = delegate { };
            try
            {
                Check(PacketMonitorInitialize(0x00010000, IntPtr.Zero, out handle), "initialize");
                Check(PacketMonitorCreateLiveSession(handle, "AIKABR-" + Guid.NewGuid().ToString("N"), out session), "session");
                AddInterfaces();
                var filter = new Constraint {
                    Name = "AIKABR", Present = (1u << 5) | (1u << 6) | (1u << 7),
                    Protocol = 6, RemoteAddress = flow.RemoteAddress, LocalAddress = flow.LocalAddress
                };
                Check(PacketMonitorAddCaptureConstraint(session, ref filter), "filter");
                filter.Name = "AIKABR send";
                filter.RemoteAddress = flow.LocalAddress;
                filter.LocalAddress = flow.RemoteAddress;
                Check(PacketMonitorAddCaptureConstraint(session, ref filter), "send filter");
                var config = new Configuration { OnData = onData, OnEvent = onEvent, BufferMultiplier = 2, Truncation = 9000 };
                Check(PacketMonitorCreateRealtimeStream(handle, ref config, out stream), "stream");
                Check(PacketMonitorAttachOutputToSession(session, stream), "attach");
                Check(PacketMonitorSetSessionActive(session, 1), "activate");
                active = true;
            }
            catch
            {
                Dispose();
                throw;
            }
        }

        private static void Check(int result, string action)
        {
            if (result < 0) throw new ExternalException("PktMon " + action, result);
        }

        private void AddInterfaces()
        {
            UIntPtr needed;
            PacketMonitorEnumDataSources(handle, 1, 0, UIntPtr.Zero, out needed, IntPtr.Zero);
            ulong length = needed.ToUInt64();
            if (length < 8 || length > 1024 * 1024) throw new ExternalException("PktMon interface list unavailable.");
            IntPtr list = Marshal.AllocHGlobal((int)length);
            try
            {
                UIntPtr used;
                Check(PacketMonitorEnumDataSources(handle, 1, 0, needed, out used, list), "interfaces");
                int count = Marshal.ReadInt32(list);
                if (count < 1 || count > ((int)length - 8) / IntPtr.Size) throw new ExternalException("PktMon interface list invalid.");
                for (int index = 0; index < count; index++)
                {
                    IntPtr source = Marshal.ReadIntPtr(list, 8 + index * IntPtr.Size);
                    Check(PacketMonitorAddSingleDataSourceToSession(session, source), "add interface");
                }
            }
            finally { Marshal.FreeHGlobal(list); }
        }

        private void Collect(IntPtr context, ref Descriptor descriptor)
        {
            if (descriptor.WritesMissed != 0 || descriptor.ReadsMissed != 0) Interlocked.Exchange(ref interrupted, 1);
            if (descriptor.Data == IntPtr.Zero || descriptor.PacketLength < 40 || descriptor.PacketLength > 9000 ||
                descriptor.PacketOffset > descriptor.DataSize || descriptor.PacketLength > descriptor.DataSize - descriptor.PacketOffset ||
                descriptor.MetadataOffset > descriptor.DataSize || descriptor.DataSize - descriptor.MetadataOffset < 16) return;

            int kind = Marshal.ReadInt16(descriptor.Data, (int)descriptor.MetadataOffset + 14);
            if (kind != 1 && kind != 3) return;
            var bytes = new byte[(int)descriptor.PacketLength];
            Marshal.Copy(IntPtr.Add(descriptor.Data, (int)descriptor.PacketOffset), bytes, 0, bytes.Length);
            int start = 0;
            if (kind == 1)
            {
                int etherType = ReadNetwork16(bytes, 12);
                start = 14;
                while ((etherType == 0x8100 || etherType == 0x88a8) && start + 4 <= bytes.Length)
                {
                    etherType = ReadNetwork16(bytes, start + 2);
                    start += 4;
                }
                if (etherType != 0x0800) return;
            }
            string line = EncodeTraffic(bytes, bytes.Length, start, flow);
            if (line != null && !records.TryAdd(line)) Interlocked.Exchange(ref interrupted, 1);
        }

        public bool TryRead(out string line)
        {
            return records.TryTake(out line, 200);
        }

        public bool TakeInterruption()
        {
            return Interlocked.Exchange(ref interrupted, 0) != 0;
        }

        public void Dispose()
        {
            if (active) PacketMonitorSetSessionActive(session, 0);
            if (stream != IntPtr.Zero) PacketMonitorCloseRealtimeStream(stream);
            if (session != IntPtr.Zero) PacketMonitorCloseSessionHandle(session);
            if (handle != IntPtr.Zero) PacketMonitorUninitialize(handle);
            GC.KeepAlive(onData);
            GC.KeepAlive(onEvent);
            records.Dispose();
        }
    }
}
