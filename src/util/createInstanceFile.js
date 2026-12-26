/*
    Copyright (C) 2022 Alexander Emanuelsson (alexemanuelol)
    Copyright (C) 2026 FaiThiX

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

const Fs = require('fs');
const Path = require('path');

const InstanceUtils = require('../util/instanceUtils.js');
const Constants = require('./constants.js');
const RustPlusSync = require('./rustplusSync.js');

require('./types.js');

/**
 * Create instances/<guildId>.json for a guild that the bot has not seen before.
 * @param {*} client The bot instance.
 * @param {*} guild The Discord guild.
 * @returns {Instance|undefined} The created instance, or undefined when it already existed.
 */
module.exports = (client, guild) => {
    let instance = null;
    if (!Fs.existsSync(Path.join(__dirname, '..', '..', 'instances', `${guild.id}.json`))) {
        instance = {
            firstTime: true,
            role: null,
            generalSettings: client.readGeneralSettingsTemplate(),
            notificationSettings: client.readNotificationSettingsTemplate(),
            channelId: {
                category: null,
                information: null,
                servers: null,
                settings: null,
                commands: null,
                events: null,
                teamchat: null,
                clanchat: null,
                switches: null,
                switchGroups: null,
                alarms: null,
                storageMonitors: null,
                activity: null,
                trackers: null,
                cameras: null,
                log: null
            },
            informationMessageId: {
                map: null,
                server: null,
                event: null,
                team: null,
                battlemetricsPlayers: null,
                monument: null
            },
            activeServer: null,
            serverList: {},
            serverListLite: {},
            trackers: {},
            marketSubscriptionList: {
                all: [],
                buy: [],
                sell: []
            },
            teamChatColors: {},
            blacklist: {
                discordIds: [],
                steamIds: []
            },
            whitelist: {
                steamIds: []
            },
            aliases: []
        };
    }
    else {
        instance = InstanceUtils.readInstanceFile(guild.id);

        if (!instance.hasOwnProperty('firstTime')) {
            instance.firstTime = true;
        }

        if (!instance.hasOwnProperty('role')) {
            instance.role = null;
        }

        if (!instance.hasOwnProperty('generalSettings')) {
            instance.generalSettings = client.readGeneralSettingsTemplate();
        }
        else {
            const generalSettings = client.readGeneralSettingsTemplate();

            for (const [key, value] of Object.entries(generalSettings)) {
                if (!instance.generalSettings.hasOwnProperty(key)) {
                    instance.generalSettings[key] = value;
                }
            }
        }

        if (!instance.hasOwnProperty('notificationSettings')) {
            instance.notificationSettings = client.readNotificationSettingsTemplate();
        }
        else {
            const notificationSettings = client.readNotificationSettingsTemplate();

            for (const [key, value] of Object.entries(notificationSettings)) {
                if (!instance.notificationSettings.hasOwnProperty(key)) {
                    instance.notificationSettings[key] = value;
                }
                else {
                    for (const [setting, settingValue] of Object.entries(value)) {
                        if (!instance.notificationSettings[key].hasOwnProperty(setting)) {
                            instance.notificationSettings[key][setting] = settingValue;
                        }
                    }
                }
            }

            /*
                Settings of events that are no longer supported were removed from the template, but they stay in
                the instance file. Drop them, otherwise the settings channel keeps posting titles without a
                translation (the setting name is used as translation id).
            */
            for (const key of Object.keys(instance.notificationSettings)) {
                if (!notificationSettings.hasOwnProperty(key)) {
                    delete instance.notificationSettings[key];
                }
            }
        }

        if (!instance.hasOwnProperty('channelId')) {
            instance.channelId = {
                category: null,
                information: null,
                servers: null,
                settings: null,
                commands: null,
                events: null,
                teamchat: null,
                clanchat: null,
                switches: null,
                switchGroups: null,
                alarms: null,
                storageMonitors: null,
                activity: null,
                trackers: null,
                cameras: null,
                log: null
            }
        }
        else {
            if (!instance.channelId.hasOwnProperty('category')) instance.channelId.category = null;
            if (!instance.channelId.hasOwnProperty('information')) instance.channelId.information = null;
            if (!instance.channelId.hasOwnProperty('servers')) instance.channelId.servers = null;
            if (!instance.channelId.hasOwnProperty('settings')) instance.channelId.settings = null;
            if (!instance.channelId.hasOwnProperty('commands')) instance.channelId.commands = null;
            if (!instance.channelId.hasOwnProperty('events')) instance.channelId.events = null;
            if (!instance.channelId.hasOwnProperty('teamchat')) instance.channelId.teamchat = null;
            if (!instance.channelId.hasOwnProperty('clanchat')) instance.channelId.clanchat = null;
            if (!instance.channelId.hasOwnProperty('switches')) instance.channelId.switches = null;
            if (!instance.channelId.hasOwnProperty('switchGroups')) instance.channelId.switchGroups = null;
            if (!instance.channelId.hasOwnProperty('alarms')) instance.channelId.alarms = null;
            if (!instance.channelId.hasOwnProperty('storageMonitors')) instance.channelId.storageMonitors = null;
            if (!instance.channelId.hasOwnProperty('activity')) instance.channelId.activity = null;
            if (!instance.channelId.hasOwnProperty('trackers')) instance.channelId.trackers = null;
            if (!instance.channelId.hasOwnProperty('cameras')) instance.channelId.cameras = null;
            if (!instance.channelId.hasOwnProperty('log')) instance.channelId.log = null;
        }

        if (!instance.hasOwnProperty('informationMessageId')) {
            instance.informationMessageId = {
                map: null,
                server: null,
                event: null,
                team: null,
                battlemetricsPlayers: null,
                monument: null
            }
        }
        else {
            if (!instance.informationMessageId.hasOwnProperty('map')) instance.informationMessageId.map = null;
            if (!instance.informationMessageId.hasOwnProperty('server')) instance.informationMessageId.server = null;
            if (!instance.informationMessageId.hasOwnProperty('event')) instance.informationMessageId.event = null;
            if (!instance.informationMessageId.hasOwnProperty('team')) instance.informationMessageId.team = null;
            if (!instance.informationMessageId.hasOwnProperty('battlemetricsPlayers'))
                instance.informationMessageId.battlemetricsPlayers = null;
            if (!instance.informationMessageId.hasOwnProperty('monument')) instance.informationMessageId.monument = null;
        }

        if (!instance.hasOwnProperty('activeServer')) instance.activeServer = null;
        if (!instance.hasOwnProperty('serverList')) instance.serverList = {};
        if (!instance.hasOwnProperty('serverListLite')) instance.serverListLite = {};
        if (!instance.hasOwnProperty('trackers')) instance.trackers = {};
        /* Servers that were removed in Discord, so the account state cannot adopt them again. */
        if (!instance.hasOwnProperty('deletedServers')) instance.deletedServers = {};
        /* Devices that were removed in Discord, per server id, so the account state cannot adopt them again. */
        if (!instance.hasOwnProperty('deletedDevices')) instance.deletedDevices = {};
        if (!instance.hasOwnProperty('marketSubscriptionList')) instance.marketSubscriptionList = {
            all: [],
            buy: [],
            sell: []
        }
        if (!instance.marketSubscriptionList.hasOwnProperty('all')) instance.marketSubscriptionList['all'] = [];
        if (!instance.marketSubscriptionList.hasOwnProperty('buy')) instance.marketSubscriptionList['buy'] = [];
        if (!instance.marketSubscriptionList.hasOwnProperty('sell')) instance.marketSubscriptionList['sell'] = [];
        if (!instance.hasOwnProperty('teamChatColors')) instance.teamChatColors = {};
        if (!instance.hasOwnProperty('blacklist')) instance.blacklist = {
            discordIds: [],
            steamIds: []
        }
        if (!instance.blacklist.hasOwnProperty('discordIds')) instance.blacklist['discordIds'] = [];
        if (!instance.blacklist.hasOwnProperty('steamIds')) instance.blacklist['steamIds'] = [];
        if (!instance.hasOwnProperty('whitelist')) instance.whitelist = {
            steamIds: []
        }
        if (!instance.whitelist.hasOwnProperty('steamIds')) instance.whitelist['steamIds'] = [];
        if (!instance.hasOwnProperty('aliases')) instance.aliases = [];
    }

    /* Every server needs its lite mirror, also one that was adopted while the bot was running. */
    for (const serverId of Object.keys(instance.serverList)) {
        RustPlusSync.ensureServerListLiteEntry(instance, serverId, instance.serverList[serverId]);
    }

    /* Lite entries of servers that the instance does not know anymore (left behind by older versions). */
    for (const serverId of Object.keys(instance.serverListLite)) {
        if (!Object.prototype.hasOwnProperty.call(instance.serverList, serverId)) {
            delete instance.serverListLite[serverId];
        }
    }

    /* Check every serverList for missing keys */
    for (const [serverId, content] of Object.entries(instance.serverList)) {
        /* The pairing id (uuid) of the server, resolved from the Rust+ login file when it is missing. */
        if (!content.hasOwnProperty('guid')) content.guid = null;
        if (!content.hasOwnProperty('customCameraGroups')) content.customCameraGroups = {};
        if (!content.hasOwnProperty('watchedCameras')) content.watchedCameras = {};
        if (!content.hasOwnProperty('cargoShipEgressTimeMs')) {
            content.cargoShipEgressTimeMs = Constants.DEFAULT_CARGO_SHIP_EGRESS_TIME_MS;
        }
        if (!content.hasOwnProperty('oilRigLockedCrateUnlockTimeMs')) {
            content.oilRigLockedCrateUnlockTimeMs = Constants.DEFAULT_OIL_RIG_LOCKED_CRATE_UNLOCK_TIME_MS;
        }
        if (!content.hasOwnProperty('deepSeaMinWipeCooldownMs')) {
            content.deepSeaMinWipeCooldownMs = Constants.DEFAULT_DEEP_SEA_MIN_WIPE_COOLDOWN_MS;
        }
        if (!content.hasOwnProperty('deepSeaMaxWipeCooldownMs')) {
            content.deepSeaMaxWipeCooldownMs = Constants.DEFAULT_DEEP_SEA_MAX_WIPE_COOLDOWN_MS;
        }
        if (!content.hasOwnProperty('deepSeaWipeDurationMs')) {
            content.deepSeaWipeDurationMs = Constants.DEFAULT_DEEP_SEA_WIPE_DURATION_MS;
        }
        /* Manually configured team of a server (Battlemetrics-only mode, /team). */
        if (!Array.isArray(content.manualTeam)) content.manualTeam = [];
    }

    /*
        An active server that is no longer part of the server list (a server can be removed while the bot is not
        connected) would silently disable the connection and make the information channel update fail. Reset it so
        that the next pairing or login can activate a server again.
    */
    if (instance.activeServer !== null &&
        !Object.prototype.hasOwnProperty.call(instance.serverList, instance.activeServer)) {
        client.log(client.intlGet(null, 'warningCap'),
            `The active server ${instance.activeServer} is not in the server list anymore, resetting it.`);

        instance.activeServer = null;
    }

    client.setInstance(guild.id, instance);
};
