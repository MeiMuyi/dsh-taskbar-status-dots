# dsh-taskbar-status-dots

A [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH) plugin
that keeps a small, iOS-style four-dot capsule on the left end of the Windows
taskbar while Harness is running — a glanceable status light for everything the
Harness is doing, without switching windows.

![Four dots on the left end of the Windows taskbar](assets/taskbar.png)

- **Blue** — at least one live session (subagents included) is working.
- **Green** — a session finished a turn in the last 20 seconds; it lights as
  blue goes out, so concurrent sessions still read at a glance.
- **Amber** — a session is blocked on you: a tool approval or an
  `ask_user_question` card is waiting for an answer.
- **Red** — a session's latest turn ended in an error; held for 30 minutes, or
  until that session starts a new turn.
- **All idle** — the dots dim and the capsule stays put at reduced opacity.

The capsule appears when Harness starts and exits with it. It is click-through,
adds no taskbar button, never takes focus, follows the system light/dark theme,
and has no interaction by design.

## Requirements

- Windows 10 or Windows 11, x64.
- .NET Framework 4.8 (part of every supported Windows install).
- DeepSeek Harness **0.2.2-rc.3** or newer. The plugin reads the live agent
  registry and session event feed, whose shapes can change across releases.

## Install

### From this repository (local folder)

1. Clone the repository somewhere permanent:

   ```sh
   git clone https://github.com/MeiMuyi/dsh-taskbar-status-dots.git
   ```

2. In DSH open **Settings → Plugins → Add plugin** and select the cloned folder
   (the one containing `package.json`).
3. Confirm the new row in Plugins, then restart DSH. The four dots should appear
   at the left end of the taskbar.

### Update

Pull the repository and restart DSH. The native helper is rebuilt only when you
run `./build.ps1`, so a pulled `bin/TaskbarDots.exe` is used as shipped.

### Uninstall

Disable or remove the bundle in **Settings → Plugins**. The helper process exits
with the plugin; nothing is written to the registry and no autostart entry is
created.

## Plugin market index

This repository publishes a DSH **plugin market index** so the plugin can be
installed from **Plugins → Discover**:

```
https://raw.githubusercontent.com/MeiMuyi/dsh-taskbar-status-dots/main/market-index.json
```

In DSH open **Plugins → Discover → Index sources → Add index source**, paste the
URL, then install **Taskbar status dots**. Friends can add the same URL.

> If your DSH has no **Discover** tab, enable the optional `plugin-market` bundle
> in your profile first; the market is index-driven and off by default in some
> compositions.

The index pins an exact Git commit. After changing the plugin, update
`versions[0].source.commit` (and `publishTimestamp`) in `market-index.json` and
push again, or add a new version entry.

## How it works

The bundle has a single Host half:

- It reads the live agent registry (`agent/status`, `agent/created`,
  `agent/disposed`) for "running", and the committed session event feed for
  approvals (`approval/asked` / `approval/decided`), `ask_user_question` calls
  (`tool/call` → `tool/result`), and turn endings (`turn/end` with
  `reason.kind === "completed"` for green, `"error"` for red).
- It aggregates every open session — across workspaces, subagents included — into
  four booleans and pipes them to a tiny native helper over stdin. The green lamp
  keys off the last completion time, so it survives the finishing session's
  disposal (subagents disappear immediately after their turn).
- The helper is a borderless, transparent, topmost, click-through WPF window
  (`bin/TaskbarDots.exe`, ~13 KB) that anchors itself to the taskbar's left end,
  follows taskbar moves and DPI changes, and watches the system theme.
- When the plugin unloads or Harness exits, the helper's stdin closes and the
  helper exits; it cannot outlive the app.

Windows 11 removed the deskband API, so no third-party app can embed controls
inside the taskbar. This plugin overlays the taskbar's left end instead, which
looks docked and leaves the taskbar's own buttons untouched (on the default
centered Windows 11 layout that area is empty).

## Configuration

The bundle row accepts optional settings in your profile's `cordis.patch.yml`:

```yaml
- id: taskbar-status-dots
  name: 'dsh-taskbar-status-dots'
  config:
    leftMargin: 10        # physical pixels from the taskbar's left edge
    errorHoldMinutes: 30  # how long a failed turn keeps the red lamp lit
    doneHoldSeconds: 20   # how long a completed turn keeps the green lamp lit
```

## Build the helper from source

`bin/TaskbarDots.exe` is committed so the plugin installs without a toolchain.
To rebuild it after editing `helper/Program.cs`:

```powershell
./build.ps1
```

The script compiles with the .NET Framework `csc.exe` shipped with Windows, so no
SDK or package restore is involved.

## Limitations

- Overlays the taskbar rather than embedding into it; on a left-aligned taskbar
  or one with a widgets/weather section at the far left, move `leftMargin` past
  those controls.
- Anchored to the primary taskbar. With taskbar auto-hide, the capsule hides
  while the taskbar is tucked away.
- **Green** fades after 20 seconds; it reports "something finished", not which
  session.
- A failed **turn** lights red. Tool errors that the model recovers from light
  nothing.
- Exclusive full-screen apps may cover the capsule.
- No hover, click, or dismissal; by design it only reports.

## Compatibility

Built and tested against DSH `0.2.2-rc.3` on Windows 11. The plugin depends on
`ctx.agents`, `agent/status`, `session/event`, and the `approval/*` and `tool/*`
session event vocabulary; breaking changes there can require updates.

## License

[MIT](./LICENSE)
