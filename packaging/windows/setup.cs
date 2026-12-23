// The setup .exe: unpacks the files built into it to a temporary folder, runs install.ps1
// from there and cleans up. Built by build.ps1 with the C# 5 compiler that is part of Windows.
using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Threading;
using System.Windows.Forms;

[assembly: AssemblyTitle("insa-url setup")]
[assembly: AssemblyProduct("insa-url")]

static class Setup
{
    [STAThread]
    static int Main()
    {
        string folder = Path.Combine(Path.GetTempPath(), "insa-url-setup-" + Guid.NewGuid().ToString("N"));
        try
        {
            Directory.CreateDirectory(folder);
            Assembly self = Assembly.GetExecutingAssembly();
            foreach (string name in self.GetManifestResourceNames())
            {
                using (Stream from = self.GetManifestResourceStream(name))
                using (FileStream to = File.Create(Path.Combine(folder, name)))
                    from.CopyTo(to);
            }
            ProcessStartInfo start = new ProcessStartInfo();
            start.FileName = Path.Combine(Environment.SystemDirectory, @"WindowsPowerShell\v1.0\powershell.exe");
            start.Arguments = "-NoProfile -ExecutionPolicy Bypass -File \"" + Path.Combine(folder, "install.ps1") + "\"";
            start.UseShellExecute = false;
            start.CreateNoWindow = true;
            using (Process process = Process.Start(start))
            {
                process.WaitForExit();
                return process.ExitCode;
            }
        }
        catch (Exception problem)
        {
            MessageBox.Show("Setup could not start. " + problem.Message, "insa-url setup", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
        finally
        {
            // A virus scanner can hold a file for a moment.
            for (int attempt = 0; attempt < 10 && Directory.Exists(folder); attempt++)
            {
                try { Directory.Delete(folder, true); }
                catch (Exception) { Thread.Sleep(300); }
            }
        }
    }
}
