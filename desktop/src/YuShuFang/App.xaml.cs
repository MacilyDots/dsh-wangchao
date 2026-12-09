using System;
using System.IO;
using System.Linq;
using System.Windows;
using YuShuFang.Services;

namespace YuShuFang
{
    public partial class App : Application
    {
        public static string RootDir { get; private set; }

        protected override void OnStartup(StartupEventArgs e)
        {
            var probe = new DirectoryInfo(AppDomain.CurrentDomain.BaseDirectory);
            while (probe != null && !Directory.Exists(Path.Combine(probe.FullName, "data")))
                probe = probe.Parent;
            RootDir = probe?.FullName ?? AppDomain.CurrentDomain.BaseDirectory;

            DispatcherUnhandledException += (s, args) =>
            {
                SafeLog("DispatcherUnhandledException", args.Exception);
                args.Handled = false;
            };
            AppDomain.CurrentDomain.UnhandledException += (s, args) =>
                SafeLog("AppDomainUnhandledException", args.ExceptionObject as Exception);

            // --offline 必须在 ViewModel 初始化前生效；截图模式不落 ui-state。
            var args = Environment.GetCommandLineArgs();
            AppMode.ForceOffline = args.Any(a => string.Equals(a, "--offline", StringComparison.OrdinalIgnoreCase));
            AppMode.SuppressPersistStatic = args.Any(a => string.Equals(a, "--capture", StringComparison.OrdinalIgnoreCase));

            base.OnStartup(e);

            try
            {
                var win = new MainWindow();
                MainWindow = win;
                win.Show();
            }
            catch (Exception ex)
            {
                SafeLog("MainWindowCreate", ex);
                throw;
            }
        }

        public static void SafeLog(string tag, Exception ex)
        {
            if (ex == null) return;
            try
            {
                var dir = Path.Combine(RootDir ?? AppDomain.CurrentDomain.BaseDirectory, "data");
                Directory.CreateDirectory(dir);
                File.AppendAllText(Path.Combine(dir, "error.log"),
                    DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + " [" + tag + "] " + ex + "\n\n");
            }
            catch { }
        }
    }
}
