using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.Json;
using System.Text.RegularExpressions;
using YuShuFang;
using YuShuFang.Models;
using YuShuFang.Services;
using YuShuFang.ViewModels;

namespace LogicTests
{
    internal static class Program
    {
        private static int _passed;
        private static int _failed;
        private static string _root;
        private static readonly List<object> Results = new List<object>();

        [STAThread]
        private static int Main(string[] args)
        {
            var srcData = FindDataDir();
            if (srcData == null)
            {
                Console.WriteLine("FAIL  setup: data dir not found");
                return 1;
            }
            var isolatedRoot = Path.GetDirectoryName(srcData.TrimEnd(Path.DirectorySeparatorChar));
            _root = Path.Combine(isolatedRoot, "_test-tmp", "logic-" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(Path.Combine(_root, "data"));
            foreach (var f in Directory.GetFiles(srcData, "*.json"))
                File.Copy(f, Path.Combine(_root, "data", Path.GetFileName(f)), true);
            AppPaths.RootOverride = _root;

            Check("fixture.loads", () =>
            {
                var fx = JsonUtil.Load<FixtureData>(AppPaths.FixturePath);
                return fx != null && fx.Dossiers.Count == 3 && fx.Inbox.Count == 3
                    && fx.Dossiers.All(d => d.Receipts != null);
            });

            Check("live.channel.absent", () => !ConnectionService.ProbeLiveChannel());

            Check("connection.snapshot.valid.still.offline", () =>
            {
                var s = ConnectionService.Evaluate();
                return !s.LiveConnected && s.HasStaticSnapshot && s.SnapshotStatus == "valid"
                    && s.Text.Contains("未接通");
            });

            Check("connection.snapshot.missing.still.offline", () =>
            {
                var p = AppPaths.SnapshotPath;
                File.Move(p, p + ".bak");
                try
                {
                    var s = ConnectionService.Evaluate();
                    return !s.LiveConnected && !s.HasStaticSnapshot && s.SnapshotStatus == "missing";
                }
                finally { File.Move(p + ".bak", p); }
            });

            Check("connection.snapshot.expired.still.offline", () =>
            {
                var p = AppPaths.SnapshotPath;
                var original = File.ReadAllText(p);
                File.WriteAllText(p, Regex.Replace(original,
                    "\"exportedAt\"\\s*:\\s*\"[^\"]+\"",
                    "\"exportedAt\": \"2020-01-01T00:00:00+08:00\""));
                try
                {
                    var s = ConnectionService.Evaluate();
                    return !s.LiveConnected && !s.HasStaticSnapshot && s.SnapshotStatus == "expired";
                }
                finally { File.WriteAllText(p, original); }
            });

            Check("connection.forced.offline", () =>
            {
                var s = ConnectionService.Evaluate(true);
                return !s.LiveConnected && !s.HasStaticSnapshot && s.ForcedOffline
                    && s.SnapshotStatus == "forced-offline";
            });

            Check("viewmodel.loads.fixture.and.static.snapshot", () =>
            {
                var vm = new MainViewModel();
                return vm.HandDossiers.Count == 3
                    && vm.CurrentDossier != null
                    && vm.InboxItems.Count >= 4
                    && vm.Projects.Count >= 1
                    && vm.RunRecords.Count >= 1;
            });

            Check("viewmodel.static.snapshot.write.disabled", () =>
            {
                var vm = new MainViewModel();
                return !vm.IsLiveConnected && vm.WriteDisabled && vm.HasStaticSnapshot;
            });

            Check("viewmodel.forced.offline.writes.disabled", () =>
            {
                AppMode.ForceOffline = true;
                try
                {
                    var vm = new MainViewModel();
                    return vm.IsForcedOffline && vm.WriteDisabled
                        && vm.ConnectionText.Contains("强制离线");
                }
                finally { AppMode.ForceOffline = false; }
            });

            Check("viewmodel.confirm.blocked", () =>
            {
                var vm = new MainViewModel();
                vm.ConfirmDossier();
                return vm.ActionHint != null && vm.ActionHint.Contains("未接通");
            });

            Check("viewmodel.return.blocked", () =>
            {
                var vm = new MainViewModel();
                vm.ReturnDossier();
                return vm.ActionHint != null && vm.ActionHint.Contains("未接通");
            });

            Check("home.fixture.notice.present", () =>
            {
                var vm = new MainViewModel();
                return !string.IsNullOrWhiteSpace(vm.FixtureNotice)
                    && vm.CurrentDossier != null && vm.CurrentDossier.IsFixture;
            });

            Check("inbox.first.default.read", () =>
            {
                var vm = new MainViewModel();
                return vm.InboxItems.Count > 0 && vm.InboxItems[0].IsRead
                    && ReferenceEquals(vm.SelectedInbox, vm.InboxItems[0]);
            });

            Check("inbox.select.marks.read.not.fixed", () =>
            {
                var vm = new MainViewModel();
                var item = vm.InboxItems.First(i => i.Id == "fx-in-2");
                vm.SelectInbox(item);
                return item.IsRead && item.ReadState == "已阅"
                    && !item.ReadState.Contains("修复")
                    && item.IsHighlighted;
            });

            Check("inbox.select.updates.body", () =>
            {
                var vm = new MainViewModel();
                var item = vm.InboxItems.First(i => i.Id == "fx-in-2");
                vm.SelectInbox(item);
                return ReferenceEquals(vm.SelectedInbox, item)
                    && vm.SelectedInboxBody == item.Body;
            });

            Check("dossier.select.updates.current", () =>
            {
                var vm = new MainViewModel();
                var second = vm.HandDossiers[1];
                vm.SelectDossier(second);
                return ReferenceEquals(vm.CurrentDossier, second)
                    && second.IsCurrent
                    && vm.HandDossiers.Count(d => d.IsCurrent) == 1
                    && vm.ActionHint == null;
            });

            Check("nav.home.flags", () =>
            {
                var vm = new MainViewModel();
                vm.SelectNav("inbox");
                var inbox = vm.IsInbox && !vm.IsHome;
                vm.SelectNav("home");
                return inbox && vm.IsHome;
            });

            Check("theme.apply.toggles", () =>
            {
                ThemeService.Apply(true);
                var dark = ThemeService.IsDark;
                ThemeService.Apply(false);
                return dark && !ThemeService.IsDark;
            });

            Check("uistate.roundtrip", () =>
            {
                UiStateService.Save(new UiState
                {
                    Theme = "dark",
                    LastNav = "inbox",
                    CurrentDossierId = "fx-dossier-2",
                    ReadInboxIds = new List<string> { "fx-in-2" }
                });
                var s = UiStateService.Load();
                return s.Theme == "dark" && s.LastNav == "inbox"
                    && s.CurrentDossierId == "fx-dossier-2"
                    && s.ReadInboxIds.Contains("fx-in-2");
            });

            Check("viewmodel.theme.persisted.on.startup", () =>
            {
                UiStateService.Save(new UiState { Theme = "dark", LastNav = "home" });
                var vm = new MainViewModel();
                return vm.IsDark;
            });

            Check("viewmodel.nav.persisted.on.startup", () =>
            {
                UiStateService.Save(new UiState { Theme = "light", LastNav = "inbox" });
                var vm = new MainViewModel();
                return vm.ActiveNav == "inbox";
            });

            Check("viewmodel.read.persisted.on.startup", () =>
            {
                UiStateService.Save(new UiState
                {
                    Theme = "light",
                    LastNav = "inbox",
                    ReadInboxIds = new List<string> { "fx-in-2" }
                });
                var vm = new MainViewModel();
                return vm.InboxItems.First(i => i.Id == "fx-in-2").IsRead;
            });

            Check("readstate.label.never.fixed", () =>
            {
                var item = new InboxItem { Id = "x", Title = "x" };
                item.IsRead = true;
                return item.ReadState == "已阅" && item.LeftMark == "·";
            });

            var outPath = ArgValue(args, "--out");
            var payload = new
            {
                batch = "WC-DESKTOP-01-R1",
                total = _passed + _failed,
                passed = _passed,
                failed = _failed,
                finishedAt = DateTimeOffset.Now.ToString("yyyy-MM-ddTHH:mm:sszzz"),
                scope = "三态分离/静态快照只读/强制离线/默认已阅/持久化；不含真实窗口像素级回归",
                cases = Results
            };
            var json = JsonSerializer.Serialize(payload,
                new JsonSerializerOptions { WriteIndented = true });
            if (!string.IsNullOrWhiteSpace(outPath))
            {
                Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(outPath)) ?? ".");
                File.WriteAllText(outPath, json);
            }
            Console.WriteLine(json);
            Console.WriteLine("RESULT=" + (_failed == 0 ? "PASS" : "FAIL"));
            try { Directory.Delete(_root, true); } catch { }
            return _failed == 0 ? 0 : 1;
        }

        private static void Check(string name, Func<bool> test)
        {
            try
            {
                var ok = test();
                if (ok) { _passed++; Results.Add(new { name, pass = true }); Console.WriteLine("PASS  " + name); }
                else { _failed++; Results.Add(new { name, pass = false, error = "assertion false" }); Console.WriteLine("FAIL  " + name); }
            }
            catch (Exception ex)
            {
                _failed++;
                Results.Add(new { name, pass = false, error = ex.GetType().Name + ": " + ex.Message });
                Console.WriteLine("FAIL  " + name + " : " + ex.GetType().Name + ": " + ex.Message);
            }
        }

        private static string FindDataDir()
        {
            var dir = new DirectoryInfo(AppContext.BaseDirectory);
            while (dir != null)
            {
                var candidate = Path.Combine(dir.FullName, "data");
                if (Directory.Exists(candidate) && File.Exists(Path.Combine(candidate, "fixture-samples.json")))
                    return candidate;
                dir = dir.Parent;
            }
            return null;
        }

        private static string ArgValue(string[] args, string key)
        {
            var i = Array.IndexOf(args, key);
            return i >= 0 && i + 1 < args.Length ? args[i + 1] : null;
        }
    }
}
