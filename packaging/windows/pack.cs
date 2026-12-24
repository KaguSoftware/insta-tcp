// How the app is packed inside the setup file: with LZMS, which every Windows since 8 can
// unpack by itself (cabinet.dll). Zip would make the download about half as large again,
// and tar.exe on Windows 10 knows nothing better. build.ps1 and install.ps1 compile this.
//
// The file is a number of parts, then for each: its size, its packed size, the packed bytes.
// Parts are independent, so they are packed side by side, and unpacked one at a time, which
// lets the setup window move between them.
using System;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading.Tasks;

public sealed class InsaPack : IDisposable
{
    const uint Lzms = 5;
    const int BlockSize = 1;
    const int Part = 64 << 20;

    [DllImport("cabinet.dll", SetLastError = true)]
    static extern bool CreateCompressor(uint algorithm, IntPtr routines, out IntPtr handle);
    [DllImport("cabinet.dll", SetLastError = true)]
    static extern bool SetCompressorInformation(IntPtr handle, int what, ref uint value, IntPtr size);
    [DllImport("cabinet.dll", SetLastError = true)]
    static extern bool Compress(IntPtr handle, byte[] data, IntPtr size, byte[] packed, IntPtr room, out IntPtr used);
    [DllImport("cabinet.dll")]
    static extern bool CloseCompressor(IntPtr handle);
    [DllImport("cabinet.dll", SetLastError = true)]
    static extern bool CreateDecompressor(uint algorithm, IntPtr routines, out IntPtr handle);
    [DllImport("cabinet.dll", SetLastError = true)]
    static extern bool Decompress(IntPtr handle, byte[] packed, IntPtr size, byte[] data, IntPtr room, out IntPtr used);
    [DllImport("cabinet.dll")]
    static extern bool CloseDecompressor(IntPtr handle);

    static void Require(bool worked)
    {
        if (!worked) throw new Win32Exception(Marshal.GetLastWin32Error());
    }

    static byte[] Squeeze(byte[] data)
    {
        IntPtr handle, used;
        Require(CreateCompressor(Lzms, IntPtr.Zero, out handle));
        try
        {
            uint block = Part;
            Require(SetCompressorInformation(handle, BlockSize, ref block, (IntPtr)4));
            byte[] packed = new byte[data.Length + (1 << 20)];
            Require(Compress(handle, data, (IntPtr)data.Length, packed, (IntPtr)packed.Length, out used));
            Array.Resize(ref packed, (int)used);
            return packed;
        }
        finally { CloseCompressor(handle); }
    }

    public static void Pack(string from, string to)
    {
        using (FileStream source = File.OpenRead(from))
        using (BinaryWriter target = new BinaryWriter(File.Create(to)))
        {
            int count = (int)((source.Length + Part - 1) / Part);
            int[] sizes = new int[count];
            byte[][] packed = new byte[count][];
            object reading = new object();
            ParallelOptions options = new ParallelOptions();
            // Each one needs several hundred MB while it works.
            options.MaxDegreeOfParallelism = Math.Min(4, Environment.ProcessorCount);
            Parallel.For(0, count, options, delegate(int i)
            {
                byte[] data;
                lock (reading)
                {
                    source.Position = (long)i * Part;
                    data = new byte[(int)Math.Min(Part, source.Length - source.Position)];
                    for (int got = 0; got < data.Length; )
                    {
                        int read = source.Read(data, got, data.Length - got);
                        if (read == 0) throw new EndOfStreamException();
                        got += read;
                    }
                }
                sizes[i] = data.Length;
                packed[i] = Squeeze(data);
            });
            target.Write(count);
            for (int i = 0; i < count; i++)
            {
                target.Write(sizes[i]);
                target.Write(packed[i].Length);
                target.Write(packed[i]);
            }
        }
    }

    readonly BinaryReader source;
    readonly FileStream target;
    int left;

    public InsaPack(string from, string to)
    {
        source = new BinaryReader(File.OpenRead(from));
        left = source.ReadInt32();
        target = File.Create(to);
    }

    /// Unpacks one part. False when there was none left.
    public bool Next()
    {
        if (left <= 0) return false;
        int size = source.ReadInt32();
        int length = source.ReadInt32();
        if (size <= 0 || size > Part || length <= 0 || length > Part + (1 << 20)) throw new InvalidDataException();
        byte[] packed = source.ReadBytes(length);
        byte[] data = new byte[size];
        IntPtr handle, used;
        Require(CreateDecompressor(Lzms, IntPtr.Zero, out handle));
        try { Require(Decompress(handle, packed, (IntPtr)packed.Length, data, (IntPtr)size, out used)); }
        finally { CloseDecompressor(handle); }
        if ((int)used != size) throw new InvalidDataException();
        target.Write(data, 0, size);
        left--;
        return true;
    }

    public void Dispose()
    {
        source.Dispose();
        target.Dispose();
    }
}
