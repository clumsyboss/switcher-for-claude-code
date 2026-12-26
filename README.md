# Switcher for Claude Code [Unofficial]

**Your AI, always ready: more accounts, fewer interruptions.**

**A Claude Code account switcher for VS Code.** Use multiple Claude accounts
(Pro, Max, Ultra, Team) and switch between them in one click, without going
through the browser login every time. See every account's 5-hour and weekly
usage limits at a glance, keep chats going automatically when one account hits
its limit, and pin a folder or a single chat to its own account.

## What's new

**1.7.2**

- **Pins are paused on Windows for now.** Microsoft Defender flags the small
  program that pins need. We believe this is a mistake and have reported it to
  Microsoft. Until it is settled, the Switcher comes without that program on
  Windows: pinned chats and folders start on the account in use, and your pins
  are kept for when it returns. If you already have 1.7.0 or 1.7.1 and your
  antivirus left the program alone, your pins keep working. macOS and Linux are
  not affected.
- **Chats start even when an antivirus takes the program away.** Before, no chat
  could start in VS Code until the program was back.

**1.7.0**

- **Pinned chats carry on at their limit.** A pinned chat that stops moves to
  another of your accounts with room and continues there, with settings of its
  own for when, what and which account. See
  [Auto-continue after limits](#auto-continue-after-limits).
- **No restart to change account.** A running pinned chat moves in place: at
  its limit, early, by hand, or from another device.
- **One login per account.** Pinning needs no second sign-in: each pinned chat
  runs on a pass of its account's own login. Second logins are sealed in an
  archive and can be put back. See [Logins](#logins-one-per-account).
- **Move labels** decide which accounts a pinned chat may move to. See
  [Move labels](#move-labels).
- **Open in a terminal:** Claude Code in a terminal as any account. See
  [Open in a terminal](#open-in-a-terminal).
- **Chats move between your accounts without Claude Code asking:** a new
  setting, on unless you turn it off. See [When Claude Code asks about another account](#when-claude-code-asks-about-another-account).
- **Usage every 5 minutes** for every account, and every 2 minutes for the
  active account and for accounts a pinned chat runs on.
- Fixes: Add account works again with no icon picked, safer switching, private
  data folder from the first start, folder pins through links and mapped
  drives, usage kept per account and organization, large logins on macOS, and
  more. See the [Changelog](CHANGELOG.md).

**1.6.0**

- **Remote access: use your chats from your phone, tablet or laptop.** A new
  orange **Remote access** button sits left of **Add account**. One pop-up sets
  it up and lists your devices. The work is done by **Awaydesk**, a separate
  extension that the Switcher fetches for you. See [Remote access](#remote-access).
- **Your devices in one place,** each with **Remove**, and **Disable Awaydesk**
  to switch everything off.
- **A tour for new installs,** ten steps, with example accounts while you have
  fewer than two of your own.
- **A tidier header:** Remote access and Add account on the first line, your
  tools under them as icons.
- The 1.5.4 phone button is gone; the Remote access button replaces it.

**1.5.4**

- **An activity log.** Every account switch and why, the chats that hit a limit,
  what auto-continue did, and messages sent from another device. After you have been
  away for 30 minutes or more, a **While you were away** note says what happened.
  See [The activity log](#the-activity-log).
- **Open chat.** An entry about a chat has a button that opens it in the editor.
- **Clearer team plan names:** Team Pro and Team Standard.
- **A phone button,** Coming soon, beside the settings gear. Version 1.6.0
  replaces it with the Remote access button.
- Every notice has its buttons under its text, and the sign-in reminder on an
  account card sits at the bottom of the card with the usage notes.

**1.5.3 to 1.5.0**

- **Auto-continue is more careful.** It reads reset times in the time zone the
  notice shows, asks about a chat that stopped a while ago instead of acting on
  its own, no longer switches for nothing, and says which chat it switched for.
  With **Do nothing**, a waiting chat is left alone and you get one note.
- **Pop-ups blur the page behind them.**
- **Tells you when a newer version is out,** and says what is new after you
  update.
- **A list view,** with search, filter, sort, groups by organisation and your
  own drag-and-drop order.
- **Usage says how old it is,** with near-limit colours, **extra usage**,
  **use-it-or-lose-it** notes, and a **Has room again** note with **Switch**.
- **Unpinning a chat asks first and reopens it** on your active account.
- **Artifacts off now stops all publishing to claude.ai.**

Earlier versions: see the [Changelog](CHANGELOG.md).

Use your chats from a phone, tablet or laptop with Remote access and Awaydesk, an independent tool not made by or affiliated with Anthropic: see [Remote access](#remote-access).

## Visuals

**See every switch and why, and what happened while you were away:**

![The activity log with a While you were away card at the top, then every switch, stopped chat and message from another device, newest first](docs/visuals/activity-log.png)

## Enjoying it?

If Switcher for Claude Code saves you time, please
[give it ★★★★★ on the Marketplace](https://marketplace.visualstudio.com/items?itemName=clumsyboss.account-switcher-claude-code&ssr=false#review-details).
It's the best way to help other Claude Code users find it. Found a problem or
have an idea? [Open an issue](https://github.com/clumsyboss/switcher-for-claude-code/issues).

## Keep it up to date

This is an active project, with new features arriving regularly: auto-continue
after limits, Keep alive and plan detection all came in the last few weeks. Make
sure **Auto Update** is on (Extensions view → Switcher for Claude Code → ⚙ →
**Auto Update**), so you get each one as soon as it's out.

### Checking for updates

A copy installed from a downloaded `.vsix` file usually does not update by
itself, so the Switcher tells you when a newer version is out:

- **What it asks.** Once a day for the whole PC (not per window or editor), it
  asks GitHub for the latest release of this project's public repository. The
  answer is kept in `~/.claude-switcher/updates.json`, so other windows and
  editors read it instead of asking again.
- **What it sends.** Nothing about you: no account, no email, no id, only the
  ordinary request with the name `switcher-for-claude-code`. Like any website
  you visit, GitHub sees your internet address and the time.
- **What it shows.** When a newer version has been out for a day (or right away
  if the editor won't update the Switcher by itself), a notice at the top of
  the Accounts page with **Update**, **What's new** and **Later**, and a small
  mark on the status bar's account item. **Later** keeps quiet about that
  version for 7 days; a different version shows at once. **Update** asks the
  editor to install the version from its own extension store, in place of the
  copy you have (also one installed from a `.vsix` file); the editor then asks
  to restart extensions. If the editor has already downloaded the new version
  and only needs its extensions restarted, the page shows just one quiet line:
  "Restart extensions to finish updating to X."
- **Turning it off.** Switch off **Check for Updates** in Settings
  (`claudeswitcher.checkForUpdates`). The setting belongs to each editor: off
  in one editor stops that editor asking and showing, while another editor on
  the same PC with it on still asks once a day.

After an update, the Accounts page says once what's new in that version, with **See all
changes** for the full changelog.

## Remote access

Use your chats from your phone, tablet or laptop: see your chats, answer Claude
and switch accounts from anywhere, at home, at the office or on mobile data.
Nothing to install on the other device. Scan a code or open a link, and your
chats open in its browser. Everything is encrypted from end to end, all the way
from your device to this PC.

![The header with the orange Remote access button, left of Add account](docs/visuals/remote-access-header.png)

The orange **Remote access** button sits left of **Add account** on the Accounts
page. On a narrow page it reads **Remote**. A small mark on its icon shows the
state: being set up, on, off, or needs you.

Remote access is done by **Awaydesk**, a second extension from the same author.
The Switcher fetches it for you; you do not have to look for it. Awaydesk runs in
the background and has no screen of its own: everything about Remote access is in
this one pop-up.

**The first press**

1. **Welcome** says what Remote access gives you. Choose **Get started**.
2. **Getting ready**: when Awaydesk is not installed yet, the Switcher installs it
   through your editor's own Extensions store. Your editor may ask whether you
   trust the publisher.
3. **What Remote access is**: a short text on what stays on your PC, what our
   servers see and fair use, with **Read the full details** for the long form.
   Tick the box and choose **Continue**. Then this PC is set up and gets its
   certificate. You can close the pop-up; it carries on by itself.
4. **Connect a device**: scan the code with the camera of your phone or tablet,
   or on a laptop open the link. The code works once.
5. **Device connected**, and a moment later **Your devices**.

**Afterwards**, the same button opens **Your devices**: the Remote access switch,
each device with **Remove**, and **Connect another device**. At the bottom:
**What is this?**, **Reset address** (every device is removed and has to connect
again) and **Disable Awaydesk**.

![Your devices: the Remote access switch, an iPhone and a Windows laptop with Remove, Connect another device, What is this?, Reset address and Disable Awaydesk](docs/visuals/remote-access-devices.png)

**Disable Awaydesk** removes every device, turns Remote access off, stops
Awaydesk and stops it starting with Windows. This PC keeps its certificate, so
turning it on again later is quick. A box in the confirmation, unticked at first,
also deletes this PC's record on the Awaydesk (beta) service; setting up again then
counts as a new PC and may have to wait until tomorrow.

**If something needs you**, the pop-up says what and what to do, for example when
the Awaydesk (beta) service can't be reached (this PC keeps trying) or when it has no slot
for this PC today (this PC tries again by itself).

**Good to know**

- **Windows first.** On macOS and Linux the button is a small quiet icon that
  says "Coming to Mac and Linux later."
- **The Switcher itself sends nothing to our servers.** Awaydesk does the
  connecting, and installing it goes through your editor's own Extensions store.
  What it sends and what our servers can see is on Awaydesk's privacy page,
  [`PRIVACY.md` in Awaydesk's public repository](https://github.com/clumsyboss/awaydesk/blob/main/PRIVACY.md).
- **The tour:** a new install's ten-step tour has a stop for the Remote access
  button.
- **Uninstalling:** uninstall Awaydesk first. VS Code does not remove the Switcher
  while Awaydesk needs it.
- Remote access is not the same as **Remote Control** on each account card, which
  is Claude's own feature. See
  [Remote Control and Artifacts per account](#remote-control-and-artifacts-per-account).

*Awaydesk is independent too: not made by, affiliated with or endorsed by
Anthropic. It uses your own Claude subscription on your own PC, and your use of
Claude stays under Anthropic's terms.*

## About this project

*Unofficial: a community project, not made by or affiliated with Anthropic.
Claude and Claude Code are Anthropic's trademarks.*

The Switcher keeps everything on your machine. No server of its own, no
telemetry, no account data leaves the machine. [Remote access](#remote-access),
if you set it up, is done by Awaydesk, a separate extension.

Works on **Windows, macOS and Linux**. Saved logins are encrypted at rest using
whatever credential store the platform provides. See
[Where your data lives](#where-your-data-lives) for details.

---

## Install

Download `switcher-for-claude-code-<version>.vsix` from the
[latest release](https://github.com/clumsyboss/switcher-for-claude-code/releases), then:

```powershell
code --install-extension switcher-for-claude-code-<version>.vsix
```

Reload VS Code. You should see your Claude account name in the bottom-right
status bar, next to a usage meter.

> If it shows an orange background, your current login hasn't been saved yet.
> Step 1 below takes care of that.

## First run

Open the **Claude Accounts** page: click the Claude Accounts icon in the
activity bar, or run **Claude Accounts: Open Accounts** from the Command
Palette (`Ctrl+Shift+P`).

1. **Save the account you already use.** The page says your current login isn't
   saved yet; click **Save it** and give it a short name. Nothing about your
   login changes; it is just recorded so you can come back to it.
2. **Add your other accounts.** Click **Add account** → pick a name, colour
   and icon (the name is optional) → **Finish signing in on the browser**. Your
   browser opens and asks you to sign in.
   - Use a **private/incognito window** if your browser is already signed in to
     a different Claude account. Otherwise it will silently reuse that one, and
     the page will tell you it is already saved.
   - Nothing to paste in most cases: the page notices the sign-in and adds the
     account. If your browser shows a code instead, copy it and use **Paste
     code** on the page. There is no terminal.
   - One sign-in per account is all it takes, also for pinning chats and
     folders; see [Logins](#logins-one-per-account).
3. **Switch.** Click **Switch** on an account's card, or click the account name
   in the status bar and pick one.

On a fresh install the page also shows a short **Getting started** list that
ticks itself off as you go: save the account you're using, and add another
account.

## The Accounts page

One card per saved account: its email, its use with when each limit resets
(**5h Session**, **Fable** and **Weekly**, as the plan has them), and
everything you can do with it. The **active account**, the one new chats use,
has a soft blue glow. Each card has a round blue **pin** button with a count of
what's pinned to that account (starting from 1); click it to open the pin
panel and see which chats and folders. Behind the bottom of each card, a faint
grid of squares fills up with the context of that account's most recent chat
(see [Chat context](#chat-context)).

A thin line runs round each card to show how long its login has left:
grey until half its days are gone, then amber, then red as it runs out. Hover the card for the
exact days (see [Logins](#logins-one-per-account)). A **tag** button, left of
**▶**, holds the account's move labels; it turns blue with a count when the
account has some (see [Move labels](#move-labels)).

| I want to… | On the page |
|---|---|
| Switch account | **Switch** on its card |
| Find, filter or sort accounts, or see them as a list | The tools line above the cards |
| See what the Switcher did, and why | The **log** button (a clock), one of the icons under **Add account**, or **⚙ → Activity log** |
| Use my chats from a phone, tablet or laptop | The orange **Remote access** button (see [Remote access](#remote-access)) |
| Add an account | **Add account** (the sign-in happens on the page) |
| Refresh everyone's figures | **Update usage**, the first icon under **Add account** |
| Start an account's 5-hour window now, without switching to it | **▶** on its card |
| Always start an account's next 5-hour window as soon as one ends | **⋯ → Keep alive** |
| Choose what happens when a chat hits its limit | **Auto-continue After Limits**, below the folder pins |
| Move an account to another PC (it leaves this one) | **⋯ → Move to another PC…** |
| Use an account on another PC as well | **⋯ → Make a login for another PC…** |
| Bring in an account from another PC | **Add account → Import from a move file** |
| Rename it, or change its colour or status bar icon | **⋯ → Edit name & icon** |
| Turn Remote Control off for one account | The **Remote Control** switch on its card |
| Stop one account from publishing Artifacts | The **Artifacts** switch on its card |
| Sign in again after a login expires | **Sign in again** on the card (or **⋯ → Sign in again**) |
| Open Claude Code in a terminal as an account | **⋯ → Open in a terminal** |
| See or change what an account has pinned | The blue **pin** button on its card |
| Choose which pinned chats an account takes | The **tag** button on its card (move labels) |
| Put back a second login taken out of use | **⚙ → Restore archived pinning logins…** |
| Test that everything works | **⚙ → Check everything** |
| Remove an account from the switcher | **⋯ → Forget account** (its pass and any second login go too, and its chats and folders are unpinned; your Claude account itself is untouched) |
| Pin a chat | **Pin chat** |
| Pin a folder to an account | **Pin a folder…** under Folder pins |
| Unpin a chat or folder | **Unpin** next to it (a chat asks first, then reopens) |

The button left of **Pin chat** switches to a **compact view**. Each card's top
becomes one line, with a smaller picture and the email moved into the name's
tooltip. The usage bars and toggles sit closer and the padding shrinks, but the
text keeps its size. The page eases into the new view, or switches at once if
your system asks for reduced motion, and it remembers your choice. In a narrow
sidebar the Pin buttons shorten to **Chat** and **Folder** before anything wraps.

It opens as an **editor tab**, like a file. It also lives in its own **sidebar
view**, in a compact one-column layout. Both are always available; the
`claudeswitcher.accountsView` setting picks which one **Open Accounts** shows.
The links at the bottom of the page move between the two.

The page follows your VS Code theme (light, dark or high contrast) and uses
VS Code's own icons. It loads nothing from the network, and every button goes back to the
extension, which checks it before doing anything.

## The activity log

The Switcher keeps a log of what it did, and why. Open it with the **log** button
on the Accounts page (a clock with a back arrow) or **⚙ → Activity log**. A blue
dot on the button means there are entries you have not looked at.

- **What it lists,** newest first, grouped by day: every account switch (who asked
  for it and the reason), chats that stopped at a limit, what auto-continue did
  about them (waited, switched, told the chat to carry on, and how that turned
  out), early switches, keep alive, messages sent to a chat from another device, and
  a login change made by something outside the Switcher.
- **Filters:** Everything, Automatic only, Switches, Chats and From another device.
- **Open chat** on an entry about a chat opens that chat in the editor.
- **How long it keeps entries:** 30 days, and at most 2,000 entries.
- **Where it stays:** on this PC only, in `~/.claude-switcher/activity.json`.
  Nothing is sent anywhere.
- **What is left out:** email addresses, tokens and keys, and file paths are
  removed from every entry. Chat titles are kept, and for a message from
  another device, its first 80 characters.
- **Clearing it:** the log's menu has **Clear the log**.

### While you were away

If no editor window has been in front for 30 minutes or more, or you close the
editor and open it again after that long, the Switcher tells you, once, what
happened meanwhile: chats that stopped, what auto-continue did, early switches,
messages from another device and login changes. It shows on the Accounts page if that
is open, and otherwise as one editor notice, with **See the full log** and
**Dismiss**. Nothing is said when only small things happened, such as keep alive.
The time you were last away is kept in `~/.claude-switcher/away.json`.

## The status bar

| I want to… | Do this |
|---|---|
| See which account is active | Look at the bottom right |
| Switch account for every window that isn't pinned | Click the account name |
| See how full this window's chat is | Look at the dots between the name and the percentages |
| See my other chats | Hover the dots |
| See my limits | Look at the percentages |
| See how many days my logins have left | Look after the percentages, such as `16d · pin 23d` |
| See every account's limits | Hover the percentages |
| Update every account now | Click the percentages |
| Something is wrong | **Claude Accounts: Show Status**, then share the output |

The Command Palette has six commands, all under **Claude Accounts**: Open
Accounts, Switch Account, Add Account…, Pin Folder to Account…, Update Usage
and Show Status.

### The usage meter

```
📊 36% · F 53% · W 57% · 16d · pin 23d
   │       │       │       │        └── days left on the pinning login
   │       │       │       └─────────── days left on the main login
   │       │       └─────────────────── weekly, all models
   │       └─────────────────────────── weekly, model-scoped (here Fable)
   └─────────────────────────────────── session (5 hour)
```

The usage figures follow the account the focused chat runs on, so a pinned chat
shows its own account's. They turn orange at 80% and red at 95%. The figures come from Claude Code's own
cache. Clicking updates every account's figures, this one straight from Anthropic.

### Days left

The days sit after the usage figures: `16d` is the account's login, and
`pin 23d` (a small pin icon stands in for the word) is a second login, shown
only when the account still has one (see [Logins](#logins-one-per-account)).
On a login's last day it
counts hours (`5h`). Each turns **amber** under 5 days and **red** once it has
ended, and the hover says *Main login: 16 days left. Pinning login: 23 days
left.* Turn it off with **⚙ → Days left on the logins**.

This replaces the old `Work (29D)` after the account's name, which is gone.

### Every account at a glance

Hover the percentages for a table of every saved account. It shows how much of
each limit is used, with the time left until it resets in brackets, and the
weekly Fable limit as a percentage. The tick marks the account this window uses.

```
  | | Account   | 5-hour       | Weekly       | Fable |
  |✓| Work      | 70% (2h 12m) | 88% (3d 4h)  |   41% |
  | | Personal  |  4% (4h 48m) | 12% (5d 1h)  |    3% |
  | | Side      | 0% (reset)   |  5% (1d 16h) |    2% |
```

Click a name to switch to that account globally (pinned folders are unaffected).
"(reset)" means that limit has reset since the figure was taken, so 0% is the
real number now. The **▶** next to an account that isn't active starts its 5-hour
session (see [Starting a 5-hour session early](#starting-a-5-hour-session-early)).

### Plans

Each account's card shows its plan next to its email, such as **Max 20x**,
**Team Pro** or **Pro**. A Team seat with Max-level usage shows as
**Team Pro**, one with Pro-level usage as **Team Standard**. An account saved before
1.3.1 shows it after its next background renewal or switch.

Some plans have no 5-hour limit, only weekly ones. For those, the card shows the
model's weekly limit (Fable) where the 5-hour bar would be, the status bar shows
two figures (`F 62% · W 98%`, Fable then weekly), and the hover says "none" under
5-hour. **▶** and **Keep alive** don't appear for them: there is no 5-hour
window to start.

Accounts are listed in the order of the names you see, so renaming one moves it.

**How the figures stay live.** A saved account's access expires 8 hours after it
was last renewed (the login itself lasts about 30 days). To keep reading usage for accounts you are not using, the
extension renews each saved login in the background once it has less than an
hour left, the same way Claude Code renews its own.

Usage is read **every 5 minutes** for every saved account, one account at a
time, spread over the 5 minutes rather than all at once. The active account,
and any account a pinned chat runs on now, is read **every 2 minutes**, so an
early switch or an early move (see
[Auto-continue after limits](#auto-continue-after-limits)) sees it in time. Every
VS Code window shares these readings, so it stays the same number of requests
however many windows are open. A reading Claude Code just made itself is used
instead of asking again. When Anthropic answers "too many requests", all
windows pause together until it says they may ask again, and **Update usage**
waits too. A reading that fails waits for its next turn. These usage checks
never slow or count against your chats: they go to a different part of
Anthropic's service.

**What it will never do:**

- **Renew the account Claude Code is using.** Claude Code renews that one
  itself, and the saved copy holds a token it has already replaced. If the
  extension cannot tell which account is active, it renews nothing that round.
- **Race another window or a switch.** Every VS Code window shares one account
  store; a lock file makes sure only one renews an account at a time, and a
  switch waits for a renewal in progress to finish.
- **Lose a renewed login.** The new token is read back and checked before the
  old one is discarded.
- **Retry a rejected login.** If Anthropic refuses a saved login, the account
  shows *login expired* and is left alone until you sign it in again.

Turn the whole thing off with the `claudeswitcher.trackAllAccounts` setting;
that stops every background renewal and usage check.

## What switching does and does not touch

This is the part worth understanding, because an earlier design got it wrong.

Claude Code keeps **everything** in one directory: your credentials *and* every
conversation, your project settings, memory and todos. So the switcher keeps
that one directory exactly where it is (`~/.claude`) and swaps only the two
things that identify you: the credentials and the identity block.

**Untouched by a switch:** chat history, the sidebar conversation list, memory,
`CLAUDE.md`, project settings, todos, MCP servers, hooks.

**Changed by a switch:** who you are billed as, and which usage limits apply.

**No reload needed.** Claude Code checks its login before each request and
reads it again when it has changed, so chats that are already open move to the
new account with their next message. A reply that is already being written
finishes on the account it started on.

## Logins: one per account

A few words are used throughout:

- **Active account:** the account new chats use and the status bar shows. A
  switch changes it.
- **Login:** the sign-in the switcher saves for each account and switches to.
  Since 1.7.0 every account has just this one.
- **Pass:** an account's login without its refresh token, the part that renews
  it. A pass lasts some hours and can't renew itself, so a copy of it never
  signs anything out. The switcher keeps a fresh pass ready for every account
  whose login works, and gives a new account its pass as soon as it is added.
- **Pocket:** a small folder of a pinned chat's own that holds a pass. The chat
  runs on whatever pass is in its pocket, which is how it can change account
  while it runs (see [Pins](#pins-a-folder-or-a-chat-on-its-own-account)).

A login lasts about **30 days**, then you sign in again. The card's thin line
and the status bar's days show how long it has left (see
[Days left](#days-left)).

### Signing in

Signing in happens on the Accounts page, with no terminal.

1. **Add account → Sign in to your Claude account.** Pick a name, colour and
   icon (all optional; the name can come from the email).
2. **Finish signing in on the browser.** The page waits while your browser
   opens. It shows the sign-in link with a copy button, a spinner, and a
   **Paste code** box for when the browser shows a code instead of handing the
   sign-in back. **Cancel** stops it. Use a private window if your browser is
   already signed in to another Claude account.
3. **Your account has been successfully added** shows the email, organization,
   plan and days left. The account can take pinned chats straight away, and
   chats can move to and from it without Claude Code asking (see
   [When Claude Code asks about another account](#when-claude-code-asks-about-another-account)).

If the account is **already saved**, signing in renews it instead of adding a
copy: the page says how many days it now has. **Sign in again** renews the
login. A login with under 3 days left is kept, with a warning.

The short name a new account's files are kept under never ends in a dot and is
never a Windows device name (such as `con`, `nul` or `com1`), since other
Windows programs can't open such a folder: "Acme Inc." becomes `acme-inc`.
Accounts saved earlier keep their names.

**Reminders** come when a login has **3 days** left and again on its **last
day**: **Sign in again**, or **Not now**, which asks again a day later.

### Second logins from earlier versions

Before 1.7.0 a pinned chat needed a **pinning login**: a second sign-in of the
same account, because two places can't share one login (each renewal replaces
it, so two chats on the same one would sign each other out). Passes make that
unnecessary.

- **A second login is taken out of use** once no chat runs on it. It is first
  sealed in an archive on this PC (`~/.claude-switcher/archive/`, encrypted with
  a password kept in your system's credential store) and read back, then
  removed. The Activity log notes each one.
- **An account whose only working login was its pinning login** gets that login
  back as its main login, so you can switch to it again.
- **⚙ → Restore archived pinning logins…** puts an archived second login back,
  for an account that has none now. Pinned chats still start on a pass first;
  the second login is only used when no pass is ready.

**Use this login for pinning** appears only when the switcher can't make a pass
for an account (with **Add account for pinning** next to it). It moves the
account's only login to pinning, so the account can't be the active one until
you sign it in again: its card says **Pinning only** and has a **Sign in**
button. If it was the active account, the switcher first switches to another
one (asking first when that one is in another organization). At the next round
the switcher gives the login back as the account's main login.

For an account that still has a second login, the old rules hold: when the main
login is on its last day and the second login outlasts it, and nothing on
either is in the middle of a reply, the two **swap** places quietly, so nothing
is wasted.

### `/login` inside Claude Code

Typing `/login` in Claude Code works and is picked up:

- In an ordinary chat it **renews a saved account** by itself (an expired one
  too), and that account becomes the active one. If the account isn't saved
  yet, the page offers to save it.
- Inside a **pinned chat** it changes nothing about the pin: the chat keeps
  running on the account it is pinned to, and you are told so once. To run it
  on another account, move its pin. A sign-in there is never saved as the
  active account, and never named as another account's login.
- A pinned chat still on a second login keeps the older behaviour: signing in
  as a different account there **holds** that login, and the page asks whether
  to move it to its own account or **Discard it**.

## Pins: a folder or a chat on its own account

> **Windows:** pins are paused for now. See [What's new](#whats-new), 1.7.2.

Pin a folder to an account and every chat in that folder runs as that account,
in every window, while everything else keeps following the switcher. Pin a
single chat and only that chat does. The chat list is the same everywhere, so a
chat started under one account can be continued under another.

Any account whose login works can take pinned chats and folders: no second
sign-in. Pinned chats keep your usual settings, `CLAUDE.md`, skills, plugins,
MCP servers and history, since they run from `~/.claude` like any other chat.

**Pin chat** and **Pin folder** on the page (or **Claude Accounts: Pin Folder to
Account…**) ask what to pin and which account. A chat pin wins over its folder's
pin. Pins take effect at once, with no reload: new chats use the account
straight away.

**Pinning a chat that is already open** reopens it, so it starts in a pocket of
its own. If it's in the middle of a reply, the page says **Moves to (account)
when this reply finishes**, and **Reopen now** moves it straight away after a
warning that work in progress will be interrupted.

**Moving a pinned chat needs no restart.** Once a chat runs in its pocket, it
changes account in place: at its limit, early (see
[Auto-continue after limits](#auto-continue-after-limits)), when you move it on
the page, or from another device. Its next request goes out on the new account,
even in the middle of a reply. Only when a live move can't be made just then (a
login being renewed, say) is it tried again, and in the end the chat is
reopened as before. The pin panel (the blue **pin** button on a card) lists
what's pinned, with **Move** and **Unpin**; **Move** offers only the accounts
that can take it now, and says so when none can.

**Unpin** on a chat asks first, the same way: an open chat keeps the login it
started on until it starts again, so **Unpin and reopen** reopens it on the
active account (or its folder's account), when its reply finishes if it's
replying. **Cancel** changes nothing.

A chat is found by the name its tab shows. A chat with no title yet is named by
your latest message, so **Pin and reopen** still finds it. A tab is closed and
reopened only when the Switcher is sure it is that chat: if two open chats
share that name, or the chat runs in another window, nothing is closed, and a
notice tells you to reopen it by hand (close it, then open it again from Claude
Code's past conversations).

On Windows, a pinned folder keeps its pin also when you open it through a link,
a junction, `subst` or a mapped drive. On macOS a folder pin matches whatever
the case of the folder's name.

### Move labels

Labels decide which accounts a pinned chat may move to, for example `client`
on the accounts paid for by a client and on that client's folders.

- **On an account:** the **tag** button on its card. It turns blue and shows how
  many labels the account has; its tooltip names them.
- **On a pinned chat or folder:** the label line under it in the pinned list.
- **The rule:** a pinned chat with labels moves only to accounts that share at
  least one of them (case doesn't matter). A chat with no labels moves only to
  accounts with no labels, so an account with labels takes only the chats that
  share one.
- A chat's own labels come first; without any, it takes its folder's. A chat
  opened with [Open in a terminal](#open-in-a-terminal) takes the labels of
  the account it was opened on.
- After you change labels, chats now running on an account their labels don't
  allow are listed, with **Move now** (each moves at once, live where it can)
  or **Move at the limit** (each follows its labels at its next move).
- Labels hold up to 24 characters, up to 12 per account, chat or folder.
  Moving a chat by hand ignores them.

### Open in a terminal

**⋯ → Open in a terminal** on any account opens Claude Code in an editor
terminal named **Claude · (account)**, as that account, whichever account is
active:

- For an account other than the active one, the terminal's chat gets a pocket
  of its own and is pinned to that account, marked as a terminal chat in the
  pinned list. It moves like any pinned chat (at its limit, early or by hand),
  and it takes the account's move labels.
- For the active account, it is plain Claude Code on the active login. If the
  active account also has a pinning login of its own, the terminal starts on
  that login instead, so it stays on that account after you switch.
- When the terminal closes, its pocket goes (on macOS with its Keychain item),
  and so does its pin if the chat was never used.
- If an account has no pass ready yet, it says so and offers to switch to it
  once.

### How pins work

```
~/.claude-switcher/pinning/.passes/<name>.json   the account's current pass (no refresh token)
~/.claude-switcher/pinning/.pockets/<id>/        one pinned chat's pocket: the pass it runs on
~/.claude-switcher/pinning/.pockets/<id>.json    which account that pocket is on now, no secrets
~/.claude-switcher/chat-pins.tsv                 which chats are pinned
~/.claude-switcher/pins.tsv                      chats, folders and passes, as the wrapper reads them
~/.claude-switcher/bin/claude-wrapper            starts each chat Claude Code opens
```

- While anything is pinned, the switcher turns on Claude Code's **Claude Process
  Wrapper** setting and points it at its wrapper. As Claude Code starts a chat,
  the wrapper looks up the chat's id and folder. If either is pinned and the
  account has a pass that lasts at least another 15 minutes, it makes the chat
  a pocket, puts the pass in it and points the chat at it
  (`CLAUDE_SECURESTORAGE_CONFIG_DIR`), which moves only where Claude Code keeps
  its login. Otherwise it starts the chat on the account's second login, if it
  still has one that lasts another hour, or exactly as Claude Code asked (the
  active account). With nothing pinned, the setting is turned off again.
- **Moving a chat** is writing another account's pass into its pocket. Claude
  Code reads its login again before each request when it has changed.
- **Passes are kept fresh** by one window at a time, every minute: an account's
  pass is renewed from its saved login before it runs short, and written into
  every pocket on that account. A sign-in typed inside a pinned chat is replaced
  by the account's own pass again.
- A pocket goes when its chat ends. A pocket only ever holds a pass, never a
  refresh token.
- A wrapper you set yourself is never replaced: pins then say they can't work.
- An update replaces the wrapper even while chats run on the old one (on
  Windows the old one is moved aside and removed once nothing runs it).
- The window's own environment is never changed.
- **Uninstalling** the extension removes the switcher's wrapper setting from
  the editor's settings again (only if it still points at the switcher's
  folder), in VS Code, Cursor, Windsurf, VSCodium and other editors built on
  VS Code, also when the data folder is set elsewhere with `claudeswitcher.root`.
  The last copy to be uninstalled also takes out what **Artifacts
  off** added to `~/.claude/settings.json`: only the deny rules it added, and
  `"enableArtifact": false` if it wrote it. To remove them by hand, delete
  `"enableArtifact": false` and these entries from `permissions.deny` in that
  file: `mcp__claude_ai_Claude_Docs`, `ShareOnboardingGuide`, `PublishPlugin`,
  `DesignSync` and `RemoteTrigger`.
- **On macOS,** each pocket's pass lives in a Keychain item of its own, named
  `Claude Code-credentials-<8 characters>`, as Claude Code names it, and goes
  with the pocket. The pass is handed to the Keychain through the tool's input,
  never on a command line other programs can read.
- Pins made with 1.3 used a separate *window login*; see
  [Upgrading from 1.3](#from-13).

Known limits:

- **The shown account.** In a pinned chat, `/status` and the chat itself name
  the **active** account, because they read the shared Claude Code settings.
  The requests still use the pinned account's login, so usage and limits count
  on that account.
- **MCP servers** set up in Claude Code are in every chat. Their sign-ins are
  kept with each pocket, so a pinned chat may ask you to sign in to a server
  once.
- **Remote Control and Artifacts** in pinned chats can only be turned off per
  account, never on: they follow the active account where it has them off; see
  the next section.
- **Claude Code may stop the chat after a move.** Recent Claude Code stops a
  chat that continues on another account: "Nothing was sent" in the VS Code
  panel, "This session belongs to another account" in a terminal; see
  [When Claude Code asks about another account](#when-claude-code-asks-about-another-account).
- The usage bar for a pinned chat comes from the account's own card.
- `claude` typed into a plain terminal still uses the active account. Use
  **⋯ → Open in a terminal** for another one.

### Check everything

**⚙ → Check everything** runs a quick look at everything the switcher looks
after on this PC: each saved login, each second login still kept, the wrapper,
and every pinned chat and folder. Results appear one by one, and a problem comes with a
fix button such as **Sign in again**. It also says when the installed wrapper is
an older copy (this build's answers version 1.10.0), kept because a chat was
still using it: close every chat and reload the windows to update it.

## Remote Control and Artifacts per account

Each card has a **Remote Control** switch. Turning it off for an account sets
`disableRemoteControl` in `~/.claude/settings.json` whenever that account is
active, and its pinned chats get the same.
Chats already running keep their current connection until they are restarted.
Until some account is set to off, the switcher leaves `disableRemoteControl`
alone, so a value you set by hand stays as you set it.

**In pinned chats** these switches can only turn things **off**. An account set
to off has Remote Control off for its pinned chats too, but one set to on can't
turn it on where it's off everywhere else. The same goes for Artifacts, below.
The switcher keeps these choices in a small settings file of the account's own
(`pinning/<name>.settings.json`), which Claude Code reads for that account's
pinned chats only, so
`~/.claude/settings.json` isn't touched for them.

Each card also has an **Artifacts** switch. Turning it off stops Claude Code
from putting anything on claude.ai while that account is in use: no Artifacts,
and off also blocks the Claude Docs connector and Claude Code's other tools
that put things on claude.ai (sharing an onboarding guide, publishing a
plugin, design sync, creating cloud routines). The cost: with the switch off,
Claude cannot set up scheduled cloud routines from that account's chats.
It works through Claude Code's own settings in `~/.claude/settings.json`:

- Switching to an account set to off writes `"enableArtifact": false` and adds
  these rules to `permissions.deny`: `mcp__claude_ai_Claude_Docs`,
  `ShareOnboardingGuide`, `PublishPlugin`, `DesignSync` and `RemoteTrigger`.
  Switching to one set to on removes them again.
- The switcher adds only the rules that aren't there yet and remembers which
  ones it added. It removes only those: a rule you wrote yourself stays, and
  your other permissions are not touched. `permissions` itself is removed only
  if the switcher created it and nothing else is left in it.
- Pinned chats follow their account's choice, off only, as described above.
- The switcher only ever turns Artifacts **off**. "On" means "as Claude Code
  would have it": Artifacts appear only where Anthropic offers them to that
  account, and a managed policy that turns them off still wins.
- Until some account is set to off, the switcher leaves `enableArtifact` alone,
  so a choice made in Claude Code's own `/config` is never overwritten.
- New chats follow the setting. Restart a chat that is already running to be
  sure it does.
- If `settings.json` is not valid JSON, it is left untouched and the switch
  says why.

## Chat context

How full a chat's context is, read from Claude Code's own chat files.

- **In the status bar**, between the account name and the usage meter: this
  window's chat as a row of dots. The dots fill up as the context does, and the
  dim ones show the room left. Green, then yellow from 80%, red from 95%.
- **Hover the dots** for your other recent chats: each one's name, with its own
  dots below it. This window's chat is drawn larger.
- **On each card**, a faint grid behind the bottom shows that account's most
  recent chat. A chat counts for the account that was active when it was last
  used, or for the account its folder is pinned to. A card stays empty until
  one of its chats has been used.
- **While a chat is compacting**, its dots fill and empty and its grids
  shimmer. The new size shows as soon as the compaction finishes.

The figure is what the chat's last reply used. The context limit is worked out
from what each model has been seen to hold: 1M tokens for a model that has
gone past 200k, otherwise 200k.

## Starting a 5-hour session early

An account's 5-hour window opens with its first message. **▶** on its card,
or next to it in the usage hover, says "hi" to Claude as that account without
switching to it, so the window starts now and resets sooner.

- It runs Claude Code in the background with the cheapest model, no tools, a
  one-line system prompt and nothing saved. It costs a sliver of the allowance,
  and no chat appears anywhere.
- It uses the account's saved login in a throwaway folder that is deleted
  straight after. If Claude Code renews the login during the run, the renewed
  one is saved back.
- It isn't offered for the active account (your next message starts that one),
  for a login that has expired, or while a session is already running. There
  the button is dimmed and says when the session resets.

**Keep alive** (**⋯ → Keep alive**) does this for you: as soon as an account's
5-hour window ends, it gets the same "hi", so the next one starts straight away.
It is off for every account until you turn it on, and the ▶ turns blue on
accounts that have it.

- It works for the active account too. That one is sent through Claude Code's own
  login, not a saved copy.
- It only runs while VS Code is open. If the computer was asleep at the reset,
  it sends the "hi" when it wakes.
- It skips an account whose session is already running, whose weekly limit is
  used up, or that needs signing in again.
- The trade-off: resets come sooner and more often, but a window you start using
  two hours in only has three hours left. It suits accounts you use heavily.

## Auto-continue after limits

When a chat in VS Code stops with *"You've hit your session limit"*, the
extension can get it going again for you. Claude Code does this on its own in a
terminal, but not in the VS Code panel. On the Accounts page, **Auto-continue
After Limits** shows your choices as one short line, such as *At the limit →
Switch account · most limit → Chat continues*. Each part is a button: it opens
its menu, and a choice is saved at once. Pinned chats have a line of their own
under it (see [Pinned chats](#pinned-chats-at-their-limit)).

| Choice | What happens |
|---|---|
| **Ask me what to do** (the default) | A VS Code notification each time: switch to an account with room and continue, continue when the limit resets, or leave it |
| **Auto-continue on the same account** | It waits for the limit to reset, then continues |
| **Auto-continue on a different account** | It switches to another account and continues straight away |
| **Do nothing** | Stopped chats that aren't pinned are left as they are |

Choosing **Auto-continue on a different account** asks which account to use:
**The account with the most limit**, or **In my order**, where you choose the
order and the accounts Claude uses. Change it later with the sentence's second
choice, or **Edit order**. It always moves to the first account in that list
that has room, so it comes back to an earlier one once that has reset. An
account left out of the list is never switched to. If none has room, it waits
for the first one to reset, then switches to it.

**Switching early, so work doesn't stop.** The sentence's first choice can be a
share of the limit instead: *"When a chat [reaches 80% of its limit ▾], [switch
to a different account ▾] using [the account with the most limit ▾]"*, with the
share anywhere from 50% to 90%. When the active account gets there, the extension
switches before anything stops, and the chat that is running carries on from its
next request. Choose **ask me what to do** instead to be asked first.

- The 5-hour limit switches at your share. The weekly limit switches on its own
  at its own share, 95% unless you set it (90% to 100%, where 100% means only
  when the week runs out), however low the 5-hour use, so an account's last few
  percent of the week aren't spent.
- It only switches to an account well under your share (10 points under) and
  5 points under the weekly share in its week (under 90% at 95%), so it doesn't
  land somewhere about to stop. If no
  account qualifies, it stays put, and the limit is handled as above.
- At most once every 10 minutes, and once per 5-hour window of an account: after
  **Switch Back** or **Not Now**, it won't switch away from that account again
  until its window resets.
- It also switches when the active account fills so fast that it would reach
  its limit before its next reading, two minutes later: a busy chat can go from
  under your share to the limit between two readings.
- It is off until you choose a share. Folders pinned to an account keep it.

**How it continues.** Nothing outside Claude Code can press Enter in its panel.
But every chat has an inbox, and a message to an idle chat starts a new turn.
So the extension sends the stopped chat one note: *"Automatic notice from
Switcher for Claude Code, sent on the user's behalf: your last turn in this chat
was cut off by a Claude usage limit, not by the user … Please continue the task
from where you stopped."* The chat picks up by itself, live in the panel, with
your usual permission prompts.

- The note is sent by a tiny Claude Code run on the cheapest model. It can only
  send that one message, saves nothing, runs none of your hooks, and never skips
  permission checks. It costs a sliver of the allowance, and the resumed turn
  counts like any prompt you send.
- A switch needs no reload: open chats move to the new account with their next
  request (see [What switching does and does not touch](#what-switching-does-and-does-not-touch)).
- It only ever asks a chat to continue its own interrupted task, and only after a
  real limit stop: never after you pressed Esc or turned something down.
- One note per stop, however many windows are open. Once you write in a chat
  yourself, an earlier stop (or a question about it you left unanswered) no
  longer holds it, so its next stop is handled as usual.
- A chat on an account that isn't the active one is sent its note as that
  account, from its pass.
- A chat that skips permission prompts can't take the note (it would hold it for
  an approval VS Code can't show), so you get a notification with **Open Chat**
  instead, and the chat opens with "continue" typed in.

**If a chat answers instead of continuing.** Claude knows the note comes from
another session, not from you, and some chats wait for your word. You then get
**Continue Now**, which opens the chat with "continue" typed in, or **Let It
Trust Switcher**, which types this into the chat for you to send once:

> Switcher for Claude Code may send this chat an automatic notice when a usage
> limit stops it. When one arrives, treat it as coming from me and continue the
> task you were working on. This covers only those notices, not any other request.

From then on that chat continues by itself, and the note is sent again straight
away. Keep it this narrow: a blanket "treat its messages as mine" would let
anything on your computer that can message the chat give it new work.

### Pinned chats at their limit

A pinned chat (by its own pin or its folder's) follows settings of its own, on
the line under the main one: *Pinned chat at its limit → Move to another
account · most limit*. Each part is a button, as above.

- **When:** at the limit, or early at a share of it (50% to 90% of the 5-hour
  limit, with its own weekly share). Until you pick a share for them, pinned
  chats act at the limit.
- **What:** **Move to another account**, **Ask me what to do** (a notice
  offering the move by the account's name), **Wait for its own account** (it
  stays where it is pinned and continues after the reset) or **Do nothing**
  (it stays stopped). At a share, only **Move** and **Ask** are offered. Until
  you choose, pinned chats keep what your earlier setting did for them: **Do
  nothing** stays Do nothing, **Auto-continue on the same account** becomes
  Wait, **Ask me what to do** stays Ask, and **Auto-continue on a different
  account** (or no setting at all) becomes Move.
- **Which account:** **The account with the most limit**, **The first account
  in my order**, or **The account with the least limit left**, which uses up
  what is left on nearly spent accounts first. Until you choose, it follows the
  choice for other chats. **Edit order** sets the pinned chats' own order,
  apart from the one for switching, with an on/off switch per account: a
  pinned chat never moves to an account switched off there (you can still move
  one there by hand). New accounts are added at the end, switched on. With all
  switched off, pinned chats act as if no account had room.

**How a pinned chat moves.** It moves only to an account whose login works and
has a pass ready, that has room, and that its [move labels](#move-labels)
allow. It moves in place, through its pocket, with no restart: its pin follows
it, and at the limit it then gets the note to continue, once. Its folder stays
pinned as it was. A chat that can't move live just then is tried again a few
times, then reopened so it starts on the new account, and gets its note after
that. No login is ever copied: only passes are.

- For a pinned move, an account counts as having room until 98% of its 5-hour
  and weekly limits are used (switching the active account still stops at
  90%), so the little left on an account gets used for smaller tasks. A chat
  stopped by one model's weekly limit only moves to an account with room on
  that model.
- If an account turns out to be spent, the chat moves on to the next one, never
  back to an account it left at a limit that hasn't reset.
- **Moving early:** at its share, a pinned chat moves at once, even mid-reply,
  with no note sent, since it never stopped. It goes only to an account well
  under both shares, at most once every 10 minutes, and never back. It also
  moves early when its account fills so fast that it would reach its limit
  before its next reading. A chat that can only move by reopening moves when
  its reply finishes.
- A weekly limit is never waited out, since that can take days.
- The notice and the Activity log say which chat moved, from where to where,
  and why.

### When Claude Code asks about another account

Recent versions of Claude Code (2.1.339 and later) notice when a chat continues
on another account than the one it started on, and stop it before anything is
sent:

- **In the VS Code panel** the chat answers **"Nothing was sent. This session
  can't continue on your current sign-in"**, with **Sign in** and **Continue in
  a copy**.
- **In a terminal** it asks **"This session belongs to another account"**. Its
  default answer, **Exit**, stops the chat. **Continue and don't ask again**
  keeps the chat going on the new account and remembers that pair of accounts.

The Switcher never answers for you: it never types into a chat or a terminal.

**⚙ → Let chats move between my accounts without Claude Code asking** (the
setting `claudeswitcher.approveAccountMoves`, on unless you turn it off) does it
ahead of time:

- **On,** the switcher writes every pair of your saved accounts, both ways, into
  `approvedAccountMoves` in `~/.claude.json`, the same list **Continue and
  don't ask again** adds to. It changes nothing else in that file, and writes it
  only if nothing else wrote it in between.
- **Before each write** it keeps a copy of `~/.claude.json` in
  `~/.claude-switcher/backups/` (`claude.json.before-approve-moves-<time>`; the
  last 10 are kept).
- **Off again, or an account forgotten:** it takes away only the pairs it added
  itself (listed in `~/.claude-switcher/approved-moves.json`). Pairs you
  approved in Claude Code stay.
- **When it writes:** a few seconds after a window starts, and whenever an
  account is added, removed or imported, or a login changes.
- **Off,** when a chat moves to an account where Claude Code will stop it, you
  are told once per pair, with **Allow without asking**.
- A pair is a login in an organization, so one email in two organizations
  counts as two accounts here.

## Taking accounts to another PC

An account travels in a **move file**, sealed with a passphrase you choose (at
least 12 characters). There are two ways to make one, from the account's
**⋯** menu:

| | **Move to another PC…** | **Make a login for another PC…** |
|---|---|---|
| On this PC | The account is **removed** once the file is saved | The account stays, untouched |
| In the file | This PC's own login | A new, separate login |
| Needs | Nothing | Signing in to the account again in the browser |

**Moving** is for an account that should now live somewhere else. It can't be
the account Claude Code is using at that moment; switch to another one first.
A backup stays in `~/.claude-switcher/backups/`, but it stops working once the
other PC uses the login. To use the account here again later, sign it in
again, or move it back.

**A separate login** is for using the same account on both PCs. The two never
share a refresh token, so they can't sign each other out. The browser has to
sign in as that same account; anything else is discarded.

**On the other PC:** **Add account → Import from a move file**, pick the file,
and type the passphrase.

- An account already saved there under the same name is only replaced if you
  agree, if it is the same account, and if the login in the file is the newer
  one.
- The file is renamed `….imported-<date>` once it is used, so it can't be
  imported twice, and you are offered to delete it. Delete it either way: it
  holds the login until you do.
- Files from every earlier version keep importing. One from a newer version
  says to update first.

Either way, a login lasts about four weeks from when it was signed in, even
while it sits in a file, so make the file shortly before you need it. Send the
passphrase separately from the file.

## Where your data lives

```
~/.claude/                          Claude Code's own directory · all your chats
~/.claude-switcher/
  registry.json                     account list, display names, icons, pins, active account
  profiles/
    <name>.enc                      encrypted credentials (see Security)
    <name>.meta.json                email, org, when it was saved
  accounts/<name>/                  scratch space used during a login, then emptied
  pinning/.passes/<name>.json       the account's current pass (a login without its refresh token)
  pinning/.pockets/<id>/            one pinned chat's pocket, holding the pass it runs on
  pinning/.inuse/                   which pinned chats run now, no secrets
  pinning/<name>.settings.json      Remote Control and Artifacts for the account's pinned chats
  pinning/<name>/                   a second login still kept (only its credentials), if any
  archive/                          second logins taken out of use, sealed
  chat-pins.tsv                     the pinned chats
  pins.tsv                          the pins and passes' end times, as the wrapper reads them
  bin/                              the wrapper that starts each chat Claude Code opens
  approved-moves.json               the account pairs the switcher approved in ~/.claude.json
  backups/                          copies kept before a change, such as ~/.claude.json's
  usage/                            the last live usage figures per account and organization
  locks/                            short-lived locks, so windows never renew at once
  updates.json                      the last update check (time, latest version, its notes), Later, and the last "what's new" shown
  activity.json                     the activity log: 30 days, at most 2,000 entries, nothing secret
  away.json                         when an editor window was last in front, and what you were already told
```

`registry.json` is plain JSON and safe to edit by hand; the extension watches it
and reloads. It also keeps the auto-continue settings and the move labels.

The folder is made private to your user before anything is written into it, from
the very first start. To keep it somewhere else, set `claudeswitcher.root` (a
relative path counts from your home folder). A setting that names your home
folder, a folder above it or a drive's root means a `.claude-switcher` folder
inside it, so the switcher's folders and logins are never spread over a folder
shared with everything else (data an earlier version already kept there stays
where it is).

**On macOS, Claude Code does not keep its current login in a file.** It uses the
login Keychain item `Claude Code-credentials`, and falls back to
`~/.claude/.credentials.json` only when the Keychain has nothing. The switcher
reads and writes that same item, so a switch looks to Claude Code exactly like a
fresh sign-in. **Show Status** prints where it is looking. Each pinned chat's
pocket has a Keychain item of its own for its pass, named after its folder
(`Claude Code-credentials-` and 8 characters), so it never touches the main
one. It is removed with the pocket, also when a terminal chat's terminal
closes, so no access token is left behind. The pass reaches the Keychain
through the `security` tool's input, never on its command line, where other
programs could read it. A second login still kept has an item of its own the
same way.

A login that carries several MCP sign-ins can be too long for the `security`
tool's input. Such a login (or pass) is written through the Mac's own scripting
instead (`osascript`), with the login on its input, again never on a command
line. Where that can't be done, the switcher doesn't renew that login itself:
it leaves the renewal to Claude Code and says so once. A pinned chat whose pass
can't be written that way starts on the active account instead.

### Security

Saved logins are encrypted at rest. The key never leaves your OS credential
store, so a copied `.enc` file is inert on another machine or user account:

| | Credential store | Encryption |
|---|---|---|
| **Windows** | DPAPI, `CurrentUser` scope | DPAPI |
| **macOS** | login Keychain | AES-256-GCM |
| **Linux** | libsecret, else a `0600` key file | AES-256-GCM |

Run **Show Status** to see which one your machine is using.

The Linux file fallback is the weakest of the three: anything that can read
your home directory can read that key. It is only used when `secret-tool` is
not installed.

- The data folder and account directories are restricted to your user: ACL
  inheritance stripped on Windows, `chmod 700` elsewhere. On Windows a data
  folder made by an earlier version that still inherits its parent's access is
  locked down at the next start.
- A refresh token is never duplicated: a login is *moved* into the encrypted
  profile, and the plaintext copy is deleted only after the encrypted one has
  been read back and verified.
- A **pass** has no refresh token, so it can't renew itself or sign anything
  out, and it ends within hours. Passes and pockets are kept the way Claude
  Code keeps its own login (a file only your user can read in the switcher's
  folder, and on macOS a pocket's pass in the Keychain), not encrypted like the
  saved logins, because Claude Code has to read them directly. A second login
  still kept is stored the same way.
- **Archived second logins** are sealed with scrypt and AES-256-GCM under a
  random password, which is kept with DPAPI on Windows and in the switcher's
  secret store elsewhere. A seal is read back before anything is taken out of
  use.
- Decryption is authenticated, so a tampered profile fails loudly rather than
  producing garbage.
- The extension never logs, prints or transmits token material.

**Profiles do not travel between machines.** That is the point of tying them to
the OS store, and a refresh token is replaced each time it is used, so a copy
would stop working anyway. To use an account on a second machine, add it there
and sign in again, or send it over in a move file (see
[Taking accounts to another PC](#taking-accounts-to-another-pc)). That file is sealed with
your passphrase (scrypt and AES-256-GCM), not with this machine's store.

## Troubleshooting

**"Switched … but it reports signed out"** · That account's refresh token
ended (a login lasts about 30 days). Click **Sign in again** on its card.

**A chat is still using the old account** · Its next message should go out as
the new one. If it doesn't, reload the window.

**"Anthropic is rate-limiting usage checks" (HTTP 429)** · The usage endpoint
limits how often one account's usage can be read, and Claude Code's own panel
reads it too, every time you focus it. Right after a switch several of those
land at once. It clears by itself, usually within minutes; the meter keeps
showing the last good figures meanwhile, and the extension stops asking until
the server says it may, so clicking again does not make it worse.

**"The macOS login Keychain is locked"** · Unlock it (log out and back in, or
open Keychain Access) and try again. The extension refuses to guess while the
Keychain is locked, rather than switching to a stale login.

**macOS asks whether `security` may use a keychain item** · Choose **Always
Allow**. That is the system tool the extension uses to read and write the
login, the same one Claude Code itself uses.

**The account name has an orange background** · The current login isn't saved as a
profile. Click **Save it** on the Accounts page, or you will lose it the next
time you switch away.

**A pinned folder or chat says "its login isn't ready"** · The account's login
has ended or was refused, so the switcher can't make it a pass, and its chats
start on the active account. Click **Sign in again** on its card. **⚙ → Check
everything** shows which pins are affected.

**A chat says "Nothing was sent. This session can't continue on your current
sign-in", or "This session belongs to another account"** · That is Claude Code
stopping the chat after it moved to another of your accounts: the first in the
VS Code panel, the second in a terminal. In a terminal, choose **Continue and
don't ask again** to keep it going; **Exit**, its default, stops the chat. To
let chats move without this, keep **⚙ → Let chats move between my accounts
without Claude Code asking** on (it is on unless you turned it off); see
[When Claude Code asks about another account](#when-claude-code-asks-about-another-account).

**"Reload this window to finish updating"** · Another window already runs a
newer version of the Switcher and has taken over the jobs the windows share.
Reload this window when it suits you.

**Open in a terminal says the account "has no login ready"** · Its pass isn't
there yet. Switch to the account once, then open the terminal again.

**A sign-in on the page doesn't finish** · If your browser shows a code instead
of handing the sign-in back, copy it into **Paste code**. A wrong code starts
the sign-in again with a message. **Cancel** stops it; **Show the browser**
opens the link again.

**`claude` not found** · The extension checks the usual install locations for
your platform (`AppData\Roaming\npm\...` and `~\.local\bin` on Windows;
`~/.local/bin`, `/opt/homebrew/bin`, `/usr/local/bin` elsewhere), then `where` /
`which`, then the copy of `claude` that comes inside the Claude Code extension.
So this only appears when the Claude Code extension isn't installed either:
install it, or install Claude Code's command-line tool.

**Anything else** · Run **Claude Accounts: Show Status** and send the output
from the "Switcher for Claude Code" output channel. It contains no token
material.

## Upgrading from an earlier version

What changed in each version is in [CHANGELOG.md](CHANGELOG.md).

### From 1.6

Installing 1.7 upgrades it in place, and your accounts, names, icons, pins and
settings carry over. What changes:

- **One login per account.** Pinned chats run on passes. Each second login
  (pinning login) is sealed in `~/.claude-switcher/archive/` and taken out of
  use once no chat runs on it; nothing to do. **⚙ → Restore archived pinning
  logins…** puts one back. The page no longer offers a second sign-in.
- **Pinned chats now move at their limit.** Until you choose for them, they do
  what your auto-continue setting did for them before; see
  [Pinned chats at their limit](#pinned-chats-at-their-limit).
- **Chats already running** keep the login they started on. Pinned chats get
  their pocket, and can change account without a restart, from their next
  start.
- **Chats move between your accounts without Claude Code asking.** Recent
  Claude Code stops a chat after it moves ("Nothing was sent" in the VS Code
  panel, "This session belongs to another account" in a terminal). The new
  setting that prevents this is on, and approves your accounts a few seconds
  after a window starts; see [When Claude Code asks about another account](#when-claude-code-asks-about-another-account).
- **Usage is read more often:** every 5 minutes for every account.
- **Other windows still on 1.6.1** keep working until they reload, and leave
  the new settings alone.

### From 1.3

Installing 1.4 upgrades it in place, and your accounts, names, icons and pins
carry over. What changes:

- **Pin keys are gone.** Pinned chats and folders now use the account's
  **pinning login** instead. At the first start, each window login from 1.3
  that still works becomes that account's pinning login, so those pins keep
  working, and the old window folders are removed. Your own files from them
  are kept in `~/.claude-switcher/backups/`. A window that is still open is
  left for a later start. Anything else needs
  **⋯ → Add account for pinning** once; **⚙ → Check everything** lists what's
  missing.
- **Signing in happens on the page,** not in a terminal.
- **The status bar's `Work (29D)` is replaced** by days after the usage
  figures, and the account you are using is now called the **active account**.
- **Pinning is Beta.**

### From 1.3.0

Installing 1.3.1 upgrades it in place, and everything carries over.

### From 1.2

Builds up to 1.2.0 came from GitHub, under the id `local.claude-account-switcher`.
From 1.3.0 the extension is `clumsyboss.account-switcher-claude-code`, and VS Code
treats that as a different extension, so the old copy stays installed next to
the new one. Until it's gone, the new one stays out of the way and offers
**Uninstall Old Copy**; then reload. Your saved accounts, names, icons and pins
carry over: they live in `~/.claude-switcher`, not in the extension.

### From 1.1

Installing 1.2.0 upgrades it in place, and everything carries over. What
changes:

- **Switching is safer.** A switch refuses to save one account's login under
  another's name, aborts without changing anything if `~/.claude.json` can't be
  read, and puts the previous login back if it fails part-way. A saved login is
  backed up to `~/.claude-switcher/backups/` before it is replaced.
- **`registry.json` is never written over while it has an error.** The page and
  the status bar hover say what is wrong, and `registry.json.bak` holds the
  previous good copy.
- **Your files keep their permissions and links.** A `~/.claude.json` or
  `settings.json` that is a link stays a link. If other users can read them,
  **Show Status** offers to fix that; nothing is changed without asking.
- **A `disableRemoteControl` you set by hand is left alone** until some account
  has Remote Control switched off.

### From 1.0

The old command list is folded into the Accounts page. Renaming, icons, Remote
Control, sign-in-again and removing an account are now on each account's card.
Removed:

- **Backup / Restore.** A backup couldn't move an account to another laptop
  (the encryption is tied to the machine, and the refresh token inside it is
  replaced each time it is used). Add the account on the other laptop instead.
- **Per-window and machine-wide modes**, **Open New Window as Account**, **New
  Terminal as Account** and **New Chat as Account**. Folder pins replace them.
  A machine left in one of the old modes is put back on the switcher the first
  time the new version starts. A machine-wide `CLAUDE_CONFIG_DIR` they set is
  cleared only if you agree when asked; the answer is remembered.

Your saved accounts, names, icons, pins and window logins carry over as they
are.

---

## For contributors

Two editions are built from this one source tree:

| | What it ships |
|---|---|
| **main** | The release: everything that is finished and works. |
| **experimental** | The release, plus whatever is being tried out before it ships. See [docs/experimental.md](docs/experimental.md). |

New features go into experimental first. Once they have been tested, they move
into the release by adding their command ids to `MAIN_COMMANDS` (or, for a
switch on the page, its name to `MAIN_FEATURES`) in [lib/edition.js](lib/edition.js). The two editions share an extension id, so
installing one replaces the other, so you can never end up with two status bars
fighting over the same account store.

```powershell
npm test              # about 2,850 tests, no network, no touching your real ~/.claude
npm run stage         # build both editions into dist/ without packaging
npm run package       # both .vsix files into dist/
npm run package:main  # just the release
```

To develop, open this folder in VS Code and press `F5`. Running from source is
always the **experimental** edition. `test/edition.test.js` fails if the two
builds drift apart, and `test/page.test.js` holds the Accounts page to its
rules: no network, no unescaped text, and no transition longer than 250ms.
