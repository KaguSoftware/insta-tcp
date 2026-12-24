// The setup .exe: unpacks the files built into it to a temporary folder, runs install.ps1
// from there and cleans up. Built by build.ps1 with the C# 5 compiler that is part of Windows.
//
// The installed app updates itself by running a newer copy of this file from %TEMP% as
//   --update --dir <install folder> --wait <process id> [--wait <process id>]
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
    static void Reopen(string installed, string reason)
    {
        try
        {
            Directory.CreateDirectory(Path.Combine(installed, "data"));
            File.WriteAllText(Path.Combine(installed, @"data\update-result.txt"), "Setup could not start. " + reason);
            // Versions up to 0.1.2 have no program of their own, only launch.cmd.
            string exe = Path.Combine(installed, @"app\insa-url.exe");
            bool desktop = File.Exists(exe);
            ProcessStartInfo app = new ProcessStartInfo(desktop ? exe : Path.Combine(installed, "launch.cmd"));
            app.UseShellExecute = false;
            // Nothing of the run that started this may reach the app.
            string[] names = new string[app.EnvironmentVariables.Count];
            app.EnvironmentVariables.Keys.CopyTo(names, 0);
            foreach (string name in names)
            {
                string upper = name.ToUpperInvariant();
                if (upper.StartsWith("ELECTRON_") || upper.StartsWith("INSA_")) app.EnvironmentVariables.Remove(name);
            }
            if (!desktop) app.EnvironmentVariables["INSA_NO_BROWSER"] = "1";
            Process.Start(app);
        }
        catch (Exception problem)
        {
            MessageBox.Show("insa-url could not be opened again. Open it from the Start menu. " + problem.Message,
                "insa-url", MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
    }

    [STAThread]
    static int Main(string[] args)
    {
        bool update = args.Length > 0 && args[0] == "--update";
        string installed = null;
        string wait = "";
        for (int i = 1; update && i + 1 < args.Length; i += 2)
        {
            if (args[i] == "--dir") installed = args[i + 1].TrimEnd('\\');
            int id;
            if (args[i] == "--wait" && int.TryParse(args[i + 1], out id)) wait += (wait.Length > 0 ? "," : "") + id;
        }
        if (update && installed == null) return 1;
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
            if (update) start.Arguments += " -Update -InstallDir \"" + installed + "\" -WaitFor \"" + wait + "\"";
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
            // After an update the app is already closed: open the old one, which says why.
            if (update) Reopen(installed, problem.Message);
            else MessageBox.Show("Setup could not start. " + problem.Message, "insa-url setup", MessageBoxButtons.OK, MessageBoxIcon.Error);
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
