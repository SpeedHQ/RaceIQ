using System;
using System.IO;

// Stands in for every external tool: the file name decides which one it is.
static class FakeTool {
  static string Env(string name, string fallback) {
    string value = Environment.GetEnvironmentVariable(name);
    return string.IsNullOrEmpty(value) ? fallback : value;
  }

  static int Main(string[] args) {
    string self = System.Reflection.Assembly.GetExecutingAssembly().Location;
    string bin = Env("FAKE_BIN", "");
    string name = Path.GetFileNameWithoutExtension(self).ToLowerInvariant();
    if (self.Contains("\\.venv\\")) name = "venv-" + name;
    string line = name + " " + string.Join(" ", args);
    File.AppendAllText(Env("FAKE_LOG", ""), line + "\n");

    string fail = Env("FAKE_FAIL", "");
    if (fail != "" && line.Contains(fail)) return 1;

    if (name == "bun") Console.WriteLine(Env("FAKE_BUN", "1.5.0"));
    if (name == "node") Console.WriteLine("v" + Env("FAKE_NODE", "22.20.0"));
    if (name == "nvidia-smi") Console.WriteLine("| NVIDIA-SMI 1.0  " + Env("FAKE_CUDA", "CUDA UMD Version: 13.3") + " |");
    if (name == "nvm" && args[0] == "use") File.Copy(self, Path.Combine(bin, "node.exe"), true);
    if (name == "winget") {
      string id = args[Array.IndexOf(args, "--id") + 1];
      string tool = id == "Gyan.FFmpeg" ? "ffmpeg" : id == "Oven-sh.Bun" ? "bun" : "python";
      File.Copy(self, Path.Combine(bin, tool + ".exe"), true);
      return int.Parse(Env("FAKE_WINGET_EXIT", "0"));
    }
    if (name.EndsWith("python")) {
      if (line.Contains("get_platform")) Console.WriteLine(Env("FAKE_PYTHON", "3.11 win-amd64"));
      if (name == "venv-python" && line.Contains("get_platform") && Env("FAKE_BREAK_VENV", "") != "") {
        File.Move(self, self + ".old");
        File.WriteAllText(self, "not a program");
      }
      if (args.Length > 2 && args[1] == "venv") {
        string scripts = Path.Combine(args[2], "Scripts");
        Directory.CreateDirectory(scripts);
        File.Copy(self, Path.Combine(scripts, "python.exe"));
      }
    }
    return 0;
  }
}
