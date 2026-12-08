using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.IO.Pipes;
using System.Linq;
using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

internal static partial class CaptureHelper
{
    private sealed class Flow
    {
        public uint LocalAddress, RemoteAddress;
        public int LocalPort, RemotePort, ProcessId;
        public long ProcessStart;

        public string GameSession
        {
            get { return ProcessId.ToString(CultureInfo.InvariantCulture) + ":" + ProcessStart.ToString(CultureInfo.InvariantCulture); }
        }

        public string Key
        {
            get
            {
                return String.Format(CultureInfo.InvariantCulture, "{0}:{1}/{2}:{3}/{4}",
                    LocalAddress, LocalPort, RemoteAddress, RemotePort, GameSession);
            }
        }
    }

    [DllImport("iphlpapi.dll")]
    private static extern uint GetExtendedTcpTable(IntPtr table, ref int size, bool order,
        int addressFamily, int tableClass, uint reserved);

    private static int DecodePort(uint value)
    {
        return (int)(((value & 0xff) << 8) | ((value >> 8) & 0xff));
    }

    private static Flow GetGameFlow(out string status)
    {
        status = "waiting";
        Process[] processes = Process.GetProcessesByName("AIKABR");
        try
        {
            if (processes.Length == 0)
            {
                status = "game-closed";
                return null;
            }
            if (processes.Length > 1)
            {
                status = "ambiguous";
                return null;
            }

            int pid = processes[0].Id;
            long processStart;
            try { processStart = processes[0].StartTime.ToFileTimeUtc(); }
            catch (InvalidOperationException) { return null; }
            int size = 0;
            GetExtendedTcpTable(IntPtr.Zero, ref size, false, 2, 5, 0);
            if (size < 4) return null;

            Flow[] flows;
            for (int attempt = 0; ; attempt++)
            {
                IntPtr table = Marshal.AllocHGlobal(size);
                try
                {
                    uint result = GetExtendedTcpTable(table, ref size, false, 2, 5, 0);
                    if (result == 122 && attempt < 2) continue;
                    if (result != 0) throw new Win32Exception((int)result);

                    int count = Marshal.ReadInt32(table);
                    var found = new System.Collections.Generic.List<Flow>();
                    for (int index = 0; index < count; index++)
                    {
                        IntPtr row = IntPtr.Add(table, 4 + index * 24);
                        if (Marshal.ReadInt32(row) != 5 || Marshal.ReadInt32(row, 20) != pid) continue;
                        uint remoteAddress = unchecked((uint)Marshal.ReadInt32(row, 12));
                        if (remoteAddress == 0 || (remoteAddress & 0xff) == 127) continue;
                        found.Add(new Flow {
                            LocalAddress = unchecked((uint)Marshal.ReadInt32(row, 4)),
                            LocalPort = DecodePort(unchecked((uint)Marshal.ReadInt32(row, 8))),
                            RemoteAddress = remoteAddress,
                            RemotePort = DecodePort(unchecked((uint)Marshal.ReadInt32(row, 16))),
                            ProcessId = pid,
                            ProcessStart = processStart
                        });
                    }
                    flows = found.Where(flow => flow.RemotePort == 8822).ToArray();
                    if (flows.Length == 0) flows = found.ToArray();
                    break;
                }
                finally { Marshal.FreeHGlobal(table); }
            }

            if (flows.Length == 1) return flows[0];
            if (flows.Length > 1) status = "ambiguous";
            return null;
        }
        finally
        {
            foreach (Process process in processes) process.Dispose();
        }
    }

    private static Socket OpenCapture(Flow flow)
    {
        var socket = new Socket(AddressFamily.InterNetwork, SocketType.Raw, ProtocolType.IP);
        try
        {
            socket.Bind(new IPEndPoint(new IPAddress(BitConverter.GetBytes(flow.LocalAddress)), 0));
            socket.ReceiveBufferSize = 1024 * 1024;
            socket.ReceiveTimeout = 250;
            // RCVALL_IPLEVEL captures locally delivered traffic without enabling promiscuous mode.
            socket.IOControl(IOControlCode.ReceiveAll, BitConverter.GetBytes(3), null);
            return socket;
        }
        catch
        {
            socket.Dispose();
            throw;
        }
    }

    private static int ReadNetwork16(byte[] bytes, int offset)
    {
        return (bytes[offset] << 8) | bytes[offset + 1];
    }

    private static string EncodeTraffic(byte[] bytes, int size, int start, Flow flow)
    {
        if (size - start < 40 || bytes[start] >> 4 != 4 || bytes[start + 9] != 6) return null;
        int ipLength = (bytes[start] & 15) * 4;
        int total = ReadNetwork16(bytes, start + 2);
        if (ipLength < 20 || total < ipLength + 20 || total > size - start ||
            (ReadNetwork16(bytes, start + 6) & 0x3fff) != 0) return null;
        int tcp = start + ipLength;
        uint source = BitConverter.ToUInt32(bytes, start + 12);
        uint destination = BitConverter.ToUInt32(bytes, start + 16);
        int sourcePort = ReadNetwork16(bytes, tcp), destinationPort = ReadNetwork16(bytes, tcp + 2);
        bool inbound = source == flow.RemoteAddress && destination == flow.LocalAddress &&
            sourcePort == flow.RemotePort && destinationPort == flow.LocalPort;
        bool outbound = source == flow.LocalAddress && destination == flow.RemoteAddress &&
            sourcePort == flow.LocalPort && destinationPort == flow.RemotePort;
        if (!inbound && !outbound) return null;

        int tcpLength = (bytes[tcp + 12] >> 4) * 4;
        int payloadOffset = tcp + tcpLength;
        int payloadLength = start + total - payloadOffset;
        int flags = bytes[tcp + 13];
        if (tcpLength < 20 || payloadLength < 0 || (outbound && payloadLength == 0) ||
            (inbound && payloadLength == 0 && (flags & 16) == 0)) return null;
        int sequenceStart = tcp + 4;
        uint sequence = (uint)ReadNetwork16(bytes, sequenceStart) << 16 |
            (uint)ReadNetwork16(bytes, sequenceStart + 2);
        uint ack = (uint)ReadNetwork16(bytes, tcp + 8) << 16 | (uint)ReadNetwork16(bytes, tcp + 10);
        string payload = inbound && payloadLength > 0 ? Convert.ToBase64String(bytes, payloadOffset, payloadLength) : "";
        return String.Format(CultureInfo.InvariantCulture,
            "{{\"type\":\"segment\",\"direction\":\"{0}\",\"sequence\":{1},\"ack\":{2},\"flags\":{3},\"time\":{4},\"length\":{5},\"payload\":\"{6}\"}}",
            inbound ? "recv" : "send", sequence, ack, flags, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), payloadLength, payload);
    }

    private static void WriteState(StreamWriter writer, string status, int generation, Flow flow, string backend)
    {
        writer.WriteLine(String.Format(CultureInfo.InvariantCulture,
            "{{\"type\":\"state\",\"status\":\"{0}\",\"generation\":{1},\"game\":\"{2}\",\"backend\":\"{3}\"}}",
            status, generation, flow == null ? "" : flow.GameSession, backend));
    }

    private static void ReadTraffic(StreamWriter writer)
    {
        Socket socket = null;
        PacketMonitorFeed monitor = null;
        Flow flow = null;
        int generation = 0;
        string state = null;
        var clock = Stopwatch.StartNew();
        long nextCheck = 0;
        var bytes = new byte[65535];
        try
        {
            while (true)
            {
                if (clock.ElapsedMilliseconds >= nextCheck)
                {
                    nextCheck = clock.ElapsedMilliseconds + 1000;
                    string nextState = "network-error";
                    Flow candidate = null;
                    try
                    {
                        candidate = GetGameFlow(out nextState);
                        if (candidate == null || flow == null || candidate.Key != flow.Key || (socket == null && monitor == null))
                        {
                            if (socket != null) socket.Dispose();
                            if (monitor != null) monitor.Dispose();
                            socket = null;
                            monitor = null;
                            flow = null;
                            if (candidate != null)
                            {
                                try { monitor = new PacketMonitorFeed(candidate); }
                                catch (DllNotFoundException) { }
                                catch (EntryPointNotFoundException) { }
                                catch (ExternalException) { }
                                if (monitor == null) socket = OpenCapture(candidate);
                                flow = candidate;
                                generation++;
                            }
                        }
                    }
                    catch (SocketException) { nextState = "network-error"; }
                    catch (Win32Exception) { nextState = "network-error"; }

                    if (socket != null || monitor != null) nextState = "connected";
                    if (state != nextState || state == "connected")
                    {
                        WriteState(writer, nextState, generation, flow,
                            monitor != null ? "pktmon" : socket != null ? "winsock" : "");
                        state = nextState;
                    }
                    else writer.WriteLine("{\"type\":\"heartbeat\"}");
                }
                if (monitor != null)
                {
                    string line;
                    if (monitor.TakeInterruption()) WriteState(writer, state, ++generation, flow, "pktmon");
                    if (monitor.TryRead(out line)) writer.WriteLine(line);
                    continue;
                }
                if (socket == null)
                {
                    Thread.Sleep(120);
                    continue;
                }

                try
                {
                    int size = socket.Receive(bytes);
                    string line = EncodeTraffic(bytes, size, 0, flow);
                    if (line != null) writer.WriteLine(line);
                }
                catch (SocketException error)
                {
                    if (error.SocketErrorCode == SocketError.TimedOut || error.SocketErrorCode == SocketError.WouldBlock) continue;
                    socket.Dispose();
                    socket = null;
                    flow = null;
                    nextCheck = 0;
                }
            }
        }
        finally
        {
            if (socket != null) socket.Dispose();
            if (monitor != null) monitor.Dispose();
        }
    }

    private static int Main(string[] args)
    {
        if (args.Length != 1 || !Regex.IsMatch(args[0], "^aikabr-dg-[a-f0-9]{32}$")) return 2;
        try
        {
            using (var pipe = new NamedPipeClientStream(".", args[0], PipeDirection.Out))
            {
                pipe.Connect(8000);
                using (var writer = new StreamWriter(pipe, new UTF8Encoding(false)) { AutoFlush = true, NewLine = "\n" })
                {
                    ReadTraffic(writer);
                }
            }
        }
        catch (IOException) { return 0; }
        catch (TimeoutException) { return 3; }
        return 0;
    }
}
