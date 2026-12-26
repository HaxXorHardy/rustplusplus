/*
    Copyright (C) 2022 Alexander Emanuelsson (alexemanuelol)

    This program is free software: you can redistribute it and/or modify
    it under the terms of the GNU General Public License as published by
    the Free Software Foundation, either version 3 of the License, or
    (at your option) any later version.

    This program is distributed in the hope that it will be useful,
    but WITHOUT ANY WARRANTY; without even the implied warranty of
    MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
    GNU General Public License for more details.

    You should have received a copy of the GNU General Public License
    along with this program.  If not, see <https://www.gnu.org/licenses/>.

    https://github.com/alexemanuelol/rustplusplus

*/

const Discord = require('discord.js');

const BattlemetricsServer = require('../util/battlemetricsServer.js');
const Client = require('../structures/clientRegistry.js');
const Constants = require('../util/constants.js');
const DiscordTools = require('./discordTools.js');
const InstanceUtils = require('../util/instanceUtils.js');
const RustPlusAuth = require('../util/rustplusAuth.js');
const RustPlusMode = require('../util/rustplusMode.js');
const ManualTeam = require('../util/manualTeam.js');
const Timer = require('../util/timer');
const ForcedWipe = require('../util/forcedWipe.js');
const GuildSettings = require('../util/guildSettings.js');
const DeviceImages = require('../util/deviceImages.js');
const StorageAlerts = require('../util/storageAlerts.js');
const SwitchGroupSchedule = require('../util/switchGroupSchedule.js');
const TeamStats = require('../util/teamStats.js');
const SwitchGroupState = require('../util/switchGroupState.js');
const SwitchTimeouts = require('../util/switchTimeouts.js');
const RustPlusSync = require('../util/rustplusSync.js');

function isValidUrl(url) {
    if (url.startsWith('https') || url.startsWith('http')) return true;
    return false;
}

/*
    The paired Discord user of a server. The login registers the Discord user of a steam account, without one the
    texts fall back to the bot itself.
*/
async function getPairedUser(guildId, server) {
    if (!server || !server.steamId) return null;

    const credentials = InstanceUtils.readCredentialsFile(guildId);
    const pairing = (credentials && credentials[server.steamId]) ? credentials[server.steamId] : null;
    if (!pairing || !pairing.discord_user_id) return null;

    return await DiscordTools.getUserById(guildId, pairing.discord_user_id);
}

function getUserName(user) {
    if (user && user.user && user.user.username) return user.user.username;
    if (Client.client.user && Client.client.user.username) return Client.client.user.username;
    return '-';
}

module.exports = {
    getEmbed: function (options = {}) {
        const embed = new Discord.EmbedBuilder();

        if (options.hasOwnProperty('title')) embed.setTitle(options.title);
        if (options.hasOwnProperty('color')) embed.setColor(options.color);
        if (options.hasOwnProperty('description')) embed.setDescription(options.description);
        if (options.hasOwnProperty('thumbnail') && options.thumbnail !== '') embed.setThumbnail(options.thumbnail);
        if (options.hasOwnProperty('image')) embed.setImage(options.image);
        if (options.hasOwnProperty('url') && options.url !== '') embed.setURL(options.url);
        if (options.hasOwnProperty('author')) embed.setAuthor(options.author);
        if (options.hasOwnProperty('footer')) embed.setFooter(options.footer);
        if (options.hasOwnProperty('timestamp')) embed.setTimestamp();
        if (options.hasOwnProperty('fields')) embed.setFields(...options.fields);

        return embed;
    },

    getSmartSwitchEmbed: function (guildId, serverId, entityId) {
        const instance = Client.client.getInstance(guildId);
        const entity = instance.serverList[serverId].switches[entityId];
        const grid = entity.location !== null ? ` (${entity.location})` : '';

        return module.exports.getEmbed({
            title: `${entity.name}${grid}`,
            color: entity.active ? Constants.COLOR_ACTIVE : Constants.COLOR_INACTIVE,
            description: `**ID**: \`${entityId}\``,
            thumbnail: DeviceImages.url(entity.image),
            footer: { text: `${entity.server}` },
            fields: [{
                name: Client.client.intlGet(guildId, 'customCommand'),
                value: `\`${instance.generalSettings.prefix}${entity.command}\``,
                inline: true
            }],
            timestamp: true
        });
    },

    /* Rust servers write their description with escaped line breaks ("\n" as two characters):
     * turn them into real ones and drop the spaces around them. */
    formatServerDescription: function (text) {
        if (typeof text !== 'string') return '';
        return text
            .replace(/\\r\\n|\\n|\\r/g, '\n')
            .replace(/\\t/g, ' ')
            .split('\n').map((line) => line.trim()).join('\n')
            .replace(/\n{3,}/g, '\n\n')
            .trim();
    },

    /* Discord embeds should not be flooded by the long Rust server descriptions of Battlemetrics. */
    shortenServerDescription: function (text, maxLength = 300) {
        const formatted = module.exports.formatServerDescription(text);
        if (formatted.length <= maxLength) return formatted;

        const cut = formatted.slice(0, maxLength);
        const newline = cut.lastIndexOf('\n');
        const space = cut.lastIndexOf(' ');
        const breakAt = (newline > maxLength * 0.6) ? newline : ((space > maxLength * 0.6) ? space : maxLength);

        return `${cut.slice(0, breakAt).trimEnd()}…`;
    },

    /* Suffix and legend for Battlemetrics players that are matched by name only (no Steam ID match). */
    battlemetricsNameMatchSuffix: function (bmPlayer) {
        return (bmPlayer && bmPlayer.positiveMatch === true) ? '' : '~';
    },

    battlemetricsMatchLegend: function (guildId) {
        return Client.client.intlGet(guildId, 'battlemetricsNameMatchedLegend');
    },

    getServerEmbed: async function (guildId, serverId) {
        const instance = Client.client.getInstance(guildId);
        const server = instance.serverList[serverId];

        if (RustPlusMode.isDisabled()) {
            const bmId = server.battlemetricsId;
            const bmInstance = (bmId !== null && bmId !== undefined) ?
                Client.client.battlemetricsInstances[bmId] : null;

            let description = '';
            if (bmId !== null && bmId !== undefined) {
                const bmIdLink = `[${bmId}](${Constants.BATTLEMETRICS_SERVER_URL}${bmId})`;
                description += `__**${Client.client.intlGet(guildId, 'battlemetricsId')}:**__ ${bmIdLink}\n`;

                if (bmInstance) {
                    description += `__**${Client.client.intlGet(guildId, 'streamerMode')}:**__ `;
                    description += (bmInstance.streamerMode ? Client.client.intlGet(guildId, 'onCap') :
                        Client.client.intlGet(guildId, 'offCap')) + '\n';
                }
            }

            const serverDescription = (bmInstance && bmInstance.lastUpdateSuccessful &&
                bmInstance.server_rust_description) ? bmInstance.server_rust_description : server.description;
            description += `\n${module.exports.shortenServerDescription(serverDescription)}`;

            const fields = [{
                name: Client.client.intlGet(guildId, 'connect'),
                value: `\`${server.connect === null || server.connect === undefined ?
                    Client.client.intlGet(guildId, 'unavailable') : server.connect}\``,
                inline: true
            }];

            if (bmInstance && bmInstance.lastUpdateSuccessful) {
                const online = bmInstance.server_status === true;
                fields.push({
                    name: Client.client.intlGet(guildId, 'players'),
                    value: `\`${bmInstance.server_players ?? '-'}/${bmInstance.server_maxPlayers ?? '-'}\``,
                    inline: true
                });
                fields.push({
                    name: Client.client.intlGet(guildId, 'serverStatus'),
                    value: (online ? Constants.ONLINE_EMOJI : Constants.OFFLINE_EMOJI) +
                        ` ${Client.client.intlGet(guildId, online ? 'online' : 'offline')}`,
                    inline: true
                });
            }

            return module.exports.getEmbed({
                title: `${(bmInstance && bmInstance.server_name) ? bmInstance.server_name : server.title}`,
                color: Constants.COLOR_DEFAULT,
                description: description.slice(0, 4000),
                thumbnail: `${server.img}`,
                fields: fields
            });
        }

        const pairedUser = await getPairedUser(guildId, server);
        let hoster = pairedUser ? getUserName(pairedUser) : Client.client.intlGet(guildId, 'unknown');

        let description = '';
        if (server.battlemetricsId !== null) {
            const bmId = server.battlemetricsId;
            const bmIdLink = `[${bmId}](${Constants.BATTLEMETRICS_SERVER_URL}${bmId})`;
            description += `__**${Client.client.intlGet(guildId, 'battlemetricsId')}:**__ ${bmIdLink}\n`;

            const bmInstance = Client.client.battlemetricsInstances[bmId];
            if (bmInstance) {
                description += `__**${Client.client.intlGet(guildId, 'streamerMode')}:**__ `;
                description += (bmInstance.streamerMode ? Client.client.intlGet(guildId, 'onCap') :
                    Client.client.intlGet(guildId, 'offCap')) + '\n';
            }
        }
        description += `\n${module.exports.formatServerDescription(server.description)}`;

        return module.exports.getEmbed({
            title: `${server.title}`,
            color: Constants.COLOR_DEFAULT,
            /* Discord refuses an embed description over 4096 characters, which would leave the server message unsent. */
            description: description.slice(0, 4000),
            thumbnail: `${server.img}`,
            fields: [{
                name: Client.client.intlGet(guildId, 'connect'),
                value: `\`${server.connect === null ?
                    Client.client.intlGet(guildId, 'unavailable') : server.connect}\``,
                inline: true
            },
            {
                name: Client.client.intlGet(guildId, 'hoster'),
                value: `\`${hoster} (${server.steamId})\``,
                inline: false
            }]
        });
    },

    getTrackerEmbed: function (guildId, trackerId) {
        const instance = Client.client.getInstance(guildId);
        const tracker = instance.trackers[trackerId];
        const battlemetricsId = tracker.battlemetricsId;
        const bmInstance = Client.client.battlemetricsInstances[battlemetricsId];

        const successful = bmInstance && bmInstance.lastUpdateSuccessful ? true : false;

        const battlemetricsLink = `[${battlemetricsId}](${Constants.BATTLEMETRICS_SERVER_URL}${battlemetricsId})`;
        const serverStatus = !successful ? Constants.NOT_FOUND_EMOJI :
            (bmInstance.server_status ? Constants.ONLINE_EMOJI : Constants.OFFLINE_EMOJI);

        let description = `__**Battlemetrics ID:**__ ${battlemetricsLink}\n`;
        description += `__**${Client.client.intlGet(guildId, 'serverId')}:**__ ${tracker.serverId}\n`;
        description += `__**${Client.client.intlGet(guildId, 'serverStatus')}:**__ ${serverStatus}\n`;
        description += `__**${Client.client.intlGet(guildId, 'streamerMode')}:**__ `;
        description += (!bmInstance ? Constants.NOT_FOUND_EMOJI : (bmInstance.streamerMode ?
            Client.client.intlGet(guildId, 'onCap') : Client.client.intlGet(guildId, 'offCap'))) + '\n';
        description += `__**${Client.client.intlGet(guildId, 'clanTag')}:**__ `;
        description += tracker.clanTag !== '' ? `\`${tracker.clanTag}\`` : '';

        let totalCharacters = description.length;
        let fieldIndex = 0
        let playerName = [''], playerId = [''], playerStatus = [''];
        let hasNameMatched = false;
        let playerNameCharacters = 0, playerIdCharacters = 0, playerStatusCharacters = 0;
        for (const player of tracker.players) {
            const bmPlayer = (successful && player.playerId && bmInstance.players.hasOwnProperty(player.playerId)) ?
                bmInstance.players[player.playerId] : null;
            const nameMatchSuffix = bmPlayer ? module.exports.battlemetricsNameMatchSuffix(bmPlayer) : '';
            if (nameMatchSuffix !== '') hasNameMatched = true;

            let name = `${player.name}${nameMatchSuffix}`;

            const nameMaxLength = Constants.EMBED_FIELD_MAX_WIDTH_LENGTH_3;
            name = name.length <= nameMaxLength ? name : name.substring(0, nameMaxLength - 2) + '..';
            name += '\n';

            let id = '';
            let status = '';

            const steamIdLink = Constants.GET_STEAM_PROFILE_LINK(player.steamId);
            const bmIdLink = Constants.GET_BATTLEMETRICS_PROFILE_LINK(player.playerId);

            const isNewLine = (player.steamId !== null && player.playerId !== null) ? true : false;
            id += `${player.steamId !== null ? steamIdLink : ''}`;
            id += `${player.steamId !== null && player.playerId !== null ? ' /\n' : ''}`;
            id += `${player.playerId !== null ? bmIdLink : ''}`;
            id += `${player.steamId === null && player.playerId === null ?
                Client.client.intlGet(guildId, 'empty') : ''}`;
            id += '\n';

            if (!successful || !bmInstance.players.hasOwnProperty(player.playerId)) {
                status += `${Constants.NOT_FOUND_EMOJI}\n`;
            }
            else {
                let time = null;
                if (bmInstance.players[player.playerId]['status']) {
                    time = bmInstance.getOnlineTime(player.playerId);
                    status += `${Constants.ONLINE_EMOJI}`;
                }
                else {
                    time = bmInstance.getOfflineTime(player.playerId);
                    status += `${Constants.OFFLINE_EMOJI}`;
                }
                status += time !== null ? ` [${time[1]}]\n` : '\n';
            }

            if (isNewLine) {
                name += '\n';
                status += '\n';
            }

            if (totalCharacters + (name.length + id.length + status.length) >= Constants.EMBED_MAX_TOTAL_CHARACTERS) {
                break;
            }

            if ((playerNameCharacters + name.length) > Constants.EMBED_MAX_FIELD_VALUE_CHARACTERS ||
                (playerIdCharacters + id.length) > Constants.EMBED_MAX_FIELD_VALUE_CHARACTERS ||
                (playerStatusCharacters + status.length) > Constants.EMBED_MAX_FIELD_VALUE_CHARACTERS) {
                fieldIndex += 1;

                playerName.push('');
                playerId.push('');
                playerStatus.push('');

                playerNameCharacters = 0;
                playerIdCharacters = 0;
                playerStatusCharacters = 0;
            }

            playerNameCharacters += name.length;
            playerIdCharacters += id.length;
            playerStatusCharacters += status.length;

            totalCharacters += name.length + id.length + status.length;

            playerName[fieldIndex] += name;
            playerId[fieldIndex] += id;
            playerStatus[fieldIndex] += status;
        }

        const fields = [];
        for (let i = 0; i < (fieldIndex + 1); i++) {
            fields.push({
                name: i === 0 ? `__${Client.client.intlGet(guildId, 'name')}__\n\u200B` : '\u200B',
                value: playerName[i] !== '' ? playerName[i] : Client.client.intlGet(guildId, 'empty'),
                inline: true
            });
            fields.push({
                name: i === 0 ? `__${Client.client.intlGet(guildId, 'steamId')}__ /\n` +
                    `__${Client.client.intlGet(guildId, 'battlemetricsId')}__` : '\u200B',
                value: playerId[i] !== '' ? playerId[i] : Client.client.intlGet(guildId, 'empty'),
                inline: true
            });
            fields.push({
                name: i === 0 ? `__${Client.client.intlGet(guildId, 'status')}__\n\u200B` : '\u200B',
                value: playerStatus[i] !== '' ? playerStatus[i] : Client.client.intlGet(guildId, 'empty'),
                inline: true
            });
        }

        if (hasNameMatched) description += `\n${module.exports.battlemetricsMatchLegend(guildId)}`;

        return module.exports.getEmbed({
            title: `${tracker.name}`,
            color: Constants.COLOR_DEFAULT,
            description: description,
            thumbnail: `${tracker.img}`,
            footer: { text: `${tracker.title}` },
            fields: fields,
            timestamp: true
        });
    },

    getSmartAlarmEmbed: function (guildId, serverId, entityId) {
        const instance = Client.client.getInstance(guildId);
        const entity = instance.serverList[serverId].alarms[entityId];
        const grid = entity.location !== null ? ` (${entity.location})` : '';
        let description = `**ID**: \`${entityId}\`\n`;
        description += `**${Client.client.intlGet(guildId, 'lastTrigger')}:** `;

        if (entity.lastTrigger !== null) {
            const lastTriggerDate = new Date(entity.lastTrigger * 1000);
            const timeSinceTriggerSeconds = Math.floor((new Date() - lastTriggerDate) / 1000);
            const time = Timer.secondsToFullScale(timeSinceTriggerSeconds);
            description += `${time}`;
        }

        return module.exports.getEmbed({
            title: `${entity.name}${grid}`,
            color: entity.active ? Constants.COLOR_ACTIVE : Constants.COLOR_DEFAULT,
            description: description,
            thumbnail: DeviceImages.url(entity.image),
            footer: { text: `${entity.server}` },
            fields: [{
                name: Client.client.intlGet(guildId, 'message'),
                value: `\`${entity.message}\``,
                inline: true
            }, {
                name: Client.client.intlGet(guildId, 'customCommand'),
                value: `\`${instance.generalSettings.prefix}${entity.command}\``,
                inline: false
            }],
            timestamp: true
        });
    },

    getStorageMonitorEmbed: function (guildId, serverId, entityId) {
        const instance = Client.client.getInstance(guildId);
        const entity = instance.serverList[serverId].storageMonitors[entityId];
        const rustplus = Client.client.rustplusInstances[guildId];
        const grid = entity.location !== null ? ` (${entity.location})` : '';

        /*
            Items, capacity and expiry are only polled for the storage monitors of the connected server. A monitor of
            another server (a guild can have several), or one that is not set up yet, has no data yet and is shown with
            the not connected state instead of throwing on the missing data.
        */
        const storage = (rustplus && rustplus.serverId === serverId) ?
            (rustplus.storageMonitors || {})[entityId] : null;

        let description = `**ID** \`${entityId}\``;

        if (!storage) {
            return module.exports.getEmbed({
                title: `${entity.name}${grid}`,
                color: Constants.COLOR_DEFAULT,
                description: `${description}\n${Client.client.intlGet(guildId, 'statusNotConnectedToServer')}`,
                thumbnail: DeviceImages.url(entity.image),
                footer: { text: `${entity.server}` },
                timestamp: true
            });
        }

        if (storage.capacity === 0) {
            return module.exports.getEmbed({
                title: `${entity.name}${grid}`,
                color: Constants.COLOR_DEFAULT,
                description:
                    `${description}\n${Client.client.intlGet(guildId, 'statusNotElectronicallyConnected')}`,
                thumbnail: DeviceImages.url(entity.image),
                footer: { text: `${entity.server}` },
                timestamp: true
            });
        }

        description += `\n**${Client.client.intlGet(guildId, 'type')}** ` +
            `\`${entity.type !== null ? Client.client.intlGet(guildId, entity.type) :
                Client.client.intlGet(guildId, 'unknown')}\``;

        const items = Array.isArray(storage.items) ? storage.items : [];
        const expiry = storage.expiry;
        const capacity = storage.capacity;

        description += `\n**${Client.client.intlGet(guildId, 'slots')}** `;
        description += `\`(${items.length}/${capacity})\``

        if (entity.type === 'toolCupboard') {
            let seconds = 0;
            if (expiry !== 0) {
                seconds = (new Date(expiry * 1000) - new Date()) / 1000;
            }

            let upkeep = null;
            if (seconds === 0) {
                upkeep = `:warning:\`${Client.client.intlGet(guildId, 'decayingCap')}\`:warning:`;
                instance.serverList[serverId].storageMonitors[entityId].upkeep =
                    Client.client.intlGet(guildId, 'decayingCap');
            }
            else {
                let upkeepTime = Timer.secondsToFullScale(seconds);
                upkeep = `\`${upkeepTime}\``;
                instance.serverList[serverId].storageMonitors[entityId].upkeep = `${upkeepTime}`;
            }
            description += `\n**${Client.client.intlGet(guildId, 'upkeep')}** ${upkeep}`;
            Client.client.setInstance(guildId, instance);
        }

        /* The alert rules, so a saved rule (or none) is visible without opening the edit form. */
        if (Array.isArray(entity.alerts) && entity.alerts.length !== 0) {
            description += `\n**${Client.client.intlGet(guildId, 'storageMonitorAlerts')}** ` +
                `\`${StorageAlerts.format(Client.client.items, entity.alerts)}\``;
        }

        let itemName = '', itemQuantity = '', storageItems = new Object();
        for (const item of items) {
            if (storageItems.hasOwnProperty(item.itemId)) {
                storageItems[item.itemId] += item.quantity;
            }
            else {
                storageItems[item.itemId] = item.quantity;
            }
        }

        for (const [id, quantity] of Object.entries(storageItems)) {
            itemName += `\`${Client.client.items.getName(id)}\`\n`;
            itemQuantity += `\`${quantity}\`\n`;
        }

        if (itemName === '') itemName = Client.client.intlGet(guildId, 'empty');
        if (itemQuantity === '') itemQuantity = Client.client.intlGet(guildId, 'empty');

        return module.exports.getEmbed({
            title: `${entity.name}${grid}`,
            color: Constants.COLOR_DEFAULT,
            description: description,
            thumbnail: DeviceImages.url(entity.image),
            footer: { text: `${entity.server}` },
            fields: [
                { name: Client.client.intlGet(guildId, 'item'), value: itemName, inline: true },
                { name: Client.client.intlGet(guildId, 'quantity'), value: itemQuantity, inline: true }
            ],
            timestamp: true
        });
    },

    getSmartSwitchGroupEmbed: function (guildId, serverId, groupId) {
        const instance = Client.client.getInstance(guildId);
        const group = instance.serverList[serverId].switchGroups[groupId];

        let switchName = '', switchId = '', switchActive = '';
        let ownAutomation = false;
        for (const groupSwitchId of group.switches) {
            if (instance.serverList[serverId].switches.hasOwnProperty(groupSwitchId)) {
                const sw = instance.serverList[serverId].switches[groupSwitchId];
                const active = sw.active;
                /*
                    A switch with its own auto setting (AUTO-ON, day/night, ...) is switched back by it right after the
                    group switched it: marked, so "1/3 on" after "off" is explained.
                */
                const automated = Number(sw.autoDayNightOnOff) > 0;
                if (automated) ownAutomation = true;
                switchName += `${sw.name}${sw.location !== null ? ` ${sw.location}` : ''}${automated ? ' ⚙️' : ''}\n`;
                switchId += `${groupSwitchId}\n`;
                if (sw.reachable) {
                    switchActive += `${(active) ? Constants.ONLINE_EMOJI : Constants.OFFLINE_EMOJI}\n`;
                }
                else {
                    switchActive += `${Constants.NOT_FOUND_EMOJI}\n`;
                }
            }
            else {
                instance.serverList[serverId].switchGroups[groupId].switches =
                    instance.serverList[serverId].switchGroups[groupId].switches.filter(e => e !== groupSwitchId);
            }
        }
        Client.client.setInstance(guildId, instance);

        if (switchName === '') switchName = Client.client.intlGet(guildId, 'none');
        if (switchId === '') switchId = Client.client.intlGet(guildId, 'none');
        if (switchActive === '') switchActive = Client.client.intlGet(guildId, 'none');

        const server = instance.serverList[serverId];
        const intl = (key, variables) => Client.client.intlGet(guildId, key, variables);
        const lines = [`**ID**: \`${groupId}\``];

        /* At a glance: all on, some on, all off - of the switches that answer. */
        const state = SwitchGroupState.getGroupState(server, group);
        if (state.total !== 0) {
            let status = `${Constants.ONLINE_EMOJI} ${intl('groupStatusAllOn')}`;
            if (state.on === 0) status = `${Constants.OFFLINE_EMOJI} ${intl('groupStatusAllOff')}`;
            else if (state.on !== state.total) {
                status = `🟡 ${intl('groupStatusSomeOn', { on: `${state.on}`, total: `${state.total}` })}`;
            }
            lines.push(`**${intl('status')}**: ${status}`);
        }

        const mode = SwitchGroupState.getAutoDayNight(group);
        if (mode !== 0) {
            lines.push(`**${intl('groupAutomation')}**: ${intl(mode === 1 ? 'groupAutoDayDesc' : 'groupAutoNightDesc')}`);
        }

        if (group.schedule) {
            lines.push(`**${intl('groupSchedule')}**: ${SwitchGroupSchedule.format(group.schedule, intl('onCap'), intl('offCap'))}` +
                `${group.schedule.timeZone ? '' : ` (${SwitchGroupSchedule.timeZoneOf(group.schedule, GuildSettings.timeZone(guildId))})`}`);
        }

        const alarms = SwitchGroupState.getTriggerAlarms(server, group);
        if (alarms.length !== 0) {
            const seconds = SwitchGroupState.getAlarmOffAfterSeconds(group);
            lines.push(`**${intl('groupAlarmTrigger')}**: ${alarms.map((id) => server.alarms[id].name).join(', ')} → ` +
                (seconds !== 0 ? intl('groupAlarmOffAfter', { time: Timer.secondsToFullScale(seconds) }) :
                    intl('groupAlarmStaysOn')));
        }

        if (ownAutomation) lines.push(`⚙️ ${intl('groupSwitchOwnAutomation')}`);

        const end = SwitchTimeouts.getEnd(guildId, serverId, SwitchTimeouts.groupKey(groupId));
        if (end !== null) {
            lines.push(`**${intl('timerCap')}** ⏱️ ${intl('groupTimerEnds', {
                status: end.value ? intl('onCap') : intl('offCap'),
                time: `<t:${Math.floor(end.endsAtMs / 1000)}:R>`
            })}`);
        }

        return module.exports.getEmbed({
            title: group.name,
            color: Constants.COLOR_DEFAULT,
            description: lines.join('\n'),
            thumbnail: DeviceImages.url(group.image),
            footer: { text: `${instance.serverList[serverId].title}` },
            fields: [
                {
                    name: Client.client.intlGet(guildId, 'customCommand'),
                    value: `\`${instance.generalSettings.prefix}${group.command}\``,
                    inline: false
                },
                { name: Client.client.intlGet(guildId, 'switches'), value: switchName, inline: true },
                { name: 'ID', value: switchId, inline: true },
                { name: Client.client.intlGet(guildId, 'status'), value: switchActive, inline: true }
            ],

            timestamp: true
        });
    },

    getNotFoundSmartDeviceEmbed: function (guildId, serverId, entityId, type) {
        const instance = Client.client.getInstance(guildId);
        const entity = instance.serverList[serverId][type][entityId];
        const grid = entity.location !== null ? ` (${entity.location})` : '';

        return module.exports.getEmbed({
            title: `${entity.name}${grid}`,
            color: Constants.COLOR_INACTIVE,
            description: `**ID**: \`${entityId}\`\n` +
                `${Client.client.intlGet(guildId, 'statusNotFound')} ${Constants.NOT_FOUND_EMOJI}\n\n` +
                Client.client.intlGet(guildId, 'smartDeviceNotFoundHint'),
            thumbnail: DeviceImages.url(entity.image),
            footer: { text: `${entity.server}` }
        });
    },

    getStorageMonitorRecycleEmbed: function (guildId, serverId, entityId, items) {
        const instance = Client.client.getInstance(guildId);
        const entity = instance.serverList[serverId].storageMonitors[entityId];
        const grid = entity.location !== null ? ` (${entity.location})` : '';

        let itemName = '', itemQuantity = '';
        for (const item of items['recycler']) {
            itemName += `\`${Client.client.items.getName(item.itemId)}\`\n`;
            itemQuantity += `\`${item.quantity}\`\n`;
        }

        const embed = module.exports.getEmbed({
            title: `${Client.client.intlGet(guildId, 'resultRecycling')}:`,
            color: Constants.COLOR_DEFAULT,
            thumbnail: DeviceImages.url('recycler.png'),
            footer: { text: `${entity.server} | ${Client.client.intlGet(guildId, 'messageDeletedIn30')}` },
            description: `**${Client.client.intlGet(guildId, 'name')}** ` +
                `\`${entity.name}${grid}\`\n**ID** \`${entityId}\``
        });

        if (itemName === '') itemName = Client.client.intlGet(guildId, 'empty');
        if (itemQuantity === '') itemQuantity = Client.client.intlGet(guildId, 'empty');

        embed.addFields(
            { name: Client.client.intlGet(guildId, 'item'), value: itemName, inline: true },
            { name: Client.client.intlGet(guildId, 'quantity'), value: itemQuantity, inline: true }
        );

        return embed;
    },

    getDecayingNotificationEmbed: function (guildId, serverId, entityId) {
        const instance = Client.client.getInstance(guildId);
        const entity = instance.serverList[serverId].storageMonitors[entityId];
        const grid = entity.location !== null ? ` (${entity.location})` : '';

        return module.exports.getEmbed({
            title: Client.client.intlGet(guildId, 'isDecaying', {
                device: `${entity.name}${grid}`
            }),
            color: Constants.COLOR_INACTIVE,
            description: `**ID** \`${entityId}\``,
            thumbnail: DeviceImages.url(entity.image),
            footer: { text: `${entity.server}` },
            timestamp: true
        });
    },

    getUpkeepWarningEmbed: function (guildId, serverId, entityId, expiry) {
        const instance = Client.client.getInstance(guildId);
        const entity = instance.serverList[serverId].storageMonitors[entityId];
        const grid = entity.location !== null ? ` (${entity.location})` : '';

        return module.exports.getEmbed({
            title: `⏳ ${Client.client.intlGet(guildId, 'upkeepRunsOutTitle', { device: `${entity.name}${grid}` })}`,
            color: '#F5C400',
            description: `**ID** \`${entityId}\`\n` +
                Client.client.intlGet(guildId, 'upkeepRunsOutAt', { time: `<t:${Math.floor(expiry)}:R>` }),
            thumbnail: DeviceImages.url(entity.image),
            footer: { text: `${entity.server}` },
            timestamp: true
        });
    },

    getStorageMonitorDisconnectNotificationEmbed: function (guildId, serverId, entityId) {
        const instance = Client.client.getInstance(guildId);
        const entity = instance.serverList[serverId].storageMonitors[entityId];
        const grid = entity.location !== null ? ` (${entity.location})` : '';

        return module.exports.getEmbed({
            title: Client.client.intlGet(guildId, 'isNoLongerConnected', {
                device: `${entity.name}${grid}`
            }),
            color: Constants.COLOR_INACTIVE,
            description: `**ID** \`${entityId}\``,
            thumbnail: DeviceImages.url(entity.image),
            footer: { text: `${entity.server}` },
            timestamp: true
        });
    },

    getStorageMonitorNotFoundEmbed: async function (guildId, serverId, entityId) {
        const instance = Client.client.getInstance(guildId);
        const server = instance.serverList[serverId];
        const entity = server.storageMonitors[entityId];
        const user = await getPairedUser(guildId, server);
        const grid = entity.location !== null ? ` (${entity.location})` : '';

        return module.exports.getEmbed({
            title: Client.client.intlGet(guildId, 'smartDeviceNotFound', {
                device: `${entity.name}${grid}`,
                user: getUserName(user)
            }),
            color: Constants.COLOR_INACTIVE,
            description: `**ID** \`${entityId}\``,
            thumbnail: DeviceImages.url(entity.image),
            footer: { text: `${entity.server}` },
            timestamp: true
        });
    },

    getSmartSwitchNotFoundEmbed: async function (guildId, serverId, entityId) {
        const instance = Client.client.getInstance(guildId);
        const server = instance.serverList[serverId];
        const entity = server.switches[entityId];
        const user = await getPairedUser(guildId, server);
        const grid = entity.location !== null ? ` (${entity.location})` : '';

        return module.exports.getEmbed({
            title: Client.client.intlGet(guildId, 'smartDeviceNotFound', {
                device: `${entity.name}${grid}`,
                user: getUserName(user)
            }),
            color: Constants.COLOR_INACTIVE,
            description: `**ID** \`${entityId}\``,
            thumbnail: DeviceImages.url(entity.image),
            footer: { text: `${entity.server}` },
            timestamp: true
        });
    },

    /* finished: the weekly report of a past week, else the running week (/teamstats). */
    getTeamStatsEmbed: function (guildId, serverId, stats, finished) {
        const instance = Client.client.getInstance(guildId);
        const server = instance.serverList[serverId];
        const intl = (key, variables) => Client.client.intlGet(guildId, key, variables);
        const players = TeamStats.ranking(stats);

        const lines = players.map((p, index) => {
            const hours = (p.onlineMs / 3600000).toFixed(1);
            return `${index + 1}. **${p.name}**: ${intl('teamStatsLine', {
                hours: hours, sessions: `${p.sessions}`, deaths: `${p.deaths}`
            })}`;
        });

        return module.exports.getEmbed({
            title: `📊 ${intl(finished ? 'teamStatsWeeklyTitle' : 'teamStatsTitle', { week: stats ? stats.week : '-' })}`,
            color: Constants.COLOR_DEFAULT,
            description: lines.length !== 0 ? lines.join('\n').slice(0, 4000) : intl('teamStatsEmpty'),
            footer: { text: server.title },
            timestamp: true
        });
    },

    getWipeChecklistEmbed: function (guildId, serverId, counts) {
        const instance = Client.client.getInstance(guildId);
        const server = instance.serverList[serverId];
        const intl = (key, variables) => Client.client.intlGet(guildId, key, variables);

        const steps = [
            intl('wipeChecklistPair', {
                switches: `${counts.switches}`, alarms: `${counts.alarms}`, monitors: `${counts.storageMonitors}`
            }),
            intl('wipeChecklistGroups', { groups: `${counts.groups}` }),
            intl('wipeChecklistAlerts'),
            intl('wipeChecklistCleared')
        ];

        return module.exports.getEmbed({
            title: `🧹 ${intl('wipeChecklistTitle', { server: server.title })}`,
            color: Constants.COLOR_DEFAULT,
            description: steps.map((step) => `☐ ${step}`).join('\n'),
            footer: { text: server.title },
            timestamp: true
        });
    },

    getRaidDirectMessageEmbed: function (guildId, serverId, alarmId) {
        const instance = Client.client.getInstance(guildId);
        const server = instance.serverList[serverId];
        const alarm = server.alarms[alarmId];
        const intl = (key, variables) => Client.client.intlGet(guildId, key, variables);

        return module.exports.getEmbed({
            title: `🚨 ${intl('raidDirectMessageTitle', { alarm: alarm ? alarm.name : `${alarmId}`, server: server.title })}`,
            color: Constants.COLOR_INACTIVE,
            description: `${alarm && alarm.message ? `${alarm.message}\n\n` : ''}${intl('raidDirectMessageText')}`,
            footer: { text: server.title },
            timestamp: true
        });
    },

    getRaidReportEmbed: function (guildId, serverId, raid) {
        const instance = Client.client.getInstance(guildId);
        const server = instance.serverList[serverId];
        const intl = (key, variables) => Client.client.intlGet(guildId, key, variables);
        const at = (ms) => `<t:${Math.floor(ms / 1000)}:t>`;

        const alarmLines = Object.entries(raid.alarms).map(([id, count]) => {
            const alarm = server.alarms[id];
            return `• ${alarm ? alarm.name : id}: ${count}×`;
        });
        const onlineLines = raid.cameOnline.map((entry) => `• ${entry.name} ${at(entry.atMs)}`);

        return module.exports.getEmbed({
            title: `🛡️ ${intl('raidReportTitle', { server: server.title })}`,
            color: Constants.COLOR_DEFAULT,
            description: `${intl('raidReportTime', {
                start: at(raid.startedMs),
                end: at(raid.lastAlarmMs),
                minutes: `${GuildSettings.raidQuietMinutes(guildId)}`
            })}`,
            fields: [
                { name: intl('raidReportAlarms'), value: alarmLines.join('\n') || '-', inline: true },
                { name: intl('raidReportCameOnline'), value: onlineLines.join('\n') || intl('none'), inline: true }
            ],
            footer: { text: server.title },
            timestamp: true
        });
    },

    /* Several switches of a group that stopped answering, in one embed. */
    getSmartSwitchesNotFoundEmbed: async function (guildId, serverId, entityIds) {
        const instance = Client.client.getInstance(guildId);
        const server = instance.serverList[serverId];
        const user = await getPairedUser(guildId, server);
        const names = entityIds.map((entityId) => {
            const entity = server.switches[entityId];
            return `${entity.name}${entity.location !== null ? ` (${entity.location})` : ''}`;
        });

        return module.exports.getEmbed({
            title: Client.client.intlGet(guildId, 'smartDeviceNotFound', {
                device: names.join(', '),
                user: getUserName(user)
            }),
            color: Constants.COLOR_INACTIVE,
            description: entityIds.map((entityId) => `**ID** \`${entityId}\``).join('\n'),
            thumbnail: DeviceImages.url(server.switches[entityIds[0]].image),
            footer: { text: `${server.title}` },
            timestamp: true
        });
    },

    getSmartAlarmNotFoundEmbed: async function (guildId, serverId, entityId) {
        const instance = Client.client.getInstance(guildId);
        const server = instance.serverList[serverId];
        const entity = server.alarms[entityId];
        const user = await getPairedUser(guildId, server);
        const grid = entity.location !== null ? ` (${entity.location})` : '';

        return module.exports.getEmbed({
            title: Client.client.intlGet(guildId, 'smartDeviceNotFound', {
                device: `${entity.name}${grid}`,
                user: getUserName(user)
            }),
            color: Constants.COLOR_INACTIVE,
            description: `**ID** \`${entityId}\``,
            thumbnail: DeviceImages.url(entity.image),
            footer: { text: `${entity.server}` },
            timestamp: true
        });
    },

    getNewsEmbed: function (guildId, data) {
        return module.exports.getEmbed({
            title: `${Client.client.intlGet(guildId, 'newsCap')}: ${data.title}`,
            color: Constants.COLOR_DEFAULT,
            description: `${data.message}`,
            thumbnail: Constants.DEFAULT_SERVER_IMG,
            timestamp: true
        });
    },

    getTeamLoginEmbed: function (guildId, body, png) {
        return module.exports.getEmbed({
            color: Constants.COLOR_ACTIVE,
            timestamp: true,
            footer: { text: body.name },
            author: {
                name: Client.client.intlGet(guildId, 'userJustConnected', { name: body.targetName }),
                iconURL: (png !== null) ? png : Constants.DEFAULT_SERVER_IMG,
                url: `${Constants.STEAM_PROFILES_URL}${body.targetId}`
            }
        });
    },

    getPlayerDeathEmbed: function (data, body, png) {
        return module.exports.getEmbed({
            color: Constants.COLOR_INACTIVE,
            thumbnail: png,
            title: data.title,
            timestamp: true,
            footer: { text: body.name },
            url: body.targetId !== '' ? `${Constants.STEAM_PROFILES_URL}${body.targetId}` : ''
        });
    },

    getAlarmRaidAlarmEmbed: function (data, body) {
        return module.exports.getEmbed({
            color: Constants.COLOR_ACTIVE,
            timestamp: true,
            footer: { text: body.name },
            title: data.title,
            description: data.message,
            thumbnail: (body.img !== '' && isValidUrl(body.img)) ? body.img : 'attachment://rocket.png'
        });
    },

    getAlarmEmbed: function (guildId, serverId, entityId) {
        const instance = Client.client.getInstance(guildId);
        const entity = instance.serverList[serverId].alarms[entityId];
        const grid = entity.location !== null ? ` (${entity.location})` : '';

        return module.exports.getEmbed({
            color: Constants.COLOR_DEFAULT,
            thumbnail: DeviceImages.url(entity.image),
            title: `${entity.name}${grid}`,
            footer: { text: entity.server },
            timestamp: true,
            fields: [
                { name: 'ID', value: `\`${entityId}\``, inline: true },
                { name: Client.client.intlGet(guildId, 'message'), value: `\`${entity.message}\``, inline: true }]
        });

    },

    getEventEmbed: function (guildId, serverId, text, image, color = Constants.COLOR_DEFAULT) {
        const instance = Client.client.getInstance(guildId);
        const server = instance.serverList[serverId];
        return module.exports.getEmbed({
            color: color,
            thumbnail: `attachment://${image}`,
            title: text,
            footer: { text: server.title, iconURL: server.img },
            timestamp: true
        });
    },

    getActionInfoEmbed: function (color, str, footer = null, ephemeral = true) {
        return {
            embeds: [module.exports.getEmbed({
                color: color === 0 ? Constants.COLOR_DEFAULT : Constants.COLOR_INACTIVE,
                description: `\`\`\`diff\n${(color === 0) ? '+' : '-'} ${str}\n\`\`\``,
                footer: footer !== null ? { text: footer } : null
            })],
            ephemeral: ephemeral
        };
    },

    getServerChangedStateEmbed: function (guildId, serverId, state) {
        const instance = Client.client.getInstance(guildId);
        const server = instance.serverList[serverId];
        return module.exports.getEmbed({
            color: state ? Constants.COLOR_INACTIVE : Constants.COLOR_ACTIVE,
            title: state ?
                Client.client.intlGet(guildId, 'serverJustOffline') :
                Client.client.intlGet(guildId, 'serverJustOnline'),
            thumbnail: server.img,
            timestamp: true,
            footer: { text: server.title }
        });
    },

    getServerWipeDetectedEmbed: function (guildId, serverId) {
        const instance = Client.client.getInstance(guildId);
        const server = instance.serverList[serverId];
        return module.exports.getEmbed({
            color: Constants.COLOR_DEFAULT,
            title: Client.client.intlGet(guildId, 'wipeDetected'),
            image: `attachment://${guildId}_map_full.jpg`,
            timestamp: true,
            footer: { text: server.title }
        });
    },

    getServerConnectionInvalidEmbed: function (guildId, serverId) {
        const instance = Client.client.getInstance(guildId);
        const server = instance.serverList[serverId];
        return module.exports.getEmbed({
            color: Constants.COLOR_INACTIVE,
            title: Client.client.intlGet(guildId, 'serverInvalid'),
            thumbnail: server.img,
            timestamp: true,
            footer: { text: server.title }
        });
    },

    getActivityNotificationEmbed: function (guildId, serverId, color, text, steamId, png, title = null) {
        const instance = Client.client.getInstance(guildId);
        const footerTitle = title !== null ? title : instance.serverList[serverId].title;
        return module.exports.getEmbed({
            color: color,
            timestamp: true,
            footer: { text: footerTitle },
            author: {
                name: text,
                iconURL: (png !== null) ? png : Constants.DEFAULT_SERVER_IMG,
                url: `${Constants.STEAM_PROFILES_URL}${steamId}`
            }
        });
    },

    /*
        The death notification of the account history ("You were killed by ...") as a direct message. It carries what
        the notification holds, the server the death happened on goes into the footer.
    */
    getDeathDirectMessageEmbed: function (guildId, death) {
        const options = {
            color: Constants.COLOR_INACTIVE,
            timestamp: true,
            author: {
                name: `${death.text !== null ? death.text : Client.client.intlGet(guildId, 'deathCap')}`,
                iconURL: Constants.DEFAULT_SERVER_IMG,
            },
        };

        if (death.serverName) options.footer = { text: `${death.serverName}` };
        if (death.playerId) options.author.url = `${Constants.STEAM_PROFILES_URL}${death.playerId}`;

        return module.exports.getEmbed(options);
    },

    getBattlemetricsServerOverviewEmbed: function (context) {
        const guildId = context.guildId;
        const instance = Client.client.getInstance(guildId);
        const server = instance.serverList[context.serverId] || null;
        const bmId = (server && server.battlemetricsId !== null && server.battlemetricsId !== undefined) ?
            server.battlemetricsId : null;
        const bmInstance = (bmId !== null) ? Client.client.battlemetricsInstances[bmId] : null;
        const intl = (key, variables) => Client.client.intlGet(guildId, key, variables);
        const bm = (bmInstance && bmInstance.lastUpdateSuccessful) ? bmInstance : null;

        const title = (bm && bm.server_name) ? bm.server_name : (server ? server.title : intl('unknown'));
        const fields = [];

        if (!bm) {
            fields.push({
                name: intl('battlemetricsId'),
                value: `\`${bmId !== null ? bmId : intl('unavailable')}\``,
                inline: true
            });
            fields.push({ name: intl('serverStatus'), value: intl('unavailable'), inline: true });
        }
        else {
            const online = bm.server_status === true;
            fields.push({ name: intl('name'), value: `\`${bm.server_name || title}\``, inline: false });
            fields.push({
                name: intl('players'),
                value: `\`${bm.server_players ?? '-'}/${bm.server_maxPlayers ?? '-'}\``,
                inline: true
            });
            fields.push({
                name: intl('serverStatus'),
                value: (online ? Constants.ONLINE_EMOJI : Constants.OFFLINE_EMOJI) +
                    ` ${intl(online ? 'online' : 'offline')}`,
                inline: true
            });
            fields.push({
                name: intl('queue'),
                value: `\`${bm.server_rust_queued_players ?? 0}\``,
                inline: true
            });
            fields.push({ name: intl('map'), value: `\`${bm.server_map ?? '-'}\``, inline: true });
            fields.push({ name: intl('mapSize'), value: `\`${bm.server_rust_world_size ?? '-'}\``, inline: true });
            fields.push({ name: intl('mapSeed'), value: `\`${bm.server_rust_world_seed ?? '-'}\``, inline: true });

            const wipe = bm.server_rust_last_wipe ? Date.parse(bm.server_rust_last_wipe) : NaN;
            const wipeValue = Number.isFinite(wipe) ? `<t:${Math.floor(wipe / 1000)}:f> (<t:${Math.floor(wipe / 1000)}:R>)` :
                '-';
            fields.push({ name: intl('wipe'), value: wipeValue, inline: false });

            const address = BattlemetricsServer.getConnectAddress(bm);
            const connect = (server && server.connect) ? server.connect :
                (address !== null ? `connect ${address}` : null);
            if (connect !== null) {
                fields.push({ name: intl('connect'), value: `\`${connect}\``, inline: false });
            }
        }

        const options = {
            title: intl('serverInfo'),
            color: Constants.COLOR_DEFAULT,
            thumbnail: DeviceImages.resource('server_info_logo.png'),
            footer: { text: title },
            fields: fields,
            timestamp: true
        };

        const description = (bm && bm.server_rust_description) ?
            module.exports.shortenServerDescription(bm.server_rust_description) : '';
        if (description !== '') options.description = description;

        return module.exports.getEmbed(options);
    },

    getBattlemetricsTeamEmbed: function (context) {
        const guildId = context.guildId;
        const instance = Client.client.getInstance(guildId);
        const server = instance.serverList[context.serverId] || null;
        const bmId = (server && server.battlemetricsId !== null && server.battlemetricsId !== undefined) ?
            server.battlemetricsId : null;
        const bmInstance = (bmId !== null) ? Client.client.battlemetricsInstances[bmId] : null;
        const intl = (key, variables) => Client.client.intlGet(guildId, key, variables);
        const members = ManualTeam.getMembers(server);
        const footerTitle = (bmInstance && bmInstance.server_name) ? bmInstance.server_name :
            (server ? server.title : intl('unknown'));

        const fields = [];
        let hasNameMatched = false;
        if (members.length === 0) {
            fields.push({ name: intl('teamMember'), value: intl('manualTeamEmpty'), inline: false });
        }
        else {
            let nameLines = '', statusLines = '', playtimeLines = '';
            let nameChars = 0, statusChars = 0, playtimeChars = 0;
            let totalCharacters = intl('teamMemberInfo').length + footerTitle.length;
            const flush = () => {
                fields.push({ name: fields.length === 0 ? intl('teamMember') : '\u200B',
                    value: nameLines !== '' ? nameLines : intl('empty'), inline: true });
                fields.push({ name: fields.length === 1 ? intl('status') : '\u200B',
                    value: statusLines !== '' ? statusLines : intl('empty'), inline: true });
                fields.push({ name: fields.length === 2 ? intl('timePlayed') : '\u200B',
                    value: playtimeLines !== '' ? playtimeLines : intl('empty'), inline: true });
                nameLines = ''; statusLines = ''; playtimeLines = '';
                nameChars = 0; statusChars = 0; playtimeChars = 0;
            };

            for (const member of members) {
                const resolved = ManualTeam.resolveMember(bmInstance, member);
                const displayNameRaw = (resolved && resolved.name) ? resolved.name : member.name;
                const nameMatchSuffix = (resolved && resolved.player) ?
                    module.exports.battlemetricsNameMatchSuffix(resolved.player) : '';
                if (nameMatchSuffix !== '') hasNameMatched = true;
                const nameMaxLength = Constants.EMBED_FIELD_MAX_WIDTH_LENGTH_3;
                const displayName = displayNameRaw.length <= nameMaxLength ? displayNameRaw :
                    displayNameRaw.substring(0, nameMaxLength - 2) + '..';
                let nameLine = `\u200E${displayName}${nameMatchSuffix}\u200E`;
                if (resolved && resolved.playerId !== null) {
                    nameLine = `\u200E[${displayName}${nameMatchSuffix}](${Constants.BATTLEMETRICS_PROFILE_URL}${resolved.playerId})\u200E`;
                }
                nameLine += '\n';

                let statusLine = `${Constants.NOT_FOUND_EMOJI}\n`;
                let playtimeStr = '-';
                if (resolved && resolved.found && bmInstance) {
                    const isOnline = resolved.player.status === true;
                    const time = isOnline ? bmInstance.getOnlineTime(resolved.playerId) :
                        bmInstance.getOfflineTime(resolved.playerId);
                    statusLine = `${isOnline ? Constants.ONLINE_EMOJI : Constants.OFFLINE_EMOJI}` +
                        `${time !== null ? ` [${time[1]}]` : ''}\n`;

                    let playtime = bmInstance.getCachedRustTimePlayed(resolved.playerId);
                    if (typeof playtime !== 'number') playtime = bmInstance.getCachedTimePlayed(resolved.playerId);
                    if (typeof playtime === 'number') playtimeStr = Timer.secondsToCompactHours(playtime);
                }
                const playtimeLine = `${playtimeStr}\n`;

                const needed = nameLine.length + statusLine.length + playtimeLine.length;
                if (totalCharacters + needed >= Constants.EMBED_MAX_TOTAL_CHARACTERS) break;

                if ((nameChars + nameLine.length) > Constants.EMBED_MAX_FIELD_VALUE_CHARACTERS ||
                    (statusChars + statusLine.length) > Constants.EMBED_MAX_FIELD_VALUE_CHARACTERS ||
                    (playtimeChars + playtimeLine.length) > Constants.EMBED_MAX_FIELD_VALUE_CHARACTERS ||
                    (fields.length + 3) > Constants.EMBED_MAX_FIELDS) {
                    flush();
                }

                nameLines += nameLine;
                statusLines += statusLine;
                playtimeLines += playtimeLine;
                nameChars += nameLine.length;
                statusChars += statusLine.length;
                playtimeChars += playtimeLine.length;
                totalCharacters += needed;
            }

            if (nameLines !== '' || statusLines !== '' || playtimeLines !== '') flush();
        }

        const teamOptions = {
            title: intl('teamMemberInfo'),
            color: Constants.COLOR_DEFAULT,
            thumbnail: DeviceImages.resource('team_info_logo.png'),
            footer: { text: footerTitle },
            fields: fields,
            timestamp: true
        };
        if (hasNameMatched) teamOptions.description = intl('battlemetricsNameMatchedLegend');

        return module.exports.getEmbed(teamOptions);
    },

    getUpdateServerInformationEmbed: function (rustplus) {
        if (RustPlusMode.isDisabled() || !rustplus.time || !rustplus.info) {
            return module.exports.getBattlemetricsServerOverviewEmbed(rustplus);
        }

        const guildId = rustplus.guildId;
        const instance = Client.client.getInstance(guildId);

        const time = rustplus.getCommandTime(true);
        const timeLeftTitle = Client.client.intlGet(rustplus.guildId, 'timeTill', {
            event: rustplus.time.isDay() ? Constants.NIGHT_EMOJI : Constants.DAY_EMOJI
        });
        const playersFieldName = Client.client.intlGet(guildId, 'players');
        const timeFieldName = Client.client.intlGet(guildId, 'time');
        const wipeFieldName = Client.client.intlGet(guildId, 'wipe');
        const mapSizeFieldName = Client.client.intlGet(guildId, 'mapSize');
        const mapSeedFieldName = Client.client.intlGet(guildId, 'mapSeed');
        const mapFieldName = Client.client.intlGet(guildId, 'map');
        const nameFieldName = Client.client.intlGet(guildId, 'name');

        const embed = module.exports.getEmbed({
            title: Client.client.intlGet(guildId, 'serverInfo'),
            color: Constants.COLOR_DEFAULT,
            thumbnail: DeviceImages.resource('server_info_logo.png'),
            footer: { text: instance.serverList[rustplus.serverId].title },
            fields: [
                { name: nameFieldName, value: `\`${instance.serverList[rustplus.serverId].title}\``, inline: false },
                { name: playersFieldName, value: `\`${rustplus.getCommandPop(true)}\``, inline: true },
                { name: timeFieldName, value: `\`${time[0]}\``, inline: true },
                { name: wipeFieldName, value: `\`${rustplus.getCommandWipe(true)}\``, inline: true },
                {
                    name: Client.client.intlGet(guildId, 'forcedWipe'),
                    /* Time left as text in inline code like the other fields; a <t:..:R> timestamp does not
                     * render inside inline code. The message is updated regularly, so the value stays current. */
                    value: `\`${Timer.secondsToFullScale(
                        Math.max(0, (ForcedWipe.next().getTime() - Date.now()) / 1000), 's')}\``,
                    inline: true
                }],
            timestamp: true
        });

        if (time[1] !== null) {
            embed.addFields(
                { name: timeLeftTitle, value: `\`${time[1]}\``, inline: true },
                { name: '\u200B', value: '\u200B', inline: true },
                { name: '\u200B', value: '\u200B', inline: true });
        }
        else {
            embed.addFields({ name: '\u200B', value: '\u200B', inline: false });
        }

        embed.addFields(
            { name: mapSizeFieldName, value: `\`${rustplus.info.mapSize}\``, inline: true },
            { name: mapSeedFieldName, value: `\`${rustplus.info.seed}\``, inline: true },
            { name: mapFieldName, value: `\`${rustplus.info.map}\``, inline: true });

        const connect = instance.serverList[rustplus.serverId].connect;

        embed.addFields({
            name: Client.client.intlGet(guildId, 'connect'),
            value: `\`${(connect === null || connect === undefined) ?
                Client.client.intlGet(guildId, 'unavailable') : connect}\``,
            inline: false
        });

        return embed;
    },

    getUpdateEventInformationEmbed: function (rustplus) {
        const guildId = rustplus.guildId;
        const instance = Client.client.getInstance(guildId);

        const cargoshipFieldName = Client.client.intlGet(guildId, 'cargoship');
        const patrolHelicopterFieldName = Client.client.intlGet(guildId, 'patrolHelicopter');
        const smallOilRigFieldName = Client.client.intlGet(guildId, 'smallOilRig');
        const largeOilRigFieldName = Client.client.intlGet(guildId, 'largeOilRig');
        const chinook47FieldName = Client.client.intlGet(guildId, 'chinook47');
        const travelingVendorFieldName = Client.client.intlGet(guildId, 'travelingVendor');
        const deepSeaFieldName = Client.client.intlGet(guildId, 'deepSea');

        const cargoShipMessage = rustplus.getCommandCargo(true);
        const patrolHelicopterMessage = rustplus.getCommandHeli(true);
        const smallOilMessage = rustplus.getCommandSmall(true);
        const largeOilMessage = rustplus.getCommandLarge(true);
        const ch47Message = rustplus.getCommandChinook(true);
        const travelingVendorMessage = rustplus.getCommandTravelingVendor(true);
        const deepSeaMessage = rustplus.getCommandDeepSea(true);

        return module.exports.getEmbed({
            title: Client.client.intlGet(guildId, 'eventInfo'),
            color: Constants.COLOR_DEFAULT,
            thumbnail: DeviceImages.resource('event_info_logo.png'),
            description: Client.client.intlGet(guildId, 'inGameEventInfo'),
            footer: { text: instance.serverList[rustplus.serverId].title },
            fields: [
                { name: cargoshipFieldName, value: `\`${cargoShipMessage}\``, inline: true },
                { name: patrolHelicopterFieldName, value: `\`${patrolHelicopterMessage}\``, inline: true },
                { name: smallOilRigFieldName, value: `\`${smallOilMessage}\``, inline: true },
                { name: largeOilRigFieldName, value: `\`${largeOilMessage}\``, inline: true },
                { name: chinook47FieldName, value: `\`${ch47Message}\``, inline: true },
                { name: travelingVendorFieldName, value: `\`${travelingVendorMessage}\``, inline: true },
                { name: deepSeaFieldName, value: `\`${deepSeaMessage}\``, inline: true }
            ],
            timestamp: true
        });
    },

    getUpdateMonumentInformationEmbed: function (rustplus) {
        const guildId = rustplus.guildId;
        const instance = Client.client.getInstance(guildId);

        const monuments = rustplus.getMonumentInformation();
        const nameMaxLength = 21;
        const maxLineLength = 40;
        const codeBlock = '```';

        let table = '';
        for (const monument of monuments) {
            const count = `${monument.count}x`;
            const name = monument.name.length <= nameMaxLength ? monument.name :
                monument.name.substring(0, nameMaxLength - 2).trimEnd() + '..';
            const prefix = `${name.padEnd(nameMaxLength)} ${count.padEnd(3)} `;
            const grids = monument.grids.length !== 0 ? monument.grids : ['-'];

            let line = prefix;
            for (const grid of grids) {
                if (line !== prefix && (line.length + 1 + grid.length) > maxLineLength) {
                    table += `${line}\n`;
                    line = `${' '.repeat(prefix.length)}${grid}`;
                }
                else {
                    line += `${line === prefix ? '' : ' '}${grid}`;
                }
            }

            const row = `${line}\n`;

            if (table.length + row.length >= (Constants.EMBED_MAX_DESCRIPTION_CHARACTERS -
                codeBlock.length * 2 - 2)) {
                break;
            }

            table += row;
        }

        return module.exports.getEmbed({
            title: Client.client.intlGet(guildId, 'monumentInformation'),
            color: Constants.COLOR_DEFAULT,
            thumbnail: DeviceImages.resource('monument_info_logo.png'),
            description: `${codeBlock}\n${table !== '' ? table.trimEnd() :
                Client.client.intlGet(guildId, 'empty')}\n${codeBlock}`,
            footer: { text: instance.serverList[rustplus.serverId].title }
        });
    },

    getUpdateTeamInformationEmbed: function (rustplus) {
        if (RustPlusMode.isDisabled() || !rustplus.team) {
            return module.exports.getBattlemetricsTeamEmbed(rustplus);
        }

        const guildId = rustplus.guildId;
        const instance = Client.client.getInstance(guildId);

        const title = Client.client.intlGet(guildId, 'teamMemberInfo');
        const teamMemberFieldName = Client.client.intlGet(guildId, 'teamMember');
        const statusFieldName = Client.client.intlGet(guildId, 'status');
        const locationFieldName = Client.client.intlGet(guildId, 'location');
        const footer = instance.serverList[rustplus.serverId].title;

        let totalCharacters = title.length + teamMemberFieldName.length + statusFieldName.length + locationFieldName.length + footer.length;
        let fieldIndex = 0;
        let teammateName = [''], teammateStatus = [''], teammateLocation = [''];
        let teammateNameCharacters = 0, teammateStatusCharacters = 0, teammateLocationCharacters = 0;
        const teamBmId = instance.serverList[rustplus.serverId].battlemetricsId;
        const teamBmInstance = (teamBmId !== null && teamBmId !== undefined) ?
            Client.client.battlemetricsInstances[teamBmId] : null;

        /* Empty when the server has no lite mirror yet, Object.keys() is used on it below. */
        const serverListLite = RustPlusSync.getServerListLiteEntry(instance, rustplus.serverId);

        for (const player of rustplus.team.players) {
            let playtimeStr = '';
            if (teamBmInstance) {
                const playerId = teamBmInstance.getPlayerIdByName(player.name);
                const playtime = (playerId !== null) ? teamBmInstance.getCachedTimePlayed(playerId) : null;
                if (typeof (playtime) === 'number') playtimeStr = ` ${Timer.secondsToCompactHours(playtime)}`;
            }

            const nameMaxLength = Math.max(4, Constants.EMBED_FIELD_MAX_WIDTH_LENGTH_3 - playtimeStr.length - 3);
            const displayName = player.name.length <= nameMaxLength ? player.name :
                player.name.substring(0, nameMaxLength - 2) + '..';

            let name = displayName === '' ? '-' : `\u200E[${displayName}](${Constants.STEAM_PROFILES_URL}${player.steamId})\u200E`;
            name += (player.teamLeader) ? `${Constants.LEADER_EMOJI}` : '';
            name += playtimeStr;
            name += '\n';
            let status = '';
            let location = (player.isOnline || player.isAlive) ? `${player.pos.string}\n` : '-\n';

            if (player.isOnline) {
                const isAfk = player.getAfkSeconds() >= Constants.AFK_TIME_SECONDS;
                const afkTime = player.getAfkTime('dhs');

                status += (isAfk) ? Constants.AFK_EMOJI : Constants.ONLINE_EMOJI;
                status += (player.isAlive) ? ((isAfk) ? Constants.SLEEPING_EMOJI : Constants.ALIVE_EMOJI) :
                    Constants.DEAD_EMOJI;
                status += (Object.keys(serverListLite).includes(player.steamId)) ?
                    Constants.PAIRED_EMOJI : '';
                status += (isAfk) ? ` ${afkTime}\n` : '\n';
            }
            else {
                const offlineTime = player.getOfflineTime('s');
                status += Constants.OFFLINE_EMOJI;
                status += (player.isAlive) ? Constants.SLEEPING_EMOJI : Constants.DEAD_EMOJI;
                status += (Object.keys(serverListLite).includes(player.steamId)) ?
                    Constants.PAIRED_EMOJI : '';
                status += (offlineTime !== null) ? offlineTime : '';
                status += '\n';
            }

            if (totalCharacters + (name.length + status.length + location.length) >=
                Constants.EMBED_MAX_TOTAL_CHARACTERS) {
                break;
            }

            if ((teammateNameCharacters + name.length) > Constants.EMBED_MAX_FIELD_VALUE_CHARACTERS ||
                (teammateStatusCharacters + status.length) > Constants.EMBED_MAX_FIELD_VALUE_CHARACTERS ||
                (teammateLocationCharacters + location.length) > Constants.EMBED_MAX_FIELD_VALUE_CHARACTERS) {
                fieldIndex += 1;

                teammateName.push('');
                teammateStatus.push('');
                teammateLocation.push('');

                teammateNameCharacters = 0;
                teammateStatusCharacters = 0;
                teammateLocationCharacters = 0;
            }

            teammateNameCharacters += name.length;
            teammateStatusCharacters += status.length;
            teammateLocationCharacters += location.length;

            totalCharacters += name.length + status.length + location.length;

            teammateName[fieldIndex] += name;
            teammateStatus[fieldIndex] += status;
            teammateLocation[fieldIndex] += location;
        }

        const fields = [];
        for (let i = 0; i < (fieldIndex + 1); i++) {
            fields.push({
                name: i === 0 ? teamMemberFieldName : '\u200B',
                value: teammateName[i] !== '' ? teammateName[i] : Client.client.intlGet(guildId, 'empty'),
                inline: true
            });
            fields.push({
                name: i === 0 ? statusFieldName : '\u200B',
                value: teammateStatus[i] !== '' ? teammateStatus[i] : Client.client.intlGet(guildId, 'empty'),
                inline: true
            });
            fields.push({
                name: i === 0 ? locationFieldName : '\u200B',
                value: teammateLocation[i] !== '' ? teammateLocation[i] : Client.client.intlGet(guildId, 'empty'),
                inline: true
            });
        }

        return module.exports.getEmbed({
            title: title,
            color: Constants.COLOR_DEFAULT,
            thumbnail: DeviceImages.resource('team_info_logo.png'),
            footer: { text: footer },
            fields: fields,
            timestamp: true
        });
    },

    /**
     *  Title of the Battlemetrics online players information message. When the list holds a player Battlemetrics
     *  only matched by name, it shows that player's hours on this server, so the title says so.
     *  @param {string} guildId The guild id.
     *  @param {boolean} hasNameMatches True when a listed player shows the hours on this server.
     *  @return {string} The title.
     */
    getBattlemetricsOnlinePlayersTitle: function (guildId, hasNameMatches) {
        const title = Client.client.intlGet(guildId, 'battlemetricsOnlinePlayers');
        if (!hasNameMatches) return title;
        return `${title} (${Client.client.intlGet(guildId, 'battlemetricsHoursOnThisServer')})`;
    },

    getUpdateBattlemetricsOnlinePlayersInformationEmbed: function (rustplus, battlemetricsId) {
        const bmInstance = Client.client.battlemetricsInstances[battlemetricsId];
        const guildId = rustplus.guildId;
        if (!bmInstance) {
            return module.exports.getEmbed({
                title: Client.client.intlGet(guildId, 'battlemetricsOnlinePlayers'),
                color: Constants.COLOR_DEFAULT,
                description: Client.client.intlGet(guildId, 'battlemetricsInstanceCouldNotBeFound', {
                    id: battlemetricsId
                })
            });
        }

        const playerIds = bmInstance.getOnlinePlayerIdsOrderedByTime();

        let totalCharacters = 0;

        /* Players without positiveMatch show the hours on this server (see Battlemetrics.fetchTimesPlayed). */
        const hasNameMatchedPlayers = playerIds.some(playerId =>
            bmInstance.players[playerId] && bmInstance.players[playerId]['positiveMatch'] !== true);
        const hasNameMatches = playerIds.some(playerId =>
            bmInstance.players[playerId]['positiveMatch'] !== true &&
            typeof (bmInstance.getCachedRustTimePlayed(playerId)) === 'number');
        const title = module.exports.getBattlemetricsOnlinePlayersTitle(guildId, hasNameMatches);
        const footerText = hasNameMatchedPlayers ?
            `${bmInstance.server_name} · ${module.exports.battlemetricsMatchLegend(guildId)}` :
            bmInstance.server_name;
        const footer = { text: footerText };

        totalCharacters += title.length;
        totalCharacters += bmInstance.server_name.length;
        totalCharacters += Client.client.intlGet(guildId, 'andMorePlayers', { number: 100 }).length;
        totalCharacters += `${Client.client.intlGet(guildId, 'players')}`.length;

        /* Time and playtime go in inline code (monospace) so the numbers line up. */
        let playtimeWidth = 2;
        for (const playerId of playerIds) {
            const playtimeValue = bmInstance.getCachedRustTimePlayed(playerId);
            if (typeof (playtimeValue) === 'number') {
                playtimeWidth = Math.max(playtimeWidth, Timer.secondsToCompactHours(playtimeValue).length);
            }
        }

        const playerStrs = [];
        let isEmbedFull = false;
        let playerCounter = 0;
        for (const playerId of playerIds) {
            playerCounter += 1;

            const status = bmInstance.players[playerId]['status'];
            const timeValue = status ? bmInstance.getOnlineTime(playerId) : bmInstance.getOfflineTime(playerId);
            /* A placeholder keeps the column width when no session or logout is reported yet. */
            const time = timeValue !== null ? timeValue[1] : '--:--';

            const playtime = bmInstance.getCachedRustTimePlayed(playerId);
            const playtimeStr = (typeof (playtime) === 'number') ?
                Timer.secondsToCompactHours(playtime) : '-';
            const playtimePadded = playtimeStr.padStart(playtimeWidth);

            /* Reserve room for the numbers so every name truncates the same way. */
            const nameMatchSuffix = module.exports.battlemetricsNameMatchSuffix(bmInstance.players[playerId]);
            const nameMaxLength = Math.max(4, Constants.EMBED_FIELD_MAX_WIDTH_LENGTH_2 -
                (time.length + playtimeWidth + Constants.BATTLEMETRICS_PLAYTIME_RESERVED_LENGTH + nameMatchSuffix.length));

            let name = bmInstance.players[playerId]['name'].replace('[', '(').replace(']', ')');
            name = name.length <= nameMaxLength ? name : name.substring(0, nameMaxLength - 2) + '..';

            /* Numbers in inline code (monospace) so they line up; LRM keeps the line LTR. */
            let playerStr = '\u200E`[' + time + '] ' + playtimePadded + '` ';
            playerStr += `[${name}${nameMatchSuffix}](${Constants.BATTLEMETRICS_PROFILE_URL + `${playerId}`})\n`;

            if (totalCharacters + playerStr.length >= Constants.EMBED_MAX_TOTAL_CHARACTERS) {
                isEmbedFull = true;
                break;
            }

            totalCharacters += playerStr.length;
            playerStrs.push(playerStr);
        }

        /* Spread the players evenly over an even number of columns so the grid stays 2 wide. */
        let consumedCharacters = 0;
        for (const playerStr of playerStrs) consumedCharacters += playerStr.length;

        let columnCount = Math.max(2, Math.ceil(consumedCharacters / Constants.EMBED_MAX_FIELD_VALUE_CHARACTERS));
        if ((columnCount % 2) === 1) columnCount += 1;

        const playersPerColumn = Math.ceil(playerStrs.length / columnCount);
        const fields = [];
        for (let i = 0; i < playerStrs.length; i += playersPerColumn) {
            fields.push(playerStrs.slice(i, i + playersPerColumn).join(''));
        }

        if (fields.length === 0) fields.push('');

        const embed = module.exports.getEmbed({
            title: title,
            color: Constants.COLOR_DEFAULT,
            footer: footer,
            timestamp: true
        });

        if (isEmbedFull) {
            embed.setDescription(Client.client.intlGet(guildId, 'andMorePlayers', {
                number: playerIds.length - playerCounter
            }));
        }

        for (let i = 0; i < fields.length; i++) {
            embed.addFields({
                name: i === 0 ? Client.client.intlGet(guildId, 'players') : '\u200B',
                value: fields[i] === '' ? '\u200B' : fields[i],
                inline: true
            });

            if ((i % 2) === 1 && (i + 1) < fields.length) {
                embed.addFields({ name: '\u200B', value: '\u200B', inline: false });
            }
        }

        /* Pad the last row so both columns stay narrow. */
        if ((fields.length % 2) === 1) {
            embed.addFields({ name: '\u200B', value: '\u200B', inline: true });
        }

        return embed;
    },

    getDiscordCommandResponseEmbed: function (rustplus, response) {
        const instance = Client.client.getInstance(rustplus.guildId);

        let string = '';
        if (Array.isArray(response)) {
            for (const str of response) {
                string += `${str}\n`;
            }
        }
        else {
            string = response;
        }

        return module.exports.getEmbed({
            color: Constants.COLOR_DEFAULT,
            description: `**${string}**`,
            footer: { text: `${instance.serverList[rustplus.serverId].title}` }
        });
    },

    getCredentialsShowEmbed: async function (guildId) {
        const credentials = InstanceUtils.readCredentialsFile(guildId);
        const now = Math.floor(Date.now() / 1000);
        const entries = Object.keys(credentials).filter((key) => key !== 'hoster');
        let names = '';
        let steamIds = '';
        let hoster = '';
        let expires = '';

        for (const steamId of entries) {
            const content = credentials[steamId];
            const user = await DiscordTools.getUserById(guildId, content.discord_user_id);

            names += `${user && user.user ? user.user.username : Client.client.intlGet(guildId, 'unknown')}\n`;
            steamIds += `${steamId}\n`;
            hoster += `${steamId === credentials.hoster ? `${Constants.LEADER_EMOJI}\n` : '\u200B\n'}`;

            /* The account token of the login lives ~14 days, it is renewed with the stored Steam refresh token. */
            const expiresAt = RustPlusAuth.getTokenExpiry(RustPlusAuth.readAuth(steamId));
            if (expiresAt !== null) {
                const relativeDate = DiscordTools.getDiscordFormattedDate(expiresAt, 'R');
                expires += `${expiresAt <= now ? `${Constants.NOT_FOUND_EMOJI} ` : ''}${relativeDate}\n`;
            }
            else {
                expires += `${Client.client.intlGet(guildId, 'credentialsNoLogin')}\n`;
            }
        }

        if (names === '') names = Client.client.intlGet(guildId, 'empty');
        if (steamIds === '') steamIds = Client.client.intlGet(guildId, 'empty');
        if (hoster === '') hoster = Client.client.intlGet(guildId, 'empty');
        if (expires === '') expires = Client.client.intlGet(guildId, 'empty');

        const options = {
            color: Constants.COLOR_DEFAULT,
            title: Client.client.intlGet(guildId, 'rustplusCredentials'),
            fields: [
                { name: Client.client.intlGet(guildId, 'name'), value: names, inline: true },
                { name: 'SteamID', value: steamIds, inline: true },
                { name: Client.client.intlGet(guildId, 'hoster'), value: hoster, inline: true },
                { name: Client.client.intlGet(guildId, 'credentialsExpires'), value: expires, inline: true }]
        };

        /* Without credentials the fields only say "empty", explain what is missing and what is still needed. */
        if (entries.length === 0) {
            options.description = Client.client.intlGet(guildId, 'credentialsShowEmptyHint');
        }

        return module.exports.getEmbed(options);
    },

    getCredentialsLoginChoiceEmbed: function (guildId) {
        return module.exports.getEmbed({
            color: Constants.COLOR_DEFAULT,
            title: Client.client.intlGet(guildId, 'credentialsLoginChoiceTitle'),
            description: Client.client.intlGet(guildId, 'credentialsLoginChoice'),
            timestamp: true
        });
    },

    getCredentialsExpiryEmbed: function (guildId, steamId, expireDate, expired) {
        const date = DiscordTools.getDiscordFormattedDate(expireDate);
        return module.exports.getEmbed({
            color: expired ? Constants.COLOR_INACTIVE : Constants.COLOR_DEFAULT,
            title: Client.client.intlGet(guildId,
                expired ? 'credentialsExpiredTitle' : 'credentialsExpiringSoonTitle'),
            description: Client.client.intlGet(guildId,
                expired ? 'credentialsExpired' : 'credentialsExpiringSoon', {
                    steamId: steamId,
                    date: date
                }),
            timestamp: true
        });
    },

    getItemAvailableVendingMachineEmbed: function (guildId, serverId, str) {
        const instance = Client.client.getInstance(guildId);
        const server = instance.serverList[serverId];
        return module.exports.getEmbed({
            color: Constants.COLOR_DEFAULT,
            timestamp: true,
            footer: { text: server.title },
            author: {
                name: str
            }
        });
    },

    getUserSendEmbed: function (guildId, serverId, sender, str) {
        const instance = Client.client.getInstance(guildId);
        const server = instance.serverList[serverId];
        return module.exports.getEmbed({
            color: Constants.COLOR_DEFAULT,
            timestamp: true,
            footer: { text: server.title },
            description: `**${sender}**: ${str}`
        });
    },

    getHelpEmbed: function (guildId) {
        const repository = 'https://github.com/HaxXorHardy/rustplusplus';
        const credentials = `${repository}/blob/master/docs/credentials.md`;
        const pairServer = `${repository}/blob/master/docs/pair_and_connect_to_server.md`;
        const commands = `${repository}/blob/master/docs/commands.md`;

        const description =
            `→ [${Client.client.intlGet(guildId, 'commandsHelpHowToCredentials')}](${credentials})\n` +
            `→ [${Client.client.intlGet(guildId, 'commandsHelpHowToPairServer')}](${pairServer})\n` +
            `→ [${Client.client.intlGet(guildId, 'commandsHelpCommandList')}](${commands})`;

        return module.exports.getEmbed({
            color: Constants.COLOR_DEFAULT,
            timestamp: true,
            title: `rustplusplus Help`,
            description: description
        });
    },

    getCctvEmbed: function (guildId, monument, cctvCodes, dynamic) {
        let code = '';
        for (const cctvCode of cctvCodes) {
            code += `${cctvCode} \n`;
        }
        if (dynamic) {
            code += Client.client.intlGet(guildId, 'asteriskCctvDesc');
        }
        return module.exports.getEmbed({
            color: Constants.COLOR_DEFAULT,
            timestamp: true,
            title: `${monument} CCTV ${Client.client.intlGet(guildId, 'codes')}`,
            description: code
        });
    },

    getCameraAlertEmbed: function (guildId, cameraCode, cameraName, strangers, imageName) {
        const lines = strangers.map((stranger) => {
            const name = stranger.name === null ? `\`#${stranger.entityId}\`` : `**${stranger.name}**`;

            return (stranger.distance === null) ? `- ${name}` : `- ${name} (${stranger.distance} m)`;
        });

        /* An embed description holds 4096 characters: a crowd in front of the camera must not make the alert fail. */
        const DESCRIPTION_LIMIT = 4000;
        const shown = [];
        let length = 0;
        for (let i = 0; i < lines.length; i++) {
            const rest = lines.length - i - 1;
            const more = rest > 0 ? `\n${Client.client.intlGet(guildId, 'andMorePlayers', { number: rest })}` : '';
            const added = (shown.length === 0 ? 0 : 1) + lines[i].length;
            if (length + added + more.length > DESCRIPTION_LIMIT) {
                shown.push(Client.client.intlGet(guildId, 'andMorePlayers', { number: lines.length - i }));
                break;
            }
            shown.push(lines[i]);
            length += added;
        }

        const options = {
            color: Constants.COLOR_DEFAULT,
            timestamp: true,
            title: Client.client.intlGet(guildId, 'cameraAlertTitle', {
                camera: cameraName === null ? cameraCode : `${cameraName} (${cameraCode})`
            }),
            description: shown.length === 0 ? Client.client.intlGet(guildId, 'cameraAlertNoPlayers') : shown.join('\n')
        };

        if (imageName) options.image = `attachment://${imageName}`;

        return module.exports.getEmbed(options);
    },

    getCameraListEmbed: function (guildId, cameras, enabled) {
        const lines = cameras.map((camera) => {
            const state = camera.enabled === false ?
                Client.client.intlGet(guildId, 'cameraDisabled') : Client.client.intlGet(guildId, 'cameraEnabled');

            return `- \`${camera.code}\`${camera.name ? ` **${camera.name}**` : ''} (${state})`;
        });

        return module.exports.getEmbed({
            color: Constants.COLOR_DEFAULT,
            timestamp: true,
            title: Client.client.intlGet(guildId, 'cameraListTitle'),
            description: (lines.length === 0 ? Client.client.intlGet(guildId, 'cameraListEmpty') :
                (enabled ? lines : [`${Client.client.intlGet(guildId, 'cameraWatchDisabled')}`, ...lines]).join('\n'))
        });
    },

    getUptimeEmbed: function (guildId, uptime) {
        return module.exports.getEmbed({
            color: Constants.COLOR_DEFAULT,
            timestamp: true,
            title: uptime
        });
    },

    getVoiceEmbed: function (guildId, state) {
        return module.exports.getEmbed({
            color: Constants.COLOR_DEFAULT,
            timestamp: true,
            title: state
        });
    },

    getCraftEmbed: function (guildId, craftDetails, quantity) {
        let title = '';
        let description = '';

        if (quantity === 1) {
            title = `${craftDetails[1].name}`;
            description += `__**${Client.client.intlGet(guildId, 'time')}:**__ ${craftDetails[2].timeString}`;
        }
        else {
            title = `${craftDetails[1].name} x${quantity}`;
            const time = Timer.secondsToFullScale(craftDetails[2].time * quantity, '', true);
            description += `__**${Client.client.intlGet(guildId, 'time')}:**__ ${time}`;
        }

        let items = '', quantities = '';
        for (const item of craftDetails[2].ingredients) {
            const itemName = Client.client.items.getName(item.id);
            items += `${itemName}\n`;
            quantities += `${item.quantity * quantity}\n`;
        }

        return module.exports.getEmbed({
            title: title,
            description: description,
            color: Constants.COLOR_DEFAULT,
            timestamp: true,
            fields: [
                { name: Client.client.intlGet(guildId, 'quantity'), value: items, inline: true },
                { name: Client.client.intlGet(guildId, 'hoster'), value: quantities, inline: true }]
        });
    },

    getResearchEmbed: function (guildId, researchDetails) {
        let typeString = '', scrapString = '';
        if (researchDetails[2].researchTable !== null) {
            typeString += `${Client.client.intlGet(guildId, 'researchTable')}\n`;
            scrapString += `${researchDetails[2].researchTable}\n`;
        }
        if (researchDetails[2].workbench !== null) {
            typeString += `${Client.client.items.getName(researchDetails[2].workbench.type)}\n`;
            const scrap = researchDetails[2].workbench.scrap;
            const totalScrap = researchDetails[2].workbench.totalScrap;
            scrapString += `${scrap} (${Client.client.intlGet(guildId, 'total')} ${totalScrap})`;
        }

        return module.exports.getEmbed({
            title: `${researchDetails[1].name}`,
            color: Constants.COLOR_DEFAULT,
            timestamp: true,
            fields: [
                { name: Client.client.intlGet(guildId, 'type'), value: typeString, inline: true },
                { name: Client.client.intlGet(guildId, 'scrap'), value: scrapString, inline: true }]
        });
    },

    getRecycleEmbed: function (guildId, recycleDetails, quantity, recyclerType) {
        let title = quantity === 1 ? `${recycleDetails[1].name}` : `${recycleDetails[1].name} x${quantity}`;
        title += ` (${Client.client.intlGet(guildId, recyclerType)})`;

        const recycleData = Client.client.rustlabs.getRecycleDataFromArray([
            { itemId: recycleDetails[0], quantity: quantity, itemIsBlueprint: false }
        ]);

        let items0 = '', quantities0 = '';
        for (const item of recycleDetails[2][recyclerType]['yield']) {
            items0 += `${Client.client.items.getName(item.id)}\n`;
            quantities0 += (item.probability !== 1) ? `${parseInt(item.probability * 100)}%\n` : `${item.quantity}\n`;
        }

        let items1 = '', quantities1 = '';
        for (const item of recycleData[recyclerType]) {
            items1 += `${Client.client.items.getName(item.itemId)}\n`;
            quantities1 += `${item.quantity}\n`;
        }

        return module.exports.getEmbed({
            title: title,
            color: Constants.COLOR_DEFAULT,
            timestamp: true,
            fields: [
                { name: Client.client.intlGet(guildId, 'yield'), value: items0, inline: true },
                { name: '\u200B', value: quantities0, inline: true },
                { name: '\u200B', value: '\u200B', inline: false },
                { name: Client.client.intlGet(guildId, 'calculated'), value: items1, inline: true },
                { name: '\u200B', value: quantities1, inline: true }]
        });
    },

    getBattlemetricsEventEmbed: function (guildId, battlemetricsId, title, description, fields = null) {
        const instance = Client.client.getInstance(guildId);
        const bmInstance = Client.client.battlemetricsInstances[battlemetricsId];

        const serverId = `${bmInstance.server_ip}-${bmInstance.server_port}`;

        let thumbnail = '';
        if (instance.serverList.hasOwnProperty(serverId)) {
            thumbnail = instance.serverList[serverId].img
        }
        const embed = module.exports.getEmbed({
            title: title,
            color: Constants.COLOR_DEFAULT,
            timestamp: true,
            thumbnail: thumbnail,
            footer: { text: bmInstance.server_name }
        });

        if (fields !== null) {
            embed.addFields(fields);
        }

        if (description !== '') {
            embed.setDescription(description);
        }

        return embed;
    },

    getItemEmbed: function (guildId, itemName, itemId, type) {
        const title = `${itemName} (${itemId})`;

        const fields = [];
        const embed = module.exports.getEmbed({
            title: title,
            color: Constants.COLOR_DEFAULT,
            timestamp: true
        });

        const decayDetails = type === 'items' ? Client.client.rustlabs.getDecayDetailsById(itemId) :
            Client.client.rustlabs.getDecayDetailsByName(itemId);
        if (decayDetails !== null) {
            const details = decayDetails[3];
            const hp = details.hpString;
            if (hp !== null) {
                fields.push({
                    name: Client.client.intlGet(guildId, 'hp'),
                    value: hp,
                    inline: true
                });
            }

            let decayString = '';
            const decay = details.decayString;
            if (decay !== null) {
                decayString += `${decay}\n`;
            }

            const decayOutside = details.decayOutsideString;
            if (decayOutside !== null) {
                decayString += `${Client.client.intlGet(guildId, 'outside')}: ${decayOutside}\n`;
            }

            const decayInside = details.decayInsideString;
            if (decayInside !== null) {
                decayString += `${Client.client.intlGet(guildId, 'inside')}: ${decayInside}\n`;
            }

            const decayUnderwater = details.decayUnderwaterString;
            if (decayUnderwater !== null) {
                decayString += `${Client.client.intlGet(guildId, 'underwater')}: ${decayUnderwater}\n`;
            }

            if (decayString !== '') {
                fields.push({
                    name: Client.client.intlGet(guildId, 'decay'),
                    value: decayString,
                    inline: true
                });
            }
        }

        const despawnDetails = type === 'items' ? Client.client.rustlabs.getDespawnDetailsById(itemId) : null;
        if (despawnDetails !== null) {
            const details = despawnDetails[2];
            fields.push({
                name: Client.client.intlGet(guildId, 'despawnTime'),
                value: details.timeString,
                inline: true
            });
        }

        const stackDetails = type === 'items' ? Client.client.rustlabs.getStackDetailsById(itemId) : null;
        if (stackDetails !== null) {
            const details = stackDetails[2];
            fields.push({
                name: Client.client.intlGet(guildId, 'stackSize'),
                value: details.quantity,
                inline: true
            });
        }


        const upkeepDetails = type === 'items' ? Client.client.rustlabs.getUpkeepDetailsById(itemId) :
            Client.client.rustlabs.getUpkeepDetailsByName(itemId);
        if (upkeepDetails !== null) {
            const details = upkeepDetails[3];

            let upkeepString = '';
            for (const item of details) {
                const name = Client.client.items.getName(item.id);
                const quantity = item.quantity;
                upkeepString += `${quantity} ${name}\n`;
            }

            fields.push({
                name: Client.client.intlGet(guildId, 'upkeep'),
                value: upkeepString,
                inline: true
            });
        }

        const craftDetails = type === 'items' ? Client.client.rustlabs.getCraftDetailsById(itemId) : null;
        if (craftDetails !== null) {
            const details = craftDetails[2];
            let workbenchString = '';
            if (details.workbench !== null) {
                const workbenchShortname = Client.client.items.getShortName(details.workbench);
                switch (workbenchShortname) {
                    case 'workbench1': {
                        workbenchString = ' (T1)';
                    } break;

                    case 'workbench2': {
                        workbenchString = ' (T2)';
                    } break;

                    case 'workbench3': {
                        workbenchString = ' (T3)';
                    } break;
                }
            }

            let craftString = '';

            for (const ingredient of details.ingredients) {
                const amount = `${ingredient.quantity}x`;
                const name = Client.client.items.getName(ingredient.id);
                craftString += `${amount} ${name}\n`;
            }

            if (craftString !== '') {
                fields.push({
                    name: Client.client.intlGet(guildId, 'craft') + workbenchString,
                    value: craftString,
                    inline: true
                });
            }
        }

        const recycleDetails = type === 'items' ? Client.client.rustlabs.getRecycleDetailsById(itemId) : null;
        if (recycleDetails !== null) {
            const details = recycleDetails[2]['recycler']['yield'];

            let recycleString = '';
            for (const recycleItem of details) {
                const name = Client.client.items.getName(recycleItem.id);
                const quantityProbability = recycleItem.probability !== 1 ?
                    `${parseInt(recycleItem.probability * 100)}%` :
                    `${recycleItem.quantity}x`;
                recycleString += `${quantityProbability} ${name}\n`;
            }

            if (recycleString !== '') {
                fields.push({
                    name: Client.client.intlGet(guildId, 'recycle'),
                    value: recycleString,
                    inline: true
                });
            }
        }

        const researchDetails = type === 'items' ? Client.client.rustlabs.getResearchDetailsById(itemId) : null;
        if (researchDetails !== null) {
            const details = researchDetails[2];
            let workbenchString = '';
            if (details.workbench !== null) {
                const workbenchShortname = Client.client.items.getShortName(details.workbench.type);
                switch (workbenchShortname) {
                    case 'workbench1': {
                        workbenchString = 'T1: ';
                    } break;

                    case 'workbench2': {
                        workbenchString = 'T2: ';
                    } break;

                    case 'workbench3': {
                        workbenchString = 'T3: ';
                    } break;
                }
                workbenchString += `${details.workbench.scrap} (${details.workbench.totalScrap})\n`;
            }

            let researchTableString = '';
            if (details.researchTable !== null) {
                researchTableString = `${Client.client.intlGet(guildId, 'researchTable')}: ${details.researchTable}\n`;
            }

            const researchString = `${workbenchString}${researchTableString}`;

            if (researchString !== '') {
                fields.push({
                    name: Client.client.intlGet(guildId, 'research'),
                    value: researchString,
                    inline: true
                });
            }
        }

        if (fields.length !== 0) {
            embed.setFields(...fields);
        }

        return embed;
    },
}
