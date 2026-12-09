using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.IO;
using System.Runtime.CompilerServices;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace YuShuFang.Models
{
    public class ObservableObject : INotifyPropertyChanged
    {
        public event PropertyChangedEventHandler PropertyChanged;
        protected void OnPropertyChanged([CallerMemberName] string name = null)
            => PropertyChanged?.Invoke(this, new PropertyChangedEventArgs(name));
        protected bool Set<T>(ref T field, T value, [CallerMemberName] string name = null)
        {
            if (EqualityComparer<T>.Default.Equals(field, value)) return false;
            field = value; OnPropertyChanged(name); return true;
        }
    }

    public class ReceiptItem
    {
        public string Text { get; set; }
        public string Time { get; set; }
    }

    public class DossierItem : ObservableObject
    {
        private bool _isHighlighted;
        public string Id { get; set; }
        public string Category { get; set; }
        public string Title { get; set; }
        public string Status { get; set; }
        public string StatusNote { get; set; }
        public string Summary { get; set; }
        public string Basis { get; set; }
        public string NextStep { get; set; }
        public List<ReceiptItem> Receipts { get; set; } = new List<ReceiptItem>();
        public bool IsFixture { get; set; }

        public bool IsHighlighted
        {
            get => _isHighlighted;
            set => Set(ref _isHighlighted, value);
        }

        private bool _isCurrent;
        public bool IsCurrent
        {
            get => _isCurrent;
            set => Set(ref _isCurrent, value);
        }

        public string ReceiptSummary => Receipts != null && Receipts.Count > 0
            ? Receipts[Receipts.Count - 1].Text + " · " + Receipts[Receipts.Count - 1].Time
            : "暂无回执";
    }

    public class InboxItem : ObservableObject
    {
        private bool _isRead;
        private bool _isHighlighted;
        public bool IsHighlighted
        {
            get => _isHighlighted;
            set => Set(ref _isHighlighted, value);
        }
        public string Id { get; set; }
        public string Title { get; set; }
        public string Source { get; set; }
        public string Severity { get; set; } // info | warn | alert
        public string Summary { get; set; }
        public string Body { get; set; }
        public string Time { get; set; }
        public bool IsFixture { get; set; }

        public bool IsRead
        {
            get => _isRead;
            set
            {
                if (Set(ref _isRead, value))
                {
                    OnPropertyChanged(nameof(ReadState));
                    OnPropertyChanged(nameof(LeftMark));
                }
            }
        }

        public string ReadState => IsRead ? "已阅" : "未阅";
        public string SeverityLabel => Severity == "alert" ? "告警" : Severity == "warn" ? "提醒" : "知会";
        public string LeftMark => IsRead ? "·" : "●";
    }

    public class ProjectItem
    {
        public string ProjectId { get; set; }
        public string Title { get; set; }
        public string Stage { get; set; }
        public int FactCount { get; set; }
        public string UpdatedAt { get; set; }
    }

    public class RunRecordItem
    {
        public string Time { get; set; }
        public string Kind { get; set; }
        public string Text { get; set; }
    }

    public class AuthorizedSnapshot
    {
        public string Schema { get; set; }
        public string ExportedAt { get; set; }
        public string ExportedBy { get; set; }
        public string Source { get; set; }
        public string Notice { get; set; }
        public List<ProjectItem> Projects { get; set; } = new List<ProjectItem>();
        public List<RunRecordItem> Sessions { get; set; } = new List<RunRecordItem>();
    }

    public class FixtureData
    {
        public string Schema { get; set; }
        public string Notice { get; set; }
        public List<DossierItem> Dossiers { get; set; } = new List<DossierItem>();
        public List<InboxItem> Inbox { get; set; } = new List<InboxItem>();
    }

    public class UiState
    {
        public string Theme { get; set; } = "light";
        public string LastNav { get; set; } = "home";
        public string CurrentDossierId { get; set; }
        public bool BasisExpanded { get; set; }
        public System.Collections.Generic.List<string> ReadInboxIds { get; set; }
            = new System.Collections.Generic.List<string>();
    }

    public static class JsonUtil
    {
        public static readonly JsonSerializerOptions Options = new JsonSerializerOptions
        {
            PropertyNameCaseInsensitive = true,
            ReadCommentHandling = JsonCommentHandling.Skip,
            AllowTrailingCommas = true
        };

        public static T Load<T>(string path) where T : class
        {
            if (!File.Exists(path)) return null;
            try
            {
                var text = File.ReadAllText(path);
                return JsonSerializer.Deserialize<T>(text, Options);
            }
            catch
            {
                return null;
            }
        }
    }
}
