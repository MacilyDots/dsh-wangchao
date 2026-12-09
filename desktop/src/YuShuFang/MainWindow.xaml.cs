using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Threading;
using YuShuFang.Models;
using YuShuFang.Services;
using YuShuFang.ViewModels;

namespace YuShuFang
{
    public partial class MainWindow : Window
    {
        private MainViewModel Vm => (MainViewModel)DataContext;
        private bool _suppressSelection = true;

        // 首页手边奏折到收件箱的直达映射（用于都察院告警精确定位）。
        private static readonly Dictionary<string, string> DossierToInbox = new Dictionary<string, string>
        {
            { "fx-dossier-1", "fx-in-1" },
            { "fx-dossier-2", "fx-in-2" },
            { "fx-dossier-3", "fx-in-3" }
        };

        public MainWindow()
        {
            InitializeComponent();
            DataContext = new MainViewModel();
        }

        private void Window_Loaded(object sender, RoutedEventArgs e)
        {
            UpdateNavVisuals();
            BasisPanel.Visibility = Vm.BasisExpanded ? Visibility.Visible : Visibility.Collapsed;
            Dispatcher.BeginInvoke(new Action(() => _suppressSelection = false),
                DispatcherPriority.Background);

            var args = Environment.GetCommandLineArgs();
            if (Array.IndexOf(args, "--capture") >= 0)
                Vm.SuppressPersist = true;

            string nav = ArgValue(args, "--nav");
            if (!string.IsNullOrWhiteSpace(nav))
            {
                Vm.SelectNav(nav);
                UpdateNavVisuals();
            }

            string inboxId = ArgValue(args, "--inbox");
            if (!string.IsNullOrWhiteSpace(inboxId))
            {
                var item = Vm.InboxItems.FirstOrDefault(i => i.Id == inboxId);
                if (item != null)
                {
                    Vm.SelectInbox(item);
                    SelectInboxInList(item);
                    PulseInboxBody();
                }
            }

            int capIdx = Array.IndexOf(args, "--capture");
            if (capIdx >= 0 && capIdx + 1 < args.Length)
            {
                string theme = args[capIdx + 1];
                string outPath = ArgValue(args, "--out") ??
                    Path.Combine(AppPaths.EvidenceDir, theme == "night" ? "night.png" : "day.png");
                int w = int.TryParse(ArgValue(args, "--width"), out var ww) ? ww : 1280;
                int h = int.TryParse(ArgValue(args, "--height"), out var hh) ? hh : 800;
                DoCapture(theme, outPath, w, h);
            }
        }

        private static string ArgValue(string[] args, string key)
        {
            int i = Array.IndexOf(args, key);
            return i >= 0 && i + 1 < args.Length ? args[i + 1] : null;
        }

        private void DoCapture(string theme, string outPath, int width, int height)
        {
            Width = width;
            Height = height;
            Vm.IsDark = theme == "night" || theme == "dark";
            UpdateNavVisuals();
            var timer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(350) };
            timer.Tick += (s, e) =>
            {
                timer.Stop();
                try
                {
                    CaptureService.CaptureWindow(this, outPath);
                }
                finally
                {
                    Application.Current.Shutdown();
                }
            };
            timer.Start();
        }

        private void Window_Closed(object sender, EventArgs e)
        {
            // 独立进程关闭；不触碰 DSH、不触碰旧窗口。
        }

        private void UpdateNavVisuals()
        {
            if (Vm == null) return;
            var nav = Vm.ActiveNav;
            var active = (Brush)FindResource("NavActiveBg");
            var transparent = Brushes.Transparent;

            BarHome.Visibility = nav == "home" ? Visibility.Visible : Visibility.Collapsed;
            BarInbox.Visibility = nav == "inbox" ? Visibility.Visible : Visibility.Collapsed;
            BarProjects.Visibility = nav == "projects" ? Visibility.Visible : Visibility.Collapsed;
            BarRecords.Visibility = nav == "records" ? Visibility.Visible : Visibility.Collapsed;

            NavHome.Background = nav == "home" ? active : transparent;
            NavInbox.Background = nav == "inbox" ? active : transparent;
            NavProjects.Background = nav == "projects" ? active : transparent;
            NavRecords.Background = nav == "records" ? active : transparent;
        }

        private void TitleBar_MouseLeftButtonDown(object sender, MouseButtonEventArgs e)
        {
            if (e.ButtonState == MouseButtonState.Pressed)
            {
                try { DragMove(); } catch { }
            }
        }

        private void Minimize_Click(object sender, RoutedEventArgs e)
            => WindowState = WindowState.Minimized;

        private void Maximize_Click(object sender, RoutedEventArgs e)
            => WindowState = WindowState == WindowState.Maximized ? WindowState.Normal : WindowState.Maximized;

        private void Close_Click(object sender, RoutedEventArgs e)
            => Close();

        private void Nav_Click(object sender, RoutedEventArgs e)
        {
            var btn = sender as Button;
            if (btn == null) return;
            Vm.SelectNav(btn.Tag as string);
            UpdateNavVisuals();
        }

        private void DossierCard_Click(object sender, RoutedEventArgs e)
        {
            var btn = sender as Button;
            if (!(btn?.Tag is DossierItem item)) return;

            Vm.SelectDossier(item);

            // 都察院告警类奏折：跨页直达收件箱对应告警并高亮定位。
            if (item.Id == "fx-dossier-2" && DossierToInbox.TryGetValue(item.Id, out var inboxId))
            {
                Vm.SelectNav("inbox");
                UpdateNavVisuals();
                var inbox = Vm.InboxItems.FirstOrDefault(i => i.Id == inboxId);
                if (inbox != null)
                {
                    Vm.SelectInbox(inbox);
                    SelectInboxInList(inbox);
                    PulseInboxBody();
                }
                return;
            }

            Vm.SelectNav("home");
            UpdateNavVisuals();
        }

        private void ViewAll_Click(object sender, RoutedEventArgs e)
        {
            Vm.SelectNav("inbox");
            UpdateNavVisuals();
            var first = Vm.SelectedInbox ?? Vm.InboxItems.FirstOrDefault();
            if (first != null) SelectInboxInList(first);
        }

        private void ToggleBasis_Click(object sender, RoutedEventArgs e)
        {
            Vm.BasisExpanded = !Vm.BasisExpanded;
            BasisPanel.Visibility = Vm.BasisExpanded ? Visibility.Visible : Visibility.Collapsed;
        }

        private void SelectInboxInList(InboxItem item)
        {
            if (item == null) return;
            InboxList.SelectedItem = item;
            InboxList.ScrollIntoView(item);
            InboxList.UpdateLayout();
        }

        private void InboxList_SelectionChanged(object sender, SelectionChangedEventArgs e)
        {
            if (_suppressSelection) return;
            if (e.AddedItems.Count > 0 && e.AddedItems[0] is InboxItem item)
            {
                Vm.SelectInbox(item);
                InboxList.ScrollIntoView(item);
                PulseInboxBody();
            }
        }

        private void PulseInboxBody()
        {
            if (InboxBodyBorder == null) return;
            var brush = new SolidColorBrush((Color)ColorConverter.ConvertFromString("#C9A96B"));
            InboxBodyBorder.BorderBrush = brush;
            var anim = new System.Windows.Media.Animation.DoubleAnimation
            {
                From = 1.0,
                To = 0.0,
                Duration = TimeSpan.FromMilliseconds(1100)
            };
            brush.BeginAnimation(SolidColorBrush.OpacityProperty, anim);
        }

        private void Light_Click(object sender, RoutedEventArgs e)
        {
            Vm.IsDark = false;
            UpdateNavVisuals();
        }

        private void Dark_Click(object sender, RoutedEventArgs e)
        {
            Vm.IsDark = true;
            UpdateNavVisuals();
        }

        private void Chief_Click(object sender, RoutedEventArgs e)
        {
            ChiefPopup.IsOpen = !ChiefPopup.IsOpen;
            ChiefChevron.Text = ChiefPopup.IsOpen ? "\uE70D" : "\uE70E";
        }

        private void Return_Click(object sender, RoutedEventArgs e) => Vm.ReturnDossier();

        private void Confirm_Click(object sender, RoutedEventArgs e) => Vm.ConfirmDossier();
    }
}
