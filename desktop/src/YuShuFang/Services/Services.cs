using System;
using System.IO;
using System.Windows;
using System.Windows.Media;
using System.Windows.Media.Imaging;

namespace YuShuFang.Services
{
    public static class AppPaths
    {
        public static string RootOverride { get; set; }
        public static string Root => RootOverride ?? App.RootDir ?? AppDomain.CurrentDomain.BaseDirectory;
        public static string DataDir => Path.Combine(Root, "data");
        public static string SnapshotPath => Path.Combine(DataDir, "authorized-readonly-snapshot.json");
        public static string FixturePath => Path.Combine(DataDir, "fixture-samples.json");
        public static string UiStatePath => Path.Combine(DataDir, "ui-state.json");
        public static string EvidenceDir => Path.Combine(Root, "evidence");
    }

    // 启动前标志：--offline 必须在 ViewModel 初始化前生效。
    public static class AppMode
    {
        public static bool ForceOffline { get; set; }
        public static bool SuppressPersistStatic { get; set; }
    }

    public static class ThemeService
    {
        public static bool IsDark { get; private set; }

        public static void Apply(bool dark)
        {
            IsDark = dark;
            var app = Application.Current;
            if (app == null) return;
            var uri = new Uri(dark ? "Themes/Dark.xaml" : "Themes/Light.xaml", UriKind.Relative);
            var dict = new ResourceDictionary { Source = uri };
            app.Resources.MergedDictionaries.Clear();
            app.Resources.MergedDictionaries.Add(dict);
        }
    }

    // 三态：夹具（模拟样例）/ 静态授权快照（离线只读）/ 实时 DSH 通道（本版本无接口）。
    public sealed class ConnectionState
    {
        public bool LiveConnected { get; set; }
        public bool Connected => LiveConnected; // 兼容绑定：仅指实时通道
        public bool HasStaticSnapshot { get; set; }
        public string SnapshotStatus { get; set; } // valid | expired | missing | invalid | forced-offline
        public string Text { get; set; }
        public string Detail { get; set; }
        public DateTimeOffset? SnapshotAt { get; set; }
        public bool ForcedOffline { get; set; }
    }

    public static class ConnectionService
    {
        public static readonly TimeSpan MaxAge = TimeSpan.FromHours(24);

        // 本版本没有已证实的实时 DSH 通道，也不新增接口；恒 false。
        public static bool ProbeLiveChannel() => false;

        public static ConnectionState Evaluate(bool forcedOffline = false)
        {
            var forced = forcedOffline || AppMode.ForceOffline;
            var live = ProbeLiveChannel();
            var baseText = live ? "实时 DSH：已接通" : "实时 DSH：未接通";
            var writeTail = "；确认/退回已禁用，不派发。";

            if (live)
            {
                return new ConnectionState
                {
                    LiveConnected = true,
                    HasStaticSnapshot = false,
                    SnapshotStatus = "live",
                    Text = baseText,
                    Detail = "实时通道已接通（占位，本版本不提供接口）" + writeTail
                };
            }

            if (!File.Exists(AppPaths.SnapshotPath))
            {
                return new ConnectionState
                {
                    LiveConnected = false,
                    HasStaticSnapshot = false,
                    SnapshotStatus = forced ? "forced-offline" : "missing",
                    Text = forced ? "实时 DSH：未接通（强制离线）" : baseText,
                    Detail = (forced ? "强制离线" : "未发现静态授权只读快照") + writeTail,
                    ForcedOffline = forced
                };
            }

            var snapshot = Models.JsonUtil.Load<Models.AuthorizedSnapshot>(AppPaths.SnapshotPath);
            if (snapshot == null)
            {
                return new ConnectionState
                {
                    LiveConnected = false,
                    HasStaticSnapshot = false,
                    SnapshotStatus = forced ? "forced-offline" : "invalid",
                    Text = forced ? "实时 DSH：未接通（强制离线）" : baseText,
                    Detail = (forced ? "强制离线" : "静态授权快照无法解析") + writeTail,
                    ForcedOffline = forced
                };
            }

            DateTimeOffset at;
            if (!DateTimeOffset.TryParse(snapshot.ExportedAt, out at))
            {
                return new ConnectionState
                {
                    LiveConnected = false,
                    HasStaticSnapshot = false,
                    SnapshotStatus = forced ? "forced-offline" : "invalid",
                    Text = forced ? "实时 DSH：未接通（强制离线）" : baseText,
                    Detail = (forced ? "强制离线" : "静态授权快照时间戳无效") + writeTail,
                    ForcedOffline = forced
                };
            }

            var expired = DateTimeOffset.Now - at > MaxAge;
            var status = forced ? "forced-offline" : expired ? "expired" : "valid";
            var snapshotNote = expired
                ? "静态快照已过期（" + at.ToString("yyyy-MM-dd HH:mm") + "）"
                : "静态只读快照 " + at.ToString("yyyy-MM-dd HH:mm") + " · 仅供只读展示";
            if (forced) snapshotNote = "强制离线；静态快照不参与在线状态";

            return new ConnectionState
            {
                LiveConnected = false,
                HasStaticSnapshot = !expired && !forced,
                SnapshotStatus = status,
                Text = forced ? "实时 DSH：未接通（强制离线）" : baseText,
                Detail = snapshotNote + writeTail,
                SnapshotAt = at,
                ForcedOffline = forced
            };
        }
    }

    public static class CaptureService
    {
        public static void CaptureWindow(Window window, string path)
        {
            window.UpdateLayout();
            var source = PresentationSource.FromVisual(window);
            double scaleX = 1.0, scaleY = 1.0;
            if (source?.CompositionTarget != null)
            {
                scaleX = source.CompositionTarget.TransformToDevice.M11;
                scaleY = source.CompositionTarget.TransformToDevice.M22;
            }
            int w = Math.Max(1, (int)Math.Round(window.ActualWidth * scaleX));
            int h = Math.Max(1, (int)Math.Round(window.ActualHeight * scaleY));
            var rtb = new RenderTargetBitmap(w, h, 96 * scaleX, 96 * scaleY, PixelFormats.Pbgra32);
            rtb.Render(window);
            var encoder = new PngBitmapEncoder();
            encoder.Frames.Add(BitmapFrame.Create(rtb));
            Directory.CreateDirectory(Path.GetDirectoryName(path) ?? AppPaths.EvidenceDir);
            using (var fs = File.Create(path)) encoder.Save(fs);
        }
    }

    public static class UiStateService
    {
        public static Models.UiState Load()
        {
            return Models.JsonUtil.Load<Models.UiState>(AppPaths.UiStatePath) ?? new Models.UiState();
        }

        public static void Save(Models.UiState state)
        {
            try
            {
                Directory.CreateDirectory(AppPaths.DataDir);
                var json = System.Text.Json.JsonSerializer.Serialize(state,
                    new System.Text.Json.JsonSerializerOptions { WriteIndented = true });
                File.WriteAllText(AppPaths.UiStatePath, json);
            }
            catch
            {
                // 保存失败不阻断 UI
            }
        }
    }
}
