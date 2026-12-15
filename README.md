# dsh-taskbar-status-dots

A [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH) plugin
that keeps a small, iOS-style four-dot capsule with a VPN label on the left end
of the Windows taskbar while Harness is running — a glanceable status light for
everything the Harness is doing, without switching windows. Every element can
be switched on or off from the plugin's page.

![Four status dots and a VPN label on the left end of the Windows taskbar](assets/taskbar-vpn.png)

- **Blue** — at least one live session (subagents included) is working.
- **Green** — a session finished a turn in the last 20 seconds; it lights as
  blue goes out, so concurrent sessions still read at a glance.
- **Amber** — a session is blocked on you: a tool approval or an
  `ask_user_question` card is waiting for an answer.
- **Red** — a session's latest turn ended in an error; held for 30 minutes, or
  until that session starts a new turn.
- **VPN** — an iOS-style `VPN` label at the right end of the capsule. It is on by
  default and reports state through text brightness only: gray when no VPN is
  detected and bright (white in dark themes, black in light themes) when a
  Windows VPN/RAS connection, a VPN-like network adapter (WireGuard, OpenVPN/TAP,
  Tailscale, Clash/Mihomo TUN, …), or a loopback system proxy such as FlClash is
  active. It adds no accent color, so it cannot be mistaken for the four DSH
  dots.
- **All idle** — when no visible DSH dot is active, the dots dim and the capsule
  dims as a whole; the VPN label stays gray or bright according to VPN state. If
  only the VPN label is shown, the capsule follows VPN state instead.

The capsule appears when Harness starts and exits with it. It is click-through,
adds no taskbar button, never takes focus, follows the system light/dark theme,
and has no interaction by design.

## Plugin page settings

Open the **Plugins** page in the sidebar, select **Taskbar status dots**, and use
the **Display elements** section to switch each of the
four dots and the VPN label on or off. The switches are saved to the plugin's
profile configuration and apply to the capsule as soon as they are saved.
Turning **VPN label** off restores the original four-dot capsule; turning every
element off hides the capsule completely.

## Requirements

- Windows 10 or Windows 11, x64.
- .NET Framework 4.8 (part of every supported Windows install).
- DeepSeek Harness **0.3.0-rc.1** or newer. The plugin reads the live agent
  registry and session event feed, whose shapes can change across releases.

## Install

### From this repository (local folder)

1. Clone the repository somewhere permanent:

   ```sh
   git clone https://github.com/MeiMuyi/dsh-taskbar-status-dots.git
   ```

2. Install the folder's dependency (`@deepseek-ai/schemastery`); a local link
   install links the folder but does not install its dependencies:

   ```sh
   cd dsh-taskbar-status-dots
   pnpm install
   ```

3. In DSH open the **Plugins** page in the sidebar, then **Add plugin**, and
   select the cloned folder (the one containing `package.json`).
4. Confirm the new row in Plugins, then restart DSH. The capsule, including the
   VPN label, should appear at the left end of the taskbar.

### Update

Pull the repository, run `pnpm install` when dependencies changed, and restart
DSH. The native helper is rebuilt only when you run `./build.ps1`, so a pulled
`bin/TaskbarDots.exe` is used as shipped.

### Uninstall

Disable or remove the bundle on the **Plugins** page. The helper process exits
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

The bundle has a Host half that feeds the native helper and a small Client half
that renders the display switches on the plugin's page:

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
  (`bin/TaskbarDots.exe`, ~16 KB) that anchors itself to the taskbar's left end,
  follows taskbar moves and DPI changes, and watches the system theme. It receives
  an `--show` bitmask and later `show` lines over stdin, and lays out only the
  enabled elements.
- The helper independently samples VPN state once per second from local
  Windows state: the current user's system proxy settings and active network
  interfaces. A loopback system proxy, an active PPP/RAS link, or a VPN-like
  adapter turns the label bright; no traffic is sent to the VPN or anywhere else.
- When the plugin unloads or Harness exits, the helper's stdin closes and the
  helper exits; it cannot outlive the app.
- If the helper exits unexpectedly, the Host restarts it within about five
  seconds.
- The Client half registers the **Display elements** section in the Plugins
  page's bundle-config slot. It loads and saves the five `show*` switches through
  a local `/api/taskbar-status-dots` route; a save updates the volatile profile
  fields through the config editor, and the Host forwards the new mask to the
  helper without restarting, so pending approvals and error holds survive.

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
    showRunning: true     # blue dot: a live session
    showDone: true        # green dot: a turn just completed
    showWaiting: true     # amber dot: waiting for your answer
    showError: true       # red dot: a failed turn
    showVpn: true         # VPN label
```

The five `show*` fields are the same switches as the **Display elements** section
on the plugin page. They are volatile: changing them updates the capsule in place
rather than restarting the plugin.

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
- **VPN** is detected heuristically from local Windows state: an active PPP/RAS
  link, a VPN-like adapter name/description, or an enabled loopback system proxy.
  A client that only exposes a SOCKS port without setting the system proxy or
  creating an adapter will leave the label gray.
- **Green** fades after 20 seconds; it reports "something finished", not which
  session.
- A failed **turn** lights red. Tool errors that the model recovers from light
  nothing.
- Exclusive full-screen apps may cover the capsule.
- No hover, click, or dismissal; by design it only reports.

## Compatibility

Built and tested against DSH `0.3.0-rc.1` on Windows 11. The plugin depends on
`ctx.agents`, `agent/status`, `session/event`, and the
`approval/*` and `tool/*` session event vocabulary; breaking changes there can
require updates.

## License

[MIT](./LICENSE)
