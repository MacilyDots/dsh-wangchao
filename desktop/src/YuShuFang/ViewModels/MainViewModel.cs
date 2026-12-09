using System;
using System.Collections.Generic;
using System.Collections.ObjectModel;
using System.Linq;
using System.Windows.Threading;
using YuShuFang.Models;
using YuShuFang.Services;

namespace YuShuFang.ViewModels
{
    public class MainViewModel : ObservableObject
    {
        private bool _initializing = true;

        public ObservableCollection<DossierItem> HandDossiers { get; } = new ObservableCollection<DossierItem>();
        public ObservableCollection<InboxItem> InboxItems { get; } = new ObservableCollection<InboxItem>();
        public ObservableCollection<ProjectItem> Projects { get; } = new ObservableCollection<ProjectItem>();
        public ObservableCollection<RunRecordItem> RunRecords { get; } = new ObservableCollection<RunRecordItem>();

        private DossierItem _currentDossier;
        public DossierItem CurrentDossier
        {
            get => _currentDossier;
            set
            {
                if (Set(ref _currentDossier, value))
                {
                    foreach (var d in HandDossiers) d.IsCurrent = ReferenceEquals(d, value);
                    SaveState();
                }
            }
        }

        private InboxItem _selectedInbox;
        public InboxItem SelectedInbox
        {
            get => _selectedInbox;
            set
            {
                if (Set(ref _selectedInbox, value))
                {
                    OnPropertyChanged(nameof(HasSelectedInbox));
                    OnPropertyChanged(nameof(SelectedInboxBody));
                }
            }
        }
        public bool HasSelectedInbox => SelectedInbox != null;
        public string SelectedInboxBody => SelectedInbox == null
            ? "从左侧队列选择一条奏报，右侧显示原文。"
            : SelectedInbox.Body;

        private bool _isDark;
        public bool IsDark
        {
            get => _isDark;
            set
            {
                if (Set(ref _isDark, value))
                {
                    ThemeService.Apply(value);
                    SaveState();
                }
            }
        }

        private string _activeNav = "home";
        public string ActiveNav
        {
            get => _activeNav;
            set
            {
                if (Set(ref _activeNav, value))
                {
                    OnPropertyChanged(nameof(IsHome));
                    OnPropertyChanged(nameof(IsInbox));
                    OnPropertyChanged(nameof(IsProjects));
                    OnPropertyChanged(nameof(IsRecords));
                    SaveState();
                }
            }
        }
        public bool IsHome => ActiveNav == "home";
        public bool IsInbox => ActiveNav == "inbox";
        public bool IsProjects => ActiveNav == "projects";
        public bool IsRecords => ActiveNav == "records";

        // 三态：实时通道本版本无接口，恒未接通。
        public bool IsLiveConnected => ConnectionService.ProbeLiveChannel();
        public bool WriteDisabled => true;
        public string WriteHint => "实时 DSH 未接通；静态快照仅供只读展示，确认/退回已禁用。";
        public string SnapshotStatus { get; private set; }
        public bool HasStaticSnapshot { get; private set; }
        public bool IsForcedOffline { get; private set; }
        public string DataSourceLabel { get; private set; }

        private string _connectionText = "实时 DSH：未接通";
        public string ConnectionText { get => _connectionText; set => Set(ref _connectionText, value); }

        private string _connectionDetail;
        public string ConnectionDetail { get => _connectionDetail; set => Set(ref _connectionDetail, value); }

        private string _fixtureNotice;
        public string FixtureNotice { get => _fixtureNotice; set => Set(ref _fixtureNotice, value); }

        private string _actionHint;
        public string ActionHint { get => _actionHint; set => Set(ref _actionHint, value); }

        private string _realReadonlySummary;
        public string RealReadonlySummary { get => _realReadonlySummary; set => Set(ref _realReadonlySummary, value); }

        private bool _basisExpanded;
        public bool BasisExpanded
        {
            get => _basisExpanded;
            set
            {
                if (Set(ref _basisExpanded, value)) SaveState();
            }
        }

        public bool SuppressPersist { get; set; }

        private DispatcherTimer _highlightTimer;

        public MainViewModel()
        {
            var state = UiStateService.Load();
            var dark = string.Equals(state.Theme, "dark", StringComparison.OrdinalIgnoreCase);
            ThemeService.Apply(dark);
            _isDark = dark;
            _activeNav = string.IsNullOrWhiteSpace(state.LastNav) ? "home" : state.LastNav;
            _basisExpanded = state.BasisExpanded;

            var connection = ConnectionService.Evaluate();
            SnapshotStatus = connection.SnapshotStatus;
            HasStaticSnapshot = connection.HasStaticSnapshot;
            IsForcedOffline = connection.ForcedOffline;
            ConnectionText = connection.Text;
            ConnectionDetail = connection.Detail;
            DataSourceLabel = connection.HasStaticSnapshot
                ? "静态只读快照 · 未接通实时 DSH"
                : connection.ForcedOffline ? "强制离线 · 仅模拟样例" : "模拟样例 · 无静态快照";

            var fixture = JsonUtil.Load<FixtureData>(AppPaths.FixturePath);
            if (fixture != null)
            {
                FixtureNotice = fixture.Notice ?? "模拟样例：非生产数据，不派发。";
                foreach (var d in fixture.Dossiers ?? Enumerable.Empty<DossierItem>())
                {
                    d.IsFixture = true;
                    HandDossiers.Add(d);
                }
                foreach (var i in fixture.Inbox ?? Enumerable.Empty<InboxItem>())
                {
                    i.IsFixture = true;
                    InboxItems.Add(i);
                }
            }
            else
            {
                FixtureNotice = "模拟样例缺失：请检查 data/fixture-samples.json。";
            }

            var snapshot = JsonUtil.Load<AuthorizedSnapshot>(AppPaths.SnapshotPath);
            if (snapshot != null)
            {
                foreach (var p in snapshot.Projects ?? Enumerable.Empty<ProjectItem>())
                    Projects.Add(p);
                foreach (var s in snapshot.Sessions ?? Enumerable.Empty<RunRecordItem>())
                    RunRecords.Add(s);
                RealReadonlySummary = "静态授权只读快照 · " + (snapshot.ExportedAt ?? "时间未知") +
                    " · 项目 " + Projects.Count + " 条 · 会话 " + RunRecords.Count + " 条 · 非实时";
                if (connection.HasStaticSnapshot)
                {
                    InboxItems.Insert(0, new InboxItem
                    {
                        Id = "static-snapshot",
                        Title = "静态只读快照（未接通实时）",
                        Source = "静态授权只读快照",
                        Severity = "info",
                        Summary = "项目 " + Projects.Count + " 条 · 会话 " + RunRecords.Count + " 条 · 仅供只读",
                        Body = "本项来自静态授权只读快照，不是实时 DSH 通道，不代表已同步、不开放写操作。\n" +
                               "导出时间：" + (snapshot.ExportedAt ?? "未知") + "\n来源：" + (snapshot.Source ?? "授权只读工具"),
                        Time = snapshot.ExportedAt,
                        IsFixture = false
                    });
                }
            }
            else
            {
                RealReadonlySummary = "未发现静态授权只读快照；项目与运行记录为空。";
            }

            var readIds = state.ReadInboxIds ?? new List<string>();
            foreach (var i in InboxItems) i.IsRead = readIds.Contains(i.Id);

            var wanted = HandDossiers.FirstOrDefault(d => d.Id == state.CurrentDossierId)
                         ?? HandDossiers.FirstOrDefault();
            _currentDossier = wanted;
            foreach (var d in HandDossiers) d.IsCurrent = ReferenceEquals(d, wanted);

            // 默认项进入即为已阅，避免"已选中但未阅"且无法再次点中的死角。
            if (InboxItems.Count > 0)
            {
                SelectedInbox = InboxItems[0];
                SelectedInbox.IsRead = true;
            }

            _initializing = false;
        }

        public void SelectNav(string nav)
        {
            if (string.IsNullOrWhiteSpace(nav)) return;
            ActiveNav = nav;
        }

        public void SelectDossier(DossierItem dossier)
        {
            if (dossier == null) return;
            CurrentDossier = dossier;
            ActionHint = null;
        }

        public void SelectInbox(InboxItem item)
        {
            if (item == null) return;
            SelectedInbox = item;
            item.IsRead = true;
            item.IsHighlighted = true;
            SaveState();
            if (_highlightTimer != null) _highlightTimer.Stop();
            _highlightTimer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(1200) };
            _highlightTimer.Tick += (s, e) =>
            {
                item.IsHighlighted = false;
                _highlightTimer.Stop();
            };
            _highlightTimer.Start();
        }

        public void ConfirmDossier()
        {
            ActionHint = "实时 DSH 未接通：写操作已禁用，不可确认。";
        }

        public void ReturnDossier()
        {
            ActionHint = "实时 DSH 未接通：写操作已禁用，不可退回。";
        }

        public void ToggleTheme() => IsDark = !IsDark;

        private void SaveState()
        {
            if (_initializing || SuppressPersist || AppMode.SuppressPersistStatic) return;
            UiStateService.Save(new UiState
            {
                Theme = IsDark ? "dark" : "light",
                LastNav = ActiveNav,
                CurrentDossierId = CurrentDossier?.Id,
                BasisExpanded = BasisExpanded,
                ReadInboxIds = InboxItems.Where(i => i.IsRead).Select(i => i.Id).ToList()
            });
        }
    }
}
