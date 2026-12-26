# Commands Documentation

> Commands can be executed via Discord or In-Game Chat. To be able to run Slash Commands in Discord, you need to be part of the designated Discord Role for the bot. If no role is set for the bot then everyone should be able to use the Slash Commands by default. To be able to run In-Game Commands, you need to be in the same In-Game Team (or Clan) as the hoster. In-Game Commands can only be run from the In-Game Team Chat or Clan Chat, not global chat. Which of the two is used by the bot is configured with the `In-Game Chat Channel` setting in the `settings` Channel (see [Discord Text Channels](discord_text_channels.md#clanchat-channel)). You can also run In-Game commands from the Discord Text-Channel `commands`. In-Game commands start with the prefix set in the `settings` Channel, `!` by default (the examples below use `!`).

> **Administrator-only commands:** `/whitelist`, `/blacklist`, `/ingameaccess` and `/role` always need the Discord **Administrator** permission, whatever `RPP_NEED_ADMIN_PRIVILEGES` is set to. `/reset`, `/credentials set_hoster`, `/credentials remove` for a credential of another user and `/removedevices` need the Administrator permission while `RPP_NEED_ADMIN_PRIVILEGES` is `true` (default); with `false` everyone with the bot role may run them. Blacklisted Discord users cannot run any command unless they are administrators.

- [Discord Slash Commands](commands.md#discord-slash-commands)
- [In-Game Commands](commands.md#in-game-commands)

# Discord Slash Commands

Slash Command | Description
------------- | -----------
[**/alarm**](commands.md#alarm) | Operations on Smart Alarms.
[**/alias**](commands.md#alias) | Create an alias for a command/sequence of characters.
[**/blacklist**](commands.md#blacklist) | Blacklist a user from using the bot.
[**/cctv**](commands.md#cctv) | Posts CCTV codes for a monument.
[**/cameras**](commands.md#cameras) | Cameras of the server: list, add, snapshot and the stranger watch.
[**/craft**](commands.md#craft) | Display the cost to craft an item.
[**/credentials**](commands.md#credentials) | Set/Clear the Credentials for the user account.
[**/deathmap**](commands.md#deathmap) | Show the deaths of the team on the map.
[**/decay**](commands.md#decay) | Display the decay time of an item.
[**/despawn**](commands.md#despawn) | Display the despawn time of an item.
[**/help**](commands.md#help) | Display help message.
[**/ingameaccess**](commands.md#ingameaccess) | Set in-game command access mode.
[**/item**](commands.md#item) | Get the details of an item.
[**/leader**](commands.md#leader) | Give or take the leadership from/to a team member.
[**/map**](commands.md#map) | Get the currently connected server map image.
[**/market**](commands.md#market) | Operations for In-Game Vending Machines (the Rust+ API no longer reports it: switched off, see `RPP_MAP_EVENTS_ENABLED`).
[**/players**](commands.md#players) | Get player/players information based on battlemetrics.
[**/recycle**](commands.md#recycle) | Display the output of recycling an item.
[**/removedevices**](commands.md#removedevices) | Remove all smart devices of the active server (e.g. after a wipe).
[**/research**](commands.md#research) | Display the cost to research an item.
[**/reset**](commands.md#reset) | Reset Discord channels.
[**/role**](commands.md#role) | Set/Clear a specific role that will be able to see the rustplusplus category content.
[**/server**](commands.md#server) | Add/remove/list servers in Battlemetrics-only mode.
[**/stack**](commands.md#stack) | Display the stack size of an item.
[**/status**](commands.md#status) | Health of the bot: connection, token, push and recent warnings.
[**/storagemonitor**](commands.md#storagemonitor) | Operations on Storage Monitors.
[**/switch**](commands.md#switch) | Operations on Smart Switches.
[**/team**](commands.md#team) | Configure the manual team by name and/or Battlemetrics player ID.
[**/teamstats**](commands.md#teamstats) | Online time, sessions and deaths of the team this week.
[**/upkeep**](commands.md#upkeep) | Get the upkeep cost of an item.
[**/uptime**](commands.md#uptime) | Display uptime of the bot and server.
[**/whitelist**](commands.md#whitelist) | Whitelist a user for in-game bot commands.
[**/voice**](commands.md#voice) | Operations on Voice Feature.


## **/alarm**

> **Operations on Smart Alarms.**

Subcommand | Options | Description | Required
---------- | ------- | ----------- | --------
`edit` | &nbsp; | Edit the properties of a Smart Alarm. | &nbsp;
&nbsp; | `id` | The ID of the Smart Alarm. | `True`
&nbsp; | `image` | Set the image that best represent the Smart Alarm. | `True`

![Discord Slash Command alarm Image](images/slash_commands/alarms_edit.png)


## **/alias**

> **Create an alias for a command/sequence of characters.**

Subcommand | Options | Description | Required
---------- | ------- | ----------- | --------
`add` | &nbsp; | Add an alias. | &nbsp;
&nbsp; | `alias` | The alias to use. | `True`
&nbsp; | `value` | The command/sequence of characters. | `True`
`remove` | &nbsp; | Remove an alias. | &nbsp;
&nbsp; | `index` | The index of the alias to remove. | `True`
`show` | &nbsp; | Show all registered aliases. | &nbsp;

`add` and `remove` need admin rights with `RPP_NEED_ADMIN_PRIVILEGES` (default), `show` is open to everyone with the bot role.

![Discord Slash Command alias Image](images/slash_commands/alias.png)


## **/blacklist**

> **Blacklist a user from using the bot.** Administrator only. `add` and `remove` take a Discord user, a Steam ID or both; at least one of the two is required.
>
> - A blacklisted **Discord user** loses the view and write access to the rustplusplus channels and cannot run slash commands, buttons, select menus or modals of the bot (administrators are exempt).
> - A blacklisted **Steam ID** is ignored in the in-game chat: its in-game commands get no answer while `/ingameaccess` is in `blacklist` mode (default). In `whitelist` mode the blacklist does not matter, only whitelisted Steam IDs are answered.

Subcommand | Options | Description | Required
---------- | ------- | ----------- | --------
`add` | &nbsp; | Add user to the blacklist. | &nbsp;
&nbsp; | `discord_user` | The discord user. | `False`
&nbsp; | `steamid` | The steamid of the user. | `False`
`remove` | &nbsp; | Remove user from the blacklist. | &nbsp;
&nbsp; | `discord_user` | The discord user. | `False`
&nbsp; | `steamid` | The steamid of the user. | `False`
`show` | &nbsp; | Show blacklisted users. | &nbsp;

![Discord Slash Command blacklist Image](images/slash_commands/blacklist.png)


## **/ingameaccess**

> **Set in-game command access mode.** Administrator only. `blacklist` (default): everyone in the team may run in-game commands except the Steam IDs on the `/blacklist`. `whitelist`: only the Steam IDs on the `/whitelist` may run them.

Subcommand | Options | Description | Required
---------- | ------- | ----------- | --------
`mode` | &nbsp; | Set access mode for in-game commands. | &nbsp;
&nbsp; | `mode` | `blacklist` or `whitelist`. | `True`
`show` | &nbsp; | Show current in-game command access mode. | &nbsp;


## **/cctv**

> **Posts CCTV codes for a monument.**

Subcommand | Options | Description | Required
---------- | ------- | ----------- | --------
&nbsp; | `monument` | Rust monument. | `True`

![Discord Slash Command monument Image](images/slash_commands/cctv.png)


## **/cameras**

> **Cameras of the server: list, add, snapshot and the stranger watch.**

A camera is addressed by the code the game gives it: it is set at the camera itself (look at it and press `E`) and typed into the computer station there. Rust+ only streams a camera while the paired account is **not** on the server, so a snapshot only works while the account is offline.

Subcommand | Options | Description | Required
---------- | ------- | ----------- | --------
`list` | &nbsp; | Show the watched cameras and whether the watch is on. | &nbsp;
`add` | `code` | Camera code to watch. | `True`
&nbsp; | `name` | Name for the list. | `False`
`remove` | `code` | Camera code to remove. | `True`
`watch` | `enabled` | Turn the stranger watch on or off (every 2 minutes the cameras are checked, a player that is not in the team is posted into the cameras channel with a picture). | `True`
`snapshot` | `code` | Take one picture of a camera and post it with the players in view. | `True`


## **/craft**

> **Display the cost to craft an item.**

Subcommand | Options | Description | Required
---------- | ------- | ----------- | --------
&nbsp; | `name` | The name of the item to craft. | `False`
&nbsp; | `id` | The id of the item to craft. | `False`
&nbsp; | `quantity` | The quantity of items to craft. | `False`

![Discord Slash Command craft Image](images/slash_commands/craft.png)


## **/credentials**

> **Log in with a Steam account, and show or remove the registered credentials.**

Subcommand | Options | Description | Required
---------- | ------- | ----------- | --------
`login` | &nbsp; | Log in and fetch the Rust+ token and the server ids: QR code of the Steam app, pasted account token or the password form, see [Credentials](credentials.md). | &nbsp;
`remove` | &nbsp; | Remove Credentials. Without `steam_id` your own credential is removed; removing the credential of another user needs admin rights (`RPP_NEED_ADMIN_PRIVILEGES`). | &nbsp;
&nbsp; | `steam_id` | Steam ID. | `False`
`show` | &nbsp; | Show all registered Credentials. | &nbsp;
`set_hoster` | &nbsp; | Set the hoster. Without `steam_id` your own credential becomes the hoster. Needs admin rights (`RPP_NEED_ADMIN_PRIVILEGES`). | &nbsp;
&nbsp; | `steam_id` | Steam ID. | `False`


## **/deathmap**

> **Show the deaths of the team on the map.** Every death of a teammate with a known position is stored (the newest 300 per server, cleared by a map wipe). The deaths are drawn as red marks on the clean map, the grids with the most deaths are named.

Subcommand | Options | Description | Required
---------- | ------- | ----------- | --------
&nbsp; | `player` | Only the deaths of this player (part of the name). | `False`
&nbsp; | `hours` | Only the deaths of the last hours (at least 1). | `False`


## **/decay**

> **Display the decay time of an item.**

Subcommand | Options | Description | Required
---------- | ------- | ----------- | --------
&nbsp; | `name` | The name of the item. | `False`
&nbsp; | `id` | The id of the item. | `False`
&nbsp; | `hp` | THe current HP of the item. | `False`

![Discord Slash Command decay Image](images/slash_commands/decay.png)


## **/despawn**

> **Display the despawn time of an item.**

Subcommand | Options | Description | Required
---------- | ------- | ----------- | --------
&nbsp; | `name` | The name of the item. | `False`
&nbsp; | `id` | The id of the item. | `False`


## **/help**

> Display help message.

![Discord Slash Command help Image](images/slash_commands/help.png)


## **/item**

> **Get the details of an item.**

Subcommand | Options | Description | Required
---------- | ------- | ----------- | --------
&nbsp; | `name` | The name of the item. | `False`
&nbsp; | `id` | The id of the item. | `False`

![Discord Slash Command item Image](images/slash_commands/item.png)


## **/leader**

> **Give or take the leadership from/to a team member.** Needs a connected server, the `leader` command switched on in the `settings` Channel (on by default) and a current team leader whose account is paired with the bot. With the setting that limits it to paired players, the new leader has to be paired with the bot as well.

Subcommand | Options | Description | Required
---------- | ------- | ----------- | --------
&nbsp; | `member` | The name of the team member. | `True`

![Discord Slash Command leader Image](images/slash_commands/leader.png)


## **/map**

> **Get the currently connected server map image.**

Subcommand | Options | Description | Required
---------- | ------- | ----------- | --------
`all` | &nbsp; | Get the map including both monument names and markers. | &nbsp;
`clean` | &nbsp; | Get the clean map. | &nbsp;
`monuments`| &nbsp; | Get the map including monument names. | &nbsp;
`markers` | &nbsp; | Get the map including markers. | &nbsp;

![Discord Slash Command map Image](images/slash_commands/map.png)


## **/market**

> **Operations for In-Game Vending Machines.** The Rust+ API no longer reports vending machines (verified 2026-11-18): `/market` is not registered while `RPP_MAP_EVENTS_ENABLED` is off (default).

Subcommand | Options | Description | Required
---------- | ------- | ----------- | --------
`search` | &nbsp; | Search for an item in Vending Machines. | &nbsp;
&nbsp; | `order` | The order type to search for (all, buy, sell). | `True`
&nbsp; | `name` | The name of the item to search for. | `False`
&nbsp; | `id` | The ID of the item to search for. | `False`
`subscribe` | &nbsp; | Subscribe to an item in Vending Machines. | &nbsp;
&nbsp; | `order` | The order type (all, buy, sell). | `True`
&nbsp; | `name` | The name of the item to subscribe to. | `False`
&nbsp; | `id` | The ID of the item to subscribe to. | `False`
`unsubscribe` | &nbsp; | Unsubscribe to an item in Vending Machines. | &nbsp;
&nbsp; | `order` | The order type (all, buy, sell). | `True`
&nbsp; | `name` | The name of the item to unsubscribe to. | `False`
&nbsp; | `id` | The ID of the item to unsubscribe to. | `False`
`list` | &nbsp; | Display the subscription list. | &nbsp;

![Discord Slash Command market Image](images/slash_commands/market.png)


## **/players**

> **Get player/players information based on Battlemetrics.** Calling the subcommand name without the name option will display all players depending on status option. By calling the subcommand playerid, you will get more specific information about a single player.

Subcommand | Options | Description | Required
---------- | ------- | ----------- | --------
`name` | &nbsp; | Search for a player on Battlemetrics based on player name. | &nbsp;
&nbsp; | `status` | Search for players that are online/offline/any. | `True`
&nbsp; | `name` | The name of the player. | `False`
&nbsp; | `battlemetricsid` | The Battlemetrics ID of the server (default: The connected server). | `False`
`playerid` | &nbsp; | Search for a player on Battlemetrics based on player id. | &nbsp;
&nbsp; | `playerid` | The player id of the player. | `True`
&nbsp; | `battlemetricsid` | The Battlemetrics ID of the server (default: The connected server). | `False`

![Discord Slash Command players Image](images/slash_commands/players.png)
![Discord Slash Command players all players Image](images/slash_commands/players_all_players.png)
![Discord Slash Command players specific user Image](images/slash_commands/players_specific_user.png)


## **/recycle**

> **Display the output of recycling an item.**

Subcommand | Options | Description | Required
---------- | ------- | ----------- | --------
&nbsp; | `name` | The name of the item to recycle. | `False`
&nbsp; | `id` | The id of the item to recycle. | `False`
&nbsp; | `quantity` | The quantity of items to recycle. | `False`
&nbsp; | `recycler-type` | `recycler`, `shredder` or `safe-zone-recycler`. | `False`

![Discord Slash Command recycle Image](images/slash_commands/recycle.png)


## **/removedevices**

> **Remove all smart devices of the active server.** Meant for a wipe the bot did not notice; after a detected wipe the checklist in the activity channel offers the same for the devices of the old map only (see [After a wipe](smart_devices.md#after-a-wipe)). A private confirmation shows the counts first. Switch groups stay, the removed switches and alarm triggers are taken out of them. Needs admin rights with `RPP_NEED_ADMIN_PRIVILEGES` (default).


## **/research**

> **Display the cost to research an item.**

Subcommand | Options | Description | Required
---------- | ------- | ----------- | --------
&nbsp; | `name` | The name of the item to research. | `False`
&nbsp; | `id` | The id of the item to research. | `False`

![Discord Slash Command research Image](images/slash_commands/research.png)


## **/reset**

> **Reset Discord channels.** Needs admin rights with `RPP_NEED_ADMIN_PRIVILEGES` (default).

Subcommand | Options | Description | Required
---------- | ------- | ----------- | --------
`discord` | &nbsp; | Reset discord channels. | &nbsp;
`information` | &nbsp; | Reset information channel. | &nbsp;
`servers` | &nbsp; | Reset servers channel. | &nbsp;
`settings` | &nbsp; | Reset settings channel. | &nbsp;
`switches` | &nbsp; | Reset switches and switch groups channels. | &nbsp;
`alarms` | &nbsp; | Reset alarms channel. | &nbsp;
`storagemonitors` | &nbsp; | Reset storagemonitors channel. | &nbsp;
`trackers` | &nbsp; | Reset trackers channel. | &nbsp;

![Discord Slash Command reset Image](images/slash_commands/reset.png)


## **/role**

> **Set/Clear a specific role that will be able to see the rustplusplus category content.** Administrator only.

Subcommand | Options | Description | Required
---------- | ------- | ----------- | --------
`set` | &nbsp; | Set the role. | &nbsp;
&nbsp; | `role` | The role rustplusplus channels will be visible to. | `True`
`clear` | &nbsp; | Clear the role (to allow everyone to see the rustplusplus channels). | &nbsp;

![Discord Slash Command role Image](images/slash_commands/role.png)


## **/server**

> **Manage servers in Battlemetrics-only mode (`RPP_RUSTPLUS_ENABLED=false`).** Adds a server by its Battlemetrics ID without any Rust+ pairing. Needs admin rights with `RPP_NEED_ADMIN_PRIVILEGES` (default).

Subcommand | Options | Description | Required
---------- | ------- | ----------- | --------
`add` | &nbsp; | Add a server by its Battlemetrics ID. | &nbsp;
&nbsp; | `battlemetricsid` | The Battlemetrics server ID. | `True`
`remove` | &nbsp; | Remove a server by its Battlemetrics ID. | &nbsp;
&nbsp; | `battlemetricsid` | The Battlemetrics server ID. | `True`
`list` | &nbsp; | List the configured servers. | &nbsp;


## **/stack**

> **Display the stack size of an item.**

Subcommand | Options | Description | Required
---------- | ------- | ----------- | --------
&nbsp; | `name` | The name of the item. | `False`
&nbsp; | `id` | The id of the item. | `False`


## **/status**

> **Health of the bot** (only visible to you): version, bot uptime and Discord ping; the Rust+ connection, how long the socket is open, the last poll and the disconnects since the start; when the account token expires and whether Facepunch currently refuses it; whether the push listener runs, how many notifications arrived and when the push registration expires; the warnings of the last hour and the last five warning lines.


## **/storagemonitor**

> **Operations on Storage Monitors.**

Subcommand | Options | Description | Required
---------- | ------- | ----------- | --------
`edit` | &nbsp; | Edit the properties of a Storage Monitor. | &nbsp;
&nbsp; | `id` | The ID of the Storage Monitor. | `True`
&nbsp; | `image` | Set the image that best represent the Storage Monitor. | `True`

![Discord Slash Command storagemonitor Image](images/slash_commands/storagemonitor.png)


## **/switch**

> **Operations on Smart Switches.**

Subcommand | Options | Description | Required
---------- | ------- | ----------- | --------
`edit` | &nbsp; | Edit the properties of a Smart Switch. | &nbsp;
&nbsp; | `id` | The ID of the Smart Switch. | `True`
&nbsp; | `image` | Set the image that best represent the Smart Switch. | `True`

![Discord Slash Command switch Image](images/slash_commands/switch.png)


## **/team**

> **Configure the manual team of the active server (Battlemetrics-only mode).** Members can be added/removed by in-game name and/or Battlemetrics player ID; the team message shows their Battlemetrics status, session time and playtime.

Subcommand | Options | Description | Required
---------- | ------- | ----------- | --------
`add` | &nbsp; | Add a player to the team. | &nbsp;
&nbsp; | `name` | The in-game player name. | `False`
&nbsp; | `playerid` | The Battlemetrics player ID. | `False`
`remove` | &nbsp; | Remove a player from the team. | &nbsp;
&nbsp; | `name` | The in-game player name. | `False`
&nbsp; | `playerid` | The Battlemetrics player ID. | `False`
`list` | &nbsp; | Show the manual team. | &nbsp;


## **/teamstats**

> **Online time, sessions and deaths of the team this week** (ISO week in the time zone of the settings channel), most online time first. When the week changes, the finished week is posted to the activity channel as the weekly report. The numbers are kept in the instance file, a restart keeps the week.


## **/upkeep**

> **Get the upkeep cost of an item.**

Subcommand | Options | Description | Required
---------- | ------- | ----------- | --------
&nbsp; | `name` | The name of the item. | `False`
&nbsp; | `id` | The id of the item. | `False`

![Discord Slash Command upkeep Image](images/slash_commands/upkeep.png)


## **/uptime**

> **Display uptime of the bot and server.**

Subcommand | Options | Description | Required
---------- | ------- | ----------- | --------
`bot` | &nbsp; | Display uptime of bot. | &nbsp;
`server` | &nbsp; | Display uptime of server. | &nbsp;

![Discord Slash Command uptime Image](images/slash_commands/uptime.png)

## **/whitelist**

> **Whitelist a user for in-game bot commands.** Administrator only. The whitelist is only used while `/ingameaccess` is in `whitelist` mode.

Subcommand | Options | Description | Required
---------- | ------- | ----------- | --------
`add` | &nbsp; | Add user to the whitelist. | &nbsp;
&nbsp; | `steamid` | The steamid of the user. | `True`
`remove` | &nbsp; | Remove user from the whitelist. | &nbsp;
&nbsp; | `steamid` | The steamid of the user. | `True`
`show` | &nbsp; | Show whitelisted users. | &nbsp;

## **/voice**

> **Operations on Voice Feature.**

Subcommand | Options | Description | Required
---------- | ------- | ----------- | --------
`join` | &nbsp; | Bot Joins a Voicechannel. | &nbsp;
`leave` | &nbsp; | Bot Leaves a Voicechannel. | &nbsp;

![Discord Slash Command uptime Image](images/slash_commands/voice.png)


# In-Game Commands

In-Game Command | Description
--------------- | -----------
[**afk**](commands.md#afk) | Get the currently afk players in your team.
[**alive**](commands.md#alive) | Get the player with the longest time alive.
[**cargo**](commands.md#cargo) | Get information about CargoShip (Location, time till enters egress stage, time since last on map). (the Rust+ API no longer reports it: switched off, see `RPP_MAP_EVENTS_ENABLED`)
[**chinook**](commands.md#chinook) | Get information about Chinook 47 (Location, time since last on map). (the Rust+ API no longer reports it: switched off, see `RPP_MAP_EVENTS_ENABLED`)
[**connection/connections**](commands.md#connectionconnections) | Get recent connection events.
[**craft**](commands.md#craft-ingame) | Display the cost to craft an item.
[**death/deaths**](commands.md#deathdeaths) | Get recent death events.
[**decay**](commands.md#decay-ingame) | Display the decay time of an item.
[**deepsea**](commands.md#deepsea) | Get information about the Deep Sea. (the Rust+ API no longer reports it: switched off, see `RPP_MAP_EVENTS_ENABLED`)
[**despawn**](commands.md#despawn-ingame) | Display the despawn time of an item.
[**events**](commands.md#events) | Get recent events.
[**heli**](commands.md#heli) | Get information about Patrol Helicopter (Location, time since last downed, time since last on map). (the Rust+ API no longer reports it: switched off, see `RPP_MAP_EVENTS_ENABLED`)
[**large**](commands.md#large) | Get information about Large Oil Rig (Time till crate unlocks, time since last trigger). (the Rust+ API no longer reports it: switched off, see `RPP_MAP_EVENTS_ENABLED`)
[**leader**](commands.md#leader-1) | Give/Take the Team Leadership.
[**marker**](commands.md#marker) | Set custom markers anywhere on the map.
[**market**](commands.md#market-ingame) | Search for items in vending machines or subscribe/unsubscribe to items. (the Rust+ API no longer reports it: switched off, see `RPP_MAP_EVENTS_ENABLED`)
[**mute**](commands.md#mute) | Mute the bot from the In-Game Team Chat.
[**note/notes**](commands.md#notenotes) | Create notes about meaningful things.
[**offline**](commands.md#offline) | Get the currently offline players in your team.
[**online**](commands.md#online) | Get the currently online players in your team.
[**player/players**](commands.md#playerplayers) | Get the names and playtime of the currently online players on the server (Based on Battlemetrics).
[**pop**](commands.md#pop) | Get the current population of the server including queue size and max population.
[**prox**](commands.md#prox) | Get the distance to the three closest teammates.
[**recycle**](commands.md#recycle-ingame) | Display the output of recycling an item.
[**research**](commands.md#research-ingame) | Display the cost to research an item.
[**send**](commands.md#send) | Send a message to a discord user.
[**small**](commands.md#small) | Get information about Small Oil Rig (Time till crate unlocks, time since last trigger). (the Rust+ API no longer reports it: switched off, see `RPP_MAP_EVENTS_ENABLED`)
[**stack**](commands.md#stack-ingame) | Display the stack size of an item.
[**steamid**](commands.md#steamid) | Get the steamid of a teammate.
[**team**](commands.md#team) | Get the names of all members in the team.
[**time**](commands.md#time) | Get the current time In-Game and time till day/night.
[**timer**](commands.md#timer) | Set custom timers that will notify whenever the timer have expired.
[**tr**](commands.md#tr) | Translate a text to another language.
[**trf**](commands.md#trf) | Translate a text from one language to another.
[**tts**](commands.md#tts) | Send a Text-To-Speech message to the Discord teamchat channel.
[**unmute**](commands.md#unmute) | Unmute the bot from the In-Game Team Chat.
[**upkeep**](commands.md#upkeep) | Get the upkeep time of all connected tool cupboard monitors.
[**uptime**](commands.md#uptime-ingame) | Display uptime of the bot and server.
[**vendor**](commands.md#vendor) | Get information about the Traveling Vendor (Current Location, Time since last vendor) (the Rust+ API no longer reports it: switched off, see `RPP_MAP_EVENTS_ENABLED`)
[**wipe**](commands.md#wipe) | Get the time since it was wiped.



## **afk**

> **Get the currently afk players in your team.** Definition of AFK for this command is inactivity (No change in XY-coordinate) for more than 5 minutes.
<br>Command: `!afk`

![In-Game Command afk Image](images/ingame_commands/afk_ingame.png)


## **alive**

> **Get the player with the longest time alive or the alive time of a teammate.**
<br>Command: `!alive`
<br>Command: `!alive Alle`

![In-Game Command alive Image](images/ingame_commands/alive_ingame.png)


## **cargo**

> **Get information about CargoShip (Location, time till enters egress stage, time since last on map).**
<br>Command: `!cargo`

![In-Game Command cargo Image](images/ingame_commands/cargo_ingame.png)


## **chinook**

> **Get information about Chinook 47 (Location, time since last on map).**
<br>Command: `!chinook`

![In-Game Command chinook Image](images/ingame_commands/chinook_ingame.png)


## **connection/connections**

> **Get recent connection events of the team or from a specific teammate.**
<br>Command: `!connections`
<br>Command: `!connection Alle`

![In-Game Command connection Image](images/ingame_commands/connection_ingame.png)


## **craft ingame**

> **Display the cost to craft an item (Quantity is optional).**
<br>Command: `!craft <item-name> <quantity>`
<br>Command: `!craft Assault Rifle 10`
<br>Command: `!craft rocket 100`

![In-Game Command craft Image](images/ingame_commands/craft_ingame.png)


## **death/deaths**

> **Get recent death events of the team or from a specific teammate.**
<br>Command: `!deaths`
<br>Command: `!death Alle`

![In-Game Command death Image](images/ingame_commands/death_ingame.png)


## **decay ingame**

> **Display the decay time of an item.**
<br>Command: `!decay`
<br>Command: `!decay Sheet Metal Door`
<br>Command: `!decay Tug Boat 100`
<br>Command: `!decay armored wall 450`

![In-Game Command decay Image](images/ingame_commands/decay_ingame.png)


## **deepsea**

> **Get information about the Deep Sea.** The bot recognizes the Deep Sea by vending machines outside the map grid; the Rust+ API no longer reports vending machines, so the command does nothing while `RPP_MAP_EVENTS_ENABLED` is off (default).
<br>Command: `!deepsea`


## **despawn ingame**

> **Display the despawn time of an item.**
<br>Command: `!despawn <item-name>`


## **events**

> **Get recent In-Game events.** Available events are cargo, heli, small, large, chinook. The Rust+ API no longer reports these events, so the command does nothing while `RPP_MAP_EVENTS_ENABLED` is off (default).
<br>Command: `!events` - Get last 5 events
<br>Command: `!events 3` - Get last 3 events
<br>Command: `!events cargo` - Get last 5 events from cargo
<br>Command: `!events cargo 2` - Get last 2 events from cargo

![In-Game Command events Image](images/ingame_commands/events_ingame.png)


## **heli**

> **Get information about Patrol Helicopter (Location, time since last downed, time since last on map).**
<br>Command: `!heli`

![In-Game Command heli Image](images/ingame_commands/heli_ingame.png)


## **large**

> **Get information about Large Oil Rig (Time till crate unlocks, time since last trigger).**
<br>Command: `!large`

![In-Game Command large Image](images/ingame_commands/large_ingame.png)


## **leader**

> **Give/Take the Team Leadership.** Calling the leader command alone will give the caller leadership. You can also give the leadership to a team member by writing the exact name of the team member after the command (case-insensitive; it must match exactly one team member). Sent from the Discord `commands` channel, the name form needs admin rights with `RPP_NEED_ADMIN_PRIVILEGES` (default).
<br>`This command only works if the leader command is switched on in the settings channel and the current leader is an account paired with the bot.`

Subcommand | Description | Required
---------- | ----------- | --------
`<team_member_name>` | The exact name of a team member (`!leader <name>`). | `False`

![In-Game Command leader Image](images/ingame_commands/leader_ingame.png)


## **marker**

> **Set custom markers anywhere on the map.** This command can be very useful for small stash locations. Place down a small stash, create a marker on that spot and be able to navigate back to that exact place at a later stage. To list all registered markers, run `!markers`.

Subcommand | Description | Required
---------- | ----------- | --------
`add` | Add a custom marker (`!marker add <name>`). | `False`
`remove` | Remove a custom marker (`!marker remove <id>`). | `False`
`<marker_name>` | Calling with the name of the marker will let you navigate to that marker (`!marker <name>`). | `False`

![In-Game Command marker Image](images/ingame_commands/marker_ingame.png)


## **market ingame**

> **Search for items in vending machines or subscribe/unsubscribe to items.**
<br>Command: `!market search sell Thompson`
<br>Command: `!market sub sell m249`
<br>Command: `!market sub all Scrap`
<br>Command: `!market unsub sell m249`
<br>Command: `!market list`

Subcommand | Description | Required
---------- | ----------- | --------
`search` | Search for an item in Vending Machines (`!market search sell thompson`). | `False`
`sub` | Subscribe to an item in Vending Machines (`!market sub all thompson`). | `False`
`unsub` | Unsubscribe to an item in Vending Machines (`!market unsub sell thompson`). | `False`
`list` | Display the subscription list (`!market list`). | `False`

![In-Game Command market Image](images/ingame_commands/market_ingame.png)


## **mute**

> **Mute the bot from the In-Game Team Chat.** This will mute everything the bot would normally say in Team Chat such as command response, event notifications, timers, Smart Device notifications.
<br>Command: `!mute`

![In-Game Command mute Image](images/ingame_commands/mute_ingame.png)


## **note/notes**

> **Create notes about meaningful things.** To list all registered notes run `!notes`, all note ids will be presented as well.

Subcommand | Description | Required
---------- | ----------- | --------
`add` | Add a note (`!note add <text>`). | `False`
`remove` | Remove a note (`!note remove <id>`). | `False`

![In-Game Command notes Image](images/ingame_commands/notes_ingame.png)


## **offline**

> **Get the currently offline players in your team.**
<br>Command: `!offline`

![In-Game Command offline Image](images/ingame_commands/offline_ingame.png)


## **online**

> **Get the currently online players in your team.**
<br>Command: `!online`

![In-Game Command online Image](images/ingame_commands/online_ingame.png)


## **player/players**

> **Get the names and playtime of the currently online players on the server (Based on Battlemetrics).** To get all the currently online players on the server run `!players`. To get the information from a certain player run `!player <name or part of name>`.

![In-Game Command players Image](images/ingame_commands/players_ingame.png)
![In-Game Command player Image](images/ingame_commands/player_ingame.png)


## **pop**

> **Get the current population of the server including queue size and max population.**
<br>Command: `!pop`

![In-Game Command pop Image](images/ingame_commands/pop_ingame.png)


## **prox**

> **Get the distance to the three closest teammates.** To get the three closest teammates run `!prox`. To get the distance to a team member run `!prox <name or part of name>`.

![In-Game Command prox Image](images/ingame_commands/prox_ingame.png)


## **recycle ingame**

> **Display the output of recycling an item (Quantity is optional).**
<br>Command: `!recycle <item-name> <quantity>`
<br>Command: `!recycle Assault Rifle 10`
<br>Command: `!recycle rocket 100`

![In-Game Command recycle Image](images/ingame_commands/recycle_ingame.png)


## **research ingame**

> **Display the cost to research an item.**
<br>Command: `!research <item-name>`
<br>Command: `!research Assault Rifle`
<br>Command: `!research rocket`

![In-Game Command research Image](images/ingame_commands/research_ingame.png)


## **send**

> **Send a message to a discord user.**
<br>Command: `!send Alle Hello my friend!`

![In-Game Command send Image](images/ingame_commands/send_ingame.png)


## **small**

> **Get information about Small Oil Rig (Time till crate unlocks, time since last trigger).**
<br>Command: `!small`

![In-Game Command small Image](images/ingame_commands/small_ingame.png)


## **stack ingame**

> **Display the stack size of an item.**
<br>Command: `!stack <item-name>`


## **steamid**

> **Get the steamid of a teammate.**

Subcommand | Description | Required
---------- | ----------- | --------
`<team_member_name>` | The name or part of the name of a team member (`!steamid <name>`). | `False`

![In-Game Command steamid Image](images/ingame_commands/steamid_ingame.png)


## **team**

> **Get the names of all members in the team.**
<br>Command: `!team`

![In-Game Command team Image](images/ingame_commands/team_ingame.png)


## **time**

> **Get the current time In-Game and time till day/night.**
<br>Command: `!time`

![In-Game Command time Image](images/ingame_commands/time_ingame.png)


## **timer**

> **Set custom timers that will notify whenever the timer have expired.** To list all registered timers run `!timers`.
<br>`The argument <time> is used to set time in the format: 2h15m or 15m10s etc... (not space between d/h/m/s).`

Subcommand | Description | Required
---------- | ----------- | --------
`add` | Add a custom timer (`!timer add <time> <text>`). | `False`
`remove` | Remove a custom timer (`!timer remove <id>`). | `False`

![In-Game Command timer Image](images/ingame_commands/timer_ingame.png)


## **tr**

> **Translate a text from English to another language.**
<br>Command: `!tr <language-code> <Text>`

Subcommand | Description | Required
---------- | ----------- | --------
`language` | Get the language code (`!tr language <language>`). | `False`
`<language-code>` | Translate the text to this language (`!tr <language> <text>`). | `False`

![In-Game Command get language code Image](images/ingame_commands/language_code_ingame.png)
![In-Game Command translateTo Image](images/ingame_commands/translateTo_ingame.png)


## **trf**

> **Translate a text from a language to another language.**
<br>Command: `!trf <language-code-from> <language-code-to> <Text>`

![In-Game Command translateFrom Image](images/ingame_commands/translateFrom_ingame.png)

## **tts**

> **Send a Text-To-Speech message to the Discord teamchat channel.** To execute a Text-To-Speech command run `!tts <text>`.
<br>Command: `!tts <text>`

![In-Game Command tts Image](images/ingame_commands/tts_ingame.png)


## **unmute**

> **Unmute the bot from the In-Game Team Chat.**
<br>Command: `!unmute`

![In-Game Command unmute Image](images/ingame_commands/unmute_ingame.png)


## **upkeep**

> **Get the upkeep time of all connected tool cupboard monitors.**
<br>Command: `!upkeep`

![In-Game Command upkeep Image](images/ingame_commands/upkeep_ingame.png)


## **uptime ingame**

> **Display the uptime of the bot and server.**
<br>Command: `!uptime`

![In-Game Command uptime Image](images/ingame_commands/uptime_ingame.png)


## **vendor**

> **Get information about the Traveling Vendor (Current Location, Time since last Traveling Vendor).** The Rust+ API no longer reports the Traveling Vendor, so the command does nothing while `RPP_MAP_EVENTS_ENABLED` is off (default).
<br>Command: `!vendor`

![In-Game Command vendor Image](images/ingame_commands/vendor_ingame.png)


## **wipe**

> **Get the time since it was wiped.**
<br>Command: `!wipe`

![In-Game Command wipe Image](images/ingame_commands/wipe_ingame.png)
