// TaskbarDots: a borderless, transparent, topmost, click-through strip of four
// dots that sits on the left end of the Windows taskbar. It is spawned and fed by
// the DSH Host plugin over stdin and exits when that parent disappears.
//
// stdin protocol: one state line per change, "running,done,waiting,error" using 0/1.
//   running - some live agent (including subagents) is working
//   done    - some session's latest turn completed a moment ago
//   waiting - some agent is blocked on a human answer (approval or a question)
//   error   - some session's latest turn ended in an error
//
// args: --left <physical px from the taskbar's left edge>

using System;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Media.Effects;
using System.Windows.Shapes;
using System.Windows.Threading;
using Microsoft.Win32;

namespace DshTaskbarDots
{
    internal static class Native
    {
        internal const int GWL_EXSTYLE = -20;
        internal const int WS_EX_TOOLWINDOW = 0x00000080;
        internal const int WS_EX_TRANSPARENT = 0x00000020;
        internal const int WS_EX_LAYERED = 0x00080000;
        internal const int WS_EX_NOACTIVATE = 0x08000000;

        internal static readonly IntPtr HWND_TOPMOST = new IntPtr(-1);

        internal const uint SWP_NOSIZE = 0x0001;
        internal const uint SWP_NOMOVE = 0x0002;
        internal const uint SWP_NOACTIVATE = 0x0010;

        [StructLayout(LayoutKind.Sequential)]
        internal struct RECT
        {
            internal int Left;
            internal int Top;
            internal int Right;
            internal int Bottom;
        }

        [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        internal static extern IntPtr FindWindow(string className, string windowName);

        [DllImport("user32.dll", SetLastError = true)]
        internal static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);

        [DllImport("user32.dll")]
        internal static extern uint GetDpiForWindow(IntPtr hWnd);

        [DllImport("user32.dll", SetLastError = true)]
        internal static extern bool SetProcessDpiAwarenessContext(IntPtr value);

        [DllImport("user32.dll", SetLastError = true)]
        internal static extern bool SetProcessDPIAware();

        [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW", SetLastError = true)]
        internal static extern IntPtr GetWindowLongPtr(IntPtr hWnd, int index);

        [DllImport("user32.dll", EntryPoint = "SetWindowLongPtrW", SetLastError = true)]
        internal static extern IntPtr SetWindowLongPtr(IntPtr hWnd, int index, IntPtr newValue);

        [DllImport("user32.dll", SetLastError = true)]
        internal static extern bool SetWindowPos(IntPtr hWnd, IntPtr insertAfter, int x, int y, int cx, int cy, uint flags);
    }

    internal sealed class DotWindow : Window
    {
        private const double DotSize = 18.0;
        private const double Gap = 5.0;
        private const double PillWidth = 111.0;
        private const double PillHeight = 38.0;
        private const double HaloPad = 5.0;
        private const double WindowWidth = PillWidth + HaloPad * 2;
        private const double WindowHeight = PillHeight + HaloPad * 2;

        private static readonly Color RunningColor = Color.FromRgb(10, 132, 255);
        private static readonly Color DoneColor = Color.FromRgb(48, 209, 88);
        private static readonly Color WaitingColor = Color.FromRgb(255, 159, 10);
        private static readonly Color ErrorColor = Color.FromRgb(255, 69, 58);

        private readonly Ellipse[] dots = new Ellipse[4];
        private readonly DropShadowEffect[] glows = new DropShadowEffect[4];
        private readonly ScaleTransform[] scales = new ScaleTransform[4];
        private readonly Border halo;
        private readonly Border pill;
        private readonly DispatcherTimer frames = new DispatcherTimer();
        private readonly DispatcherTimer watch = new DispatcherTimer();
        private readonly Stopwatch clock = Stopwatch.StartNew();

        private readonly int leftMargin;

        private bool running;
        private bool done;
        private bool waiting;
        private bool failing;
        private bool lightTheme;
        private bool placed;
        private IntPtr handle;

        internal DotWindow(int leftMargin)
        {
            this.leftMargin = Math.Max(0, leftMargin);

            WindowStyle = WindowStyle.None;
            AllowsTransparency = true;
            Background = Brushes.Transparent;
            ShowInTaskbar = false;
            Topmost = true;
            ResizeMode = ResizeMode.NoResize;
            ShowActivated = false;
            Focusable = false;
            Width = WindowWidth;
            Height = WindowHeight;
            Left = -20000;
            Top = -20000;
            Opacity = 0;

            halo = new Border
            {
                Width = PillWidth,
                Height = PillHeight,
                CornerRadius = new CornerRadius(PillHeight / 2),
                Background = new SolidColorBrush(Color.FromArgb(130, 0, 0, 0)),
                Effect = new BlurEffect { Radius = 11 },
                IsHitTestVisible = false,
            };

            pill = new Border
            {
                Width = PillWidth,
                Height = PillHeight,
                CornerRadius = new CornerRadius(PillHeight / 2),
                BorderThickness = new Thickness(1),
                IsHitTestVisible = false,
            };

            var strip = new StackPanel
            {
                Orientation = Orientation.Horizontal,
                HorizontalAlignment = HorizontalAlignment.Center,
                VerticalAlignment = VerticalAlignment.Center,
                IsHitTestVisible = false,
            };

            for (var i = 0; i < dots.Length; i++)
            {
                var glow = new DropShadowEffect
                {
                    ShadowDepth = 0,
                    BlurRadius = 12,
                    Opacity = 0,
                    Color = Colors.Transparent,
                };
                var scale = new ScaleTransform(1, 1);
                var dot = new Ellipse
                {
                    Width = DotSize,
                    Height = DotSize,
                    Margin = new Thickness(i == 0 ? 0 : Gap, 0, 0, 0),
                    Fill = new SolidColorBrush(Colors.Gray),
                    Effect = glow,
                    RenderTransform = scale,
                    RenderTransformOrigin = new Point(0.5, 0.5),
                    IsHitTestVisible = false,
                };
                dots[i] = dot;
                glows[i] = glow;
                scales[i] = scale;
                strip.Children.Add(dot);
            }

            pill.Child = strip;

            var root = new Grid();
            root.Children.Add(halo);
            root.Children.Add(pill);
            Content = root;

            SourceInitialized += OnSourceInitialized;
            Loaded += (_, __) => { Place(); };
            Closed += (_, __) => Stop();

            frames.Interval = TimeSpan.FromMilliseconds(33);
            frames.Tick += (_, __) => Animate();
            frames.Start();

            watch.Interval = TimeSpan.FromMilliseconds(1000);
            watch.Tick += (_, __) => Poll();
            watch.Start();

            RefreshVisuals();
            StartStdinReader();
        }

        private void OnSourceInitialized(object sender, EventArgs e)
        {
            handle = new WindowInteropHelper(this).Handle;
            var style = Native.GetWindowLongPtr(handle, Native.GWL_EXSTYLE).ToInt64();
            style |= Native.WS_EX_TOOLWINDOW | Native.WS_EX_TRANSPARENT
                | Native.WS_EX_LAYERED | Native.WS_EX_NOACTIVATE;
            Native.SetWindowLongPtr(handle, Native.GWL_EXSTYLE, new IntPtr(style));
            Place();
        }

        private void StartStdinReader()
        {
            var thread = new Thread(() =>
            {
                try
                {
                    string line;
                    while ((line = Console.In.ReadLine()) != null)
                    {
                        var parts = line.Split(',');
                        bool r;
                        bool d;
                        bool w;
                        bool f;
                        if (parts.Length >= 4)
                        {
                            r = parts[0].Trim() == "1";
                            d = parts[1].Trim() == "1";
                            w = parts[2].Trim() == "1";
                            f = parts[3].Trim() == "1";
                        }
                        else if (parts.Length == 3)
                        {
                            // Older three-lamp host lines.
                            r = parts[0].Trim() == "1";
                            d = false;
                            w = parts[1].Trim() == "1";
                            f = parts[2].Trim() == "1";
                        }
                        else
                        {
                            continue;
                        }
                        Dispatcher.BeginInvoke(new Action(() => SetState(r, d, w, f)));
                    }
                }
                catch
                {
                    // No usable stdin: keep drawing rather than exiting.
                    return;
                }

                Dispatcher.BeginInvoke(new Action(() => Application.Current.Shutdown()));
            })
            {
                IsBackground = true,
                Name = "dsh-dots-stdin",
            };
            thread.Start();
        }

        private void SetState(bool r, bool d, bool w, bool f)
        {
            if (r == running && d == done && w == waiting && f == failing) return;
            running = r;
            done = d;
            waiting = w;
            failing = f;
            RefreshVisuals();
        }

        private void RefreshVisuals()
        {
            var idle = lightTheme
                ? Color.FromArgb(96, 0, 0, 0)
                : Color.FromArgb(120, 255, 255, 255);

            Paint(0, running, RunningColor, idle);
            Paint(1, done, DoneColor, idle);
            Paint(2, waiting, WaitingColor, idle);
            Paint(3, failing, ErrorColor, idle);

            pill.Background = new SolidColorBrush(lightTheme
                ? Color.FromArgb(222, 250, 250, 252)
                : Color.FromArgb(190, 20, 20, 24));
            pill.BorderBrush = new SolidColorBrush(lightTheme
                ? Color.FromArgb(30, 0, 0, 0)
                : Color.FromArgb(30, 255, 255, 255));
            halo.Background = new SolidColorBrush(lightTheme
                ? Color.FromArgb(70, 0, 0, 0)
                : Color.FromArgb(130, 0, 0, 0));

            var active = running || done || waiting || failing;
            pill.Opacity = active ? 1.0 : 0.62;
            halo.Opacity = active ? 1.0 : 0.45;
        }

        private void Paint(int index, bool active, Color color, Color idle)
        {
            dots[index].Fill = new SolidColorBrush(active ? color : idle);
            glows[index].Color = active ? color : Colors.Transparent;
            glows[index].Opacity = active ? 0.7 : 0;
        }

        private void Animate()
        {
            var t = clock.Elapsed.TotalSeconds;
            for (var i = 0; i < dots.Length; i++)
            {
                var active = i == 0 ? running : i == 1 ? done : i == 2 ? waiting : failing;
                if (!active)
                {
                    dots[i].Opacity = 0.5;
                    scales[i].ScaleX = scales[i].ScaleY = 0.86;
                    continue;
                }

                var period = i == 0 ? 1.9 : i == 1 ? 2.8 : i == 2 ? 1.1 : 2.6;
                var phase = (t % period) / period;
                var wave = 0.5 - 0.5 * Math.Cos(phase * Math.PI * 2);
                if (i == 3)
                {
                    dots[i].Opacity = 0.66 + 0.34 * wave;
                    scales[i].ScaleX = scales[i].ScaleY = 1.0;
                }
                else
                {
                    dots[i].Opacity = 0.5 + 0.5 * wave;
                    var scale = 0.9 + 0.12 * wave;
                    scales[i].ScaleX = scales[i].ScaleY = scale;
                }
            }
        }

        private void Poll()
        {
            var theme = ReadLightTheme();
            if (theme != lightTheme)
            {
                lightTheme = theme;
                RefreshVisuals();
            }

            Place();
        }

        private static bool ReadLightTheme()
        {
            try
            {
                var value = Registry.GetValue(
                    @"HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize",
                    "SystemUsesLightTheme",
                    0);
                return value is int && (int)value != 0;
            }
            catch
            {
                return false;
            }
        }

        private void Place()
        {
            if (handle == IntPtr.Zero) return;

            var tray = Native.FindWindow("Shell_TrayWnd", null);
            if (tray == IntPtr.Zero)
            {
                if (IsVisible) Hide();
                return;
            }

            Native.RECT rect;
            if (!Native.GetWindowRect(tray, out rect)) return;

            var height = rect.Bottom - rect.Top;
            if (height < 12)
            {
                // Auto-hidden taskbar: stay out of the way until it slides back.
                if (IsVisible) Hide();
                return;
            }

            if (!IsVisible)
            {
                Show();
            }

            var dpi = Native.GetDpiForWindow(handle);
            if (dpi == 0) dpi = 96;
            var scale = dpi / 96.0;

            var pillLeft = rect.Left + leftMargin;
            var pillTop = rect.Top + (height - PillHeight * scale) / 2.0;
            var x = (int)Math.Round(pillLeft - HaloPad * scale);
            var y = (int)Math.Round(pillTop - HaloPad * scale);
            var width = (int)Math.Round(WindowWidth * scale);
            var hgt = (int)Math.Round(WindowHeight * scale);

            Native.SetWindowPos(handle, Native.HWND_TOPMOST, x, y, width, hgt,
                Native.SWP_NOACTIVATE);

            if (!placed)
            {
                placed = true;
                Opacity = 1;
            }
        }

        private void Stop()
        {
            frames.Stop();
            watch.Stop();
        }
    }

    internal static class Program
    {
        [STAThread]
        private static void Main(string[] args)
        {
            try
            {
                Native.SetProcessDpiAwarenessContext(new IntPtr(-4));
            }
            catch
            {
                try { Native.SetProcessDPIAware(); } catch { }
            }

            var left = 10;
            for (var i = 0; i < args.Length - 1; i++)
            {
                if (args[i] == "--left") int.TryParse(args[i + 1], NumberStyles.Integer, CultureInfo.InvariantCulture, out left);
            }

            var app = new Application { ShutdownMode = ShutdownMode.OnMainWindowClose };
            app.Run(new DotWindow(left));
        }
    }
}
