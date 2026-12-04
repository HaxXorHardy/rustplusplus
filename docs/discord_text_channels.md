# Discord Text Channels Documentation

## Discord Text Channels

* [**Information**](discord_text_channels.md#information-channel)
* [**Servers**](discord_text_channels.md#servers-channel)
* [**Settings**](discord_text_channels.md#settings-channel)
* [**Commands**](discord_text_channels.md#commands-channel)
* [**Events**](discord_text_channels.md#events-channel)
* [**Teamchat**](discord_text_channels.md#teamchat-channel)
* [**Clanchat**](discord_text_channels.md#clanchat-channel)
* [**Switches**](discord_text_channels.md#switches-channel)
* [**Switchgroups**](discord_text_channels.md#switch-groups-channel)
* [**Alarms**](discord_text_channels.md#alarms-channel)
* [**Storagemonitors**](discord_text_channels.md#storagemonitors-channel)
* [**Activity**](discord_text_channels.md#activity-channel)
* [**Trackers**](discord_text_channels.md#trackers-channel)
* [**Serverlog**](discord_text_channels.md#serverlog-channel)
* [**Cameras**](discord_text_channels.md#cameras-channel)


## Information Channel

> The Information Channel present information about the currently connected Rust Server. It is split up into five sections, `The Map`, `Server Information`, `Event Information`, `Monument Information` and `Team Member Information` (See below). The sections are ordered from top to bottom as `The Map`, `Server Information`, `Monument Information`, `Event Information`, `Team Member Information` and `Battlemetrics Online Players`; when a section is enabled later on, the bot recreates the sections in that order automatically.

**The Map** is simple an image of the Rust Server Map.
<br>

**Server Information** is just that, information about the server such as:
- Players currently online
- Time In-Game
- How long ago Map Wipe was
- The next forced wipe (first Thursday of the month, 19:00 London time)
- Time till day/night
- Map Size
- Map Seed
- Map Name
- Connect information for join through In-Game console
<br>

**Event Information** shows event activities In-Game: Cargoship, Patrol Helicopter, Small Oil Rig, Large Oil Rig, Chinook 47, Traveling Vendor and Deep Sea. Facepunch's Rust+ API no longer reports any of them (see [Events Channel](discord_text_channels.md#events-channel)), so the section is not shown while `RPP_MAP_EVENTS_ENABLED` is off (default), whatever its setting says.
<br>

The information messages are only edited when their content changed (at the latest every 10 minutes, which also brings back a message that was deleted by hand), so the channel causes far fewer Discord requests than an edit every minute.
<br>

**Monument Information** shows a table of all monuments on the map with how many there are and which grid they are located in, for example `Oxum's Gas Station  2x  G3, J17`.
<br>

**Team Member Information** shows the entire team. Whos online/offline/afk/alive/dead, location, leader and paired.

![Discord Text Channel Information](images/channels/information_channel.png)

**Battlemetrics Online Players** shows all online players on the server.

> The `Event Information` and `Monument Information` sections can individually be enabled/disabled with the `Should event information be displayed in the information channel?` and `Should monument information be displayed in the information channel?` settings in the [Settings Channel](discord_text_channels.md#settings-channel).


## Servers Channel

> The Server Channel lists all the paired Rust Servers. Given that you have setup your Credentials properly, once you pair a Rust Server In-Game via `ESC -> Rust+ -> Pair With Server`, it should automatically appear in the `servers` channel. From there you can decide which server you want the bot to connect to by clicking the `CONNECT` button for that server.

The server embed displays a bunch of information. The title of the embed is the name of the server. The Battlemetrics Id is also displayed as well as if the server is streamer mode or not. The Description of the embed is basically the description of the Rust Server. Here you can also find the connect information that could be found in `information` channel. You can also see who is the hoster of the bot for the server.
<br>

There are a few buttons for each server. The `CONNECT` button lets you start a connection to the server. Once connected you can disconnect by clicking the `DISCONNECT` button. By clicking the `WEBSITE` button, you will be re-directed to the Rust Servers website. By clicking the `BATTLEMETRICS` button, you will be re-directed to the Battlemetrics page for the Rust Server. By clicking the `EDIT` button, you can change the `Battlemetrics Id` for the server. By clicking the `CUSTOM TIMERS` button, you can change Custom Timers for Cargoship egress time and time before a Locked Crate at Oil Rig is unlocked (both events are no longer reported by the Rust+ API, so the button is only shown with `RPP_MAP_EVENTS_ENABLED=true`). By clicking the `CREATE TRACKER` button, you create a battlemetrics tracker that will appear in the `trackers` Text-Channel on Discord. By clicking the `CREATE GROUP` button, you create a Smart Switch Group that can be used to manage several Smart Switches at once. The Smart Switch Group will appear in the `switchgroups` Text-Channel on Discord. To remove the Server, just click the trashcan button.

![Discord Text Channel Servers](images/channels/servers_channel.png)


## Settings Channel

> The Settings Channel contain a bunch of different settings for rustplusplus. There are settings for language, voice gender, command prefix, trademark visibility, allow in-game commands, mute in-game, in-game teammate notifications, command delay, Smart Alarm notifications, enable leader command, battlemetrics notifications, wipe detection, vending machine subscription (no vending machine data at the moment). The event notification settings are gone: the API reports no events anymore (removed in 1.50.1 and 1.50.3, their messages are removed from an existing settings channel on start).

Six settings decide how alarms, the upkeep and the clock work (they are added to an existing settings channel on start, `/reset settings` is not needed):

| Setting | Choices | Default |
| --- | --- | --- |
| `Smart alarm cooldown` | off, 30 s, 60 s, 2 min, 5 min, 10 min | `RPP_ALARM_COOLDOWN` (60 s) |
| `Raid mode` | enabled / disabled | `RPP_RAID_MODE` (enabled) |
| `Raid quiet time` | 10, 20, 30, 60 min | `RPP_RAID_QUIET_MINUTES` (30 min) |
| `Alarm escalation` | enabled / disabled | `RPP_ALARM_ESCALATION` (enabled) |
| `Upkeep early warning` | off, 1, 2, 4, 6, 12, 24 h | `RPP_UPKEEP_WARNING_HOURS` (6 h) |
| `Time zone` | 18 common zones (each shows the time there) | `RPP_TIMEZONE` (UTC) |

They apply per Discord server; until something is chosen the environment value is used. The raid quiet time was a fixed 10 minutes before it became a setting; the default is now 30 minutes, choose `10 min` (or set `RPP_RAID_QUIET_MINUTES=10`) for the old behavior. The time zone is used by switch group schedules without their own zone and by the weekly team report.

The `Which lines should the bot post to the server-log channel?` dropdown decides what the bot writes into the [Serverlog Channel](discord_text_channels.md#serverlog-channel): `OFF` (nothing, the channel stays empty), `ERROR` (only errors), `INFO` (information, warnings and errors) or `FULL` (everything, including the debug lines that require `RPP_DEBUG=true`). The default is `ERROR`. The change is live, a restart is not needed.

The camera settings switch the watch of the [Cameras Channel](discord_text_channels.md#cameras-channel): `Camera stranger watch` turns it on or off (the button shows `ENABLED`/`DISABLED`), `Camera watch interval` decides how often the cameras are checked (`5 s`, `10 s`, `15 s`, `30 s`, `1 min`, `2 min`, `5 min`, one camera after another) and `Report team members too` decides whether a player of the own team also triggers an alert (default: off, so only players outside the team are reported). All of them are live, and switching the watch on starts a check right away. The cameras themselves are added with `/cameras add` - the settings only control the watch.

If the chosen interval is shorter than one round through all cameras, the bot raises it: a round takes about `0.6 s` per camera, so with 10 cameras a `5 s` interval becomes `6 s` (one debug line says so). Without that the watch would run back to back, which is a permanent camera stream.

![Discord Text Channel Settings](images/channels/settings_channel.png)


## Commands Channel

> The Commands Channel allows you to run In-Game Commands straight from Discord.

![Discord Text Channel Commands](images/channels/commands_channel.png)


## Events Channel

> The Events Channel used to contain the event notifications (cargo ship, patrol helicopter, oil rigs, chinook, vending machines, deep sea, traveling vendor). Facepunch's Rust+ API no longer reports any of these events - on a live server (2026-11-18) the map markers contained only players - so their notifications were removed (1.50.1 and 1.50.3) and the channel stays empty.

![Discord Text Channel Events](images/channels/events_channel.png)


## Teamchat Channel

> The Teamchat Channel makes it possible to communicate with your teammates In-Game. What you write in `teamchat` Channel appears In-Game and whatever you write In-Game appears in the `teamchat` Channel.

> **Note:** Messages you write in the `teamchat` Channel are sent to the In-Game chat channel that is configured with the `In-Game Chat Channel` setting (Team Chat by default, Clan Chat if you switched it). The `clanchat` Channel always sends to the In-Game Clan Chat.

![Discord Text Channel Teamchat](images/channels/teamchat_channel.png)


## Clanchat Channel

> The Clanchat Channel makes it possible to communicate with your clan In-Game. What you write in the `clanchat` Channel appears in the In-Game Clan Chat and vice versa. This requires the clan support of the Rust+ API: the hoster's steam account has to be a member of a rust clan.

> **Note:** The Rust+ API does not deliver In-Game Clan Chat messages on many servers. There the `clanchat` Channel only works one way: Discord -> In-Game. In-Game commands are read from the Team Chat and the Clan Chat, the `In-Game Chat Channel` setting in the `settings` Channel only decides where the bot writes its own messages. You can check what a server delivers with `node scripts/clanChatProbe.js`.


## Switches Channel

> The Switches Channel lists all the paired Smart Switches. See [Smart Devices](smart_devices.md#smart-switches).


## Switch Groups Channel

> The Switch Groups Channel lists all groups of Smart Switches. See [Smart Devices](smart_devices.md#smart-switch-groups).


## Alarms Channel

> The Alarms Channel lists all the paired Smart Alarms. See [Smart Devices](smart_devices.md#smart-alarms).


## Storagemonitors Channel

> The Storagemonitors Channel lists all the paired Storage Monitors. See [Smart Devices](smart_devices.md#storage-monitors).

## Activity Channel

> The Activity Channel is used to display a bunch of different things such as team member joined/ left/ connected/ disconnected/ killed/ offline killed, Not found notifications from Smart Devices (one message for the switches of a group), Smart Alarm notifications, raid reports, storage alerts, upkeep warnings, Decaying notifications, the map wipe checklist, the weekly team report, Tracker information, Server went down/up notifications, raid alarm plugin alerts (push), Battlemetrics notifications etc...

![Discord Text Channel Activity](images/channels/activity_channel.png)


## Trackers Channel

> The Trackers Channel is used to keep track of players or groups on a specific server (Online/Offline/playtime/offlinetime). To create a tracker, just click on the `CREATE TRACKER` button located in the `servers` channel. The new tracker will appear in the trackers channel.

The Tracker embed displays a few things. The Title of the embed is the name of the Tracker. The Tracker embed also displays the Battlemetrics Id of the tracker, the Server ID, Server status, streamer mode on/off and potential Clan Tag setting. Under that, all players in the tracker are displayed. The `Names`, `Steam ID / Battlemetrics ID` and `Status` of every player.
<br>

By clicking the `ADD PLAYER` button, you can add a player to the tracker by providing the steamId or battlemetrics player id. By clicking the `REMOVE PLAYER` button, you can remove a player from the tracker by providing the steamId or battlemetrics player id. To make the tracker more accurate and make it easier to detect name changes, we recommend using steamID for the tracker. By clicking the `EDIT` button, you can change the `Name` of the tracker, the `Battlemetrics Id` of the tracker and the `Clan Tag` for all the players in the tracker. To remove the tracker, click the trashcan button. By clicking the `IN-GAME` button, you let the tracker notify in teamchat. By clicking the `@everyone` button, you decide if the @everyone tag should be used whenever a person connect/disconnect.

![CREATE TRACKER](images/channels/tracker_create.png)
![Discord Text Channel Trackers](images/channels/trackers_channel.png)


## Cameras Channel

> The Cameras Channel receives an alert when the camera watch sees a player that is not in the team. The watch is turned on with `/cameras watch enabled:true` and checks the cameras that were added with `/cameras add` (by default every 2 minutes, one camera after another).

The alert shows the camera, the name of every player in view with the distance to the camera and a picture of the moment. A player is reported once per camera and 10 minutes, so a raid does not fill the channel. Names are used for the comparison with the team, because a camera only sends the name of a player, no steam id.

**When does the watch work?** Only while the paired steam account is **not** on the server: Rust+ answers a camera subscription with `player_online` while the account is in the game. That is exactly when a base is unattended, and the watch pauses and retries later instead of logging an error every round.

<br>

## Serverlog Channel

> The Serverlog Channel mirrors the log of the bot for this server. The lines are the same ones that are written to the `logs/<guildId>.log` file of the container, including the timestamp, so the channel can be read without access to the host.

**Who can see it?** Only the bot and the administrators. The channel denies `View Channel`, `Send Messages` and `Read Message History` for `@everyone` (and for the role the bot manages, if one is set up) and allows them for the bot only. Members and roles with the **Administrator** permission bypass channel overwrites in Discord, so they always have access - they do not need an own overwrite entry.

**How much is posted?** The `Which lines should the bot post to the server-log channel?` dropdown in the [Settings Channel](discord_text_channels.md#settings-channel) switches between `OFF`, `ERROR` (default), `INFO` and `FULL`:

| Level | What is posted |
| --- | --- |
| `OFF` | nothing, the channel stays empty |
| `ERROR` | errors only |
| `INFO` | information, warnings and errors |
| `FULL` | everything, including the debug lines (`RPP_DEBUG=true` required) |

The setting is read for every line, so a change applies to the next line without a restart.

**A start line** (`INFO: rustplusplus <version> started`) is posted when the bot starts and when it joins a new server. It is a lifecycle marker, not a log line, so it is posted even with the level `ERROR` - only `OFF` silences it.

**Rate limit:** the lines are batched (at most ten lines or 1800 characters per message) and sent one message at a time, so a reconnect loop cannot flood the channel. When more lines are produced than the channel can take, the oldest ones are dropped and the channel reports how many lines were lost.

`/reset discord` deletes the channel and creates a new one, and the bot automatically continues in the new channel - nothing has to be configured again.
