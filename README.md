# Alita Serverless 🛡️ — Telegram group management on Telegram Serverless

**[עברית](README.he.md)** · English

A full group-management bot in the spirit of [Alita Robot](https://github.com/Divkix/Alita_Robot)
(and Rose), rebuilt from scratch for **Telegram Serverless** (`tgcloud`) — no VPS,
no Docker, no PostgreSQL, no Redis. The code runs inside Telegram's own serverless
platform: JavaScript modules, a built-in SQLite database, KV storage, background
tasks and cron schedules.

Live instance: [@Servlessmeowbot](https://t.me/Servlessmeowbot)

> **Language note:** command names are English (Alita-compatible), all bot replies
> are in **Hebrew** — Alita itself has no Hebrew; this one does. 🇮🇱

## What's inside

**194 Alita-style commands** plus a built-in MD-style fun/tools suite (~60 commands)
and an anonymous relay network — all in one bot.

| Area | Highlights |
|---|---|
| 👮 Admin | `/adminlist` `/promote` `/demote` `/title` `/invitelink` `/setgtitle` `/setgpic` `/setgdesc` `/timezone` `/anonadmin` `/ephemeral` |
| 🔨 Bans & mutes | `/ban` `/sban` `/dban` `/tban 2h reason` `/kick` `/mute` `/tmute` `/restrict` (buttons) `/unbanall` `/baninfo` `/banlist` — target by reply, `@username` or numeric id; durations `10m/2h/1d/1w` |
| ⚠️ Warns | `/warn` `/warns` `/rmwarn` `/setwarnlimit` `/setwarnmode` (ban/kick/mute/tban/tmute) `/setwarntime` (expiry) |
| 🔒 Locks | 31 lock types: `link forward sticker gif photo video audio voice document contact location poll inline bots rtl cyrillic arabic hebrew english emoji emojionly cashtag hashtag mention phone email command text media all` — `/lock`, `/unlock`, `/locks`, `/locktypes`, `/nightmode` (extra locks on a daily schedule, group timezone) |
| 🚫 Blacklist | `/addblacklist word`, action: mute/kick/ban/warn/none/tban/tmute (`/blaction`) |
| 🌊 Antiflood | `/setflood 5`, `/setfloodmode tmute 10m`, optional deletion of flood messages |
| 🤖 Captcha | math + text modes, 4-choice buttons or typed answer, restrict-until-solved, held messages, max attempts, timeout action, `/captchajoin` for join requests |
| 👋 Greetings & rules | custom welcome/goodbye with `{first} {fullname} {username} {mention} {id} {chatname}` variables and `[text](buttonurl://...)` buttons, `/setrules`, `/rules`, rules button, clean welcome/service |
| 📝 Notes, filters, reactions | `/save name text`, recall with `#name` or `/get`, keyword auto-replies (`/filter`), keyword emoji reactions (`/addreaction`) |
| ✅ Approvals | `/approve` — exempt trusted users from locks, blacklist, flood, captcha, probation and spam checks |
| 🌐 Federations | `/newfed`, `/joinfed`, `/fban` enforced across all federation chats + subscribed federations, `/subfed`, fban list export/import, federation log |
| 🔌 Connections | `/connect <group id>` in PM, then run admin commands from private chat against that group; `/settings` summary |
| 💾 Backup | `/export` settings to a JSON file, `/import` (group creator, confirmation button), `/reset` — optionally per module |
| 🔕 Disabling | `/disable joke` turns commands off for members (43 disableable), optional auto-delete |
| 📜 Log channels | 14 categories (ban/mute/warn/kick/flood/blacklist/captcha/report/fed…), `/setlog`, `/log`, `/nolog` |
| 📌 Pins & purges | `/pin` `/permapin` `/antichannelpin` `/cleanlinked` `/purge` `/purgefrom` + `/purgeto` |
| 🚨 Reports | `/report` or `@admin` pings admins; block reporters, auto-mute repeat offenders |
| 🛡️ Anti-spam | anti-raid (manual + auto burst detection), new-member probation, spam-sample similarity filter (`/spam`), CAS + lols.bot join checks (`/spamdb`), local heuristic spam scoring (`/aispam` — **local rules, not external AI**) |
| ⏰ Scheduled | `/recurring add 1d Good morning!`, weekly group digest (`/digest`) |
| 🧰 Misc | `/info` `/stat` `/github owner/repo` `/wiki topic` (Hebrew first) `/ud word` `/stickerid` `/zombies` `/markdownhelp` |
| 🎉 MD suite | tools (calc, qr, translate, weather, currency…), media (cat/dog/tts/dice…), games (quiz with leaderboard, rps, guess), fun — button menu via `/menu` |
| 🕸️ Anonymous relay | `/anon` codenames, messages hop through background tasks with random delays, anonymous reply button (the bot holds the codename mapping — it is **not** Tor) |

`/help` shows every module as buttons, `/help locks` opens one module,
`/extend` prints the full command list. The Telegram `/` menu carries 100 commands
(Telegram's cap); the rest live in `/help`.

## Architecture

```
tgcloud/
  schema.js            SQLite schema (23 tables)
  lib/md.js            MD suite + anonymous relay + dispatch
  lib/alita.js         the whole Alita suite (4,100+ lines)
  handlers/            message, callback_query, chat_member,
                       chat_join_request, edited_message, channel_post
  tasks/               anonHop, captchaTimeout, recurringTick,
                       alitaHourly, alitaDelete
test/                  mock-SDK test suite (338 tests, no dependencies)
tgcloud.jsonc          hourly schedule (recurring/digest/nightmode sweeps)
```

Platform constraints this design works around: no npm packages, no filesystem,
no timers (`setTimeout` doesn't exist — delays are background tasks, max 24h,
self-chaining for longer), no WebSocket. Watchers (locks/blacklist/flood/filters)
run on every group message with a single settings lookup and early exits.

## Deploy your own

You need Telegram Serverless access (BotFather → your bot → **Serverless**).

### Option A — tgcloud CLI (recommended)

```bash
npx tgcloud login     # link this folder to your bot
npx tgcloud push      # deploy modules + schedules
npx tgcloud migrate   # create the database tables
```

### Option B — phone only, inside BotFather

Paste each file into the matching Serverless screen: `tgcloud/schema.js` →
**Database** (Save → **Start Migration**), `tgcloud/lib/*.js` → **Library**
(`lib/md`, `lib/alita`), `tgcloud/handlers/*.js` → **Handlers** (one per update
type), `tgcloud/tasks/*.js` → **Tasks**. Then send `/start` to your bot.

### Required bot setup (both options)

1. **Turn Group Privacy OFF** — BotFather → `/setprivacy` → your bot → **Disable**.
   With privacy on, the bot only sees commands and replies to itself, so locks,
   filters, blacklist and antiflood never see ordinary messages.
2. **Make the bot a group admin** with: ban users, delete messages, pin messages,
   add new admins (for `/promote`).
3. **Change `BOT_OWNER_ID`** at the top of `tgcloud/lib/alita.js` to your own
   Telegram user id — it gates the Dev module (`/adddev`, `/chatlist`, …).
   The value in this repo belongs to the live instance's owner.

## Tests

```bash
node test/run.mjs     # 338 tests, mock SDK, no network, no dependencies
```

Covers every module (happy path + permission denials), watchers, captcha
solve/fail/timeout, federation ban enforcement, backup export→import roundtrip,
PM connections, disabling, recurring tasks and the anonymous relay.

## Honest limitations

- `/aispam` is a **local heuristic** (links/mentions/caps/repetition/spam phrases),
  not an external AI model — there is no AI key in this project.
- UI language is Hebrew only (`/lang` says so). Command names stay English.
- `/ephemeral` auto-deletes the bot's own replies after 120s; Telegram has no
  true ephemeral bot messages for this.
- Digest stats come from data the bot itself has seen; `/zombies` checks seen
  members only.
- Live behavior depends on your bot's admin rights and privacy setting (above).

## Credits & license

Inspired by [Alita Robot](https://github.com/Divkix/Alita_Robot) by Divkix
(command set and module design) and by Rose. This is an independent
reimplementation for Telegram Serverless — no Alita code is included.

MIT © Nahmn ([@meowhubdbg](https://github.com/meowhubdbg))
