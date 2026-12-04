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
const Fs = require('fs');
const Path = require('path');

const Client = require('../structures/clientRegistry.js');
const GuildSettings = require('../util/guildSettings.js');
const CameraWatch = require('../util/cameraWatch.js');
const Constants = require('../util/constants.js');
const Languages = require('../util/languages.js');
const LogLevels = require('../util/logLevels.js');
const { CHANNELS, normalizeChannel } = require('../util/inGameChat.js');

module.exports = {
    getSelectMenu: function (options = {}) {
        const selectMenu = new Discord.StringSelectMenuBuilder();

        if (options.hasOwnProperty('customId')) selectMenu.setCustomId(options.customId);
        if (options.hasOwnProperty('placeholder')) selectMenu.setPlaceholder(options.placeholder);
        if (options.hasOwnProperty('options')) {
            for (const option of options.options) {
                option.description = option.description.substring(0, Constants.SELECT_MENU_MAX_DESCRIPTION_CHARACTERS);
            }
            selectMenu.setOptions(options.options);
        }
        if (options.hasOwnProperty('disabled')) selectMenu.setDisabled(options.disabled);
        if (options.hasOwnProperty('minValues')) selectMenu.setMinValues(options.minValues);
        if (options.hasOwnProperty('maxValues')) selectMenu.setMaxValues(options.maxValues);

        return selectMenu;
    },

    getLanguageSelectMenu: function (guildId, language) {
        const languageFiles = Fs.readdirSync(
            Path.join(__dirname, '..', 'languages')).filter(file => file.endsWith('.json'));

        const options = [];
        for (const language of languageFiles) {
            const langShort = language.replace('.json', '')
            let langLong = Object.keys(Languages).find(e => Languages[e] === langShort)
            if (!langLong) langLong = Client.client.intlGet(guildId, 'unknown');
            options.push({
                label: `${langLong} (${langShort})`,
                description: Client.client.intlGet(guildId, 'setBotLanguage', {
                    language: `${langLong} (${langShort})`
                }),
                value: langShort
            });
        }

        let currentLanguage = Object.keys(Languages).find(e => Languages[e] === language);
        if (!currentLanguage) currentLanguage = Client.client.intlGet(guildId, 'unknown');

        return new Discord.ActionRowBuilder().addComponents(
            module.exports.getSelectMenu({
                customId: 'language',
                placeholder: `${currentLanguage} (${language})`,
                options: options
            }));
    },

    getPrefixSelectMenu: function (guildId, prefix) {
        return new Discord.ActionRowBuilder().addComponents(
            module.exports.getSelectMenu({
                customId: 'Prefix',
                placeholder: Client.client.intlGet(guildId, 'currentPrefixPlaceholder', { prefix: prefix }),
                options: [
                    { label: '!', description: Client.client.intlGet(guildId, 'exclamationMark'), value: '!' },
                    { label: '?', description: Client.client.intlGet(guildId, 'questionMark'), value: '?' },
                    { label: '.', description: Client.client.intlGet(guildId, 'dot'), value: '.' },
                    { label: ':', description: Client.client.intlGet(guildId, 'colon'), value: ':' },
                    { label: ',', description: Client.client.intlGet(guildId, 'comma'), value: ',' },
                    { label: ';', description: Client.client.intlGet(guildId, 'semicolon'), value: ';' },
                    { label: '-', description: Client.client.intlGet(guildId, 'dash'), value: '-' },
                    { label: '_', description: Client.client.intlGet(guildId, 'underscore'), value: '_' },
                    { label: '=', description: Client.client.intlGet(guildId, 'equalsSign'), value: '=' },
                    { label: '*', description: Client.client.intlGet(guildId, 'asterisk'), value: '*' },
                    { label: '@', description: Client.client.intlGet(guildId, 'atSign'), value: '@' },
                    { label: '+', description: Client.client.intlGet(guildId, 'plusSign'), value: '+' },
                    { label: "'", description: Client.client.intlGet(guildId, 'apostrophe'), value: "'" },
                    { label: '#', description: Client.client.intlGet(guildId, 'hash'), value: '#' },
                    { label: '¤', description: Client.client.intlGet(guildId, 'currencySign'), value: '¤' },
                    { label: '%', description: Client.client.intlGet(guildId, 'percentSign'), value: '%' },
                    { label: '&', description: Client.client.intlGet(guildId, 'ampersand'), value: '&' },
                    { label: '|', description: Client.client.intlGet(guildId, 'pipe'), value: '|' },
                    { label: '>', description: Client.client.intlGet(guildId, 'greaterThanSign'), value: '>' },
                    { label: '<', description: Client.client.intlGet(guildId, 'lessThanSign'), value: '<' },
                    { label: '~', description: Client.client.intlGet(guildId, 'tilde'), value: '~' },
                    { label: '^', description: Client.client.intlGet(guildId, 'circumflex'), value: '^' },
                    { label: '♥', description: Client.client.intlGet(guildId, 'heart'), value: '♥' },
                    { label: '☺', description: Client.client.intlGet(guildId, 'smilyFace'), value: '☺' },
                    { label: '/', description: Client.client.intlGet(guildId, 'slash'), value: '/' }]
            }));
    },

    getTrademarkSelectMenu: function (guildId, trademark) {
        return new Discord.ActionRowBuilder().addComponents(
            module.exports.getSelectMenu({
                customId: 'Trademark',
                placeholder: `${trademark === 'NOT SHOWING' ?
                    Client.client.intlGet(guildId, 'notShowingCap') : trademark}`,
                options: [
                    {
                        label: 'rustplusplus',
                        description: Client.client.intlGet(guildId, 'trademarkShownBeforeMessage', {
                            trademark: 'rustplusplus'
                        }),
                        value: 'rustplusplus'
                    },
                    {
                        label: 'Rust++',
                        description: Client.client.intlGet(guildId, 'trademarkShownBeforeMessage', {
                            trademark: 'Rust++'
                        }),
                        value: 'Rust++'
                    },
                    {
                        label: 'R++',
                        description: Client.client.intlGet(guildId, 'trademarkShownBeforeMessage', {
                            trademark: 'R++'
                        }),
                        value: 'R++'
                    },
                    {
                        label: 'RPP',
                        description: Client.client.intlGet(guildId, 'trademarkShownBeforeMessage', {
                            trademark: 'RPP'
                        }),
                        value: 'RPP'
                    },
                    {
                        label: Client.client.intlGet(guildId, 'notShowingCap'),
                        description: Client.client.intlGet(guildId, 'hideTrademark'),
                        value: 'NOT SHOWING'
                    }]
            }));
    },

    getInGameChatChannelSelectMenu: function (guildId, chatChannel) {
        return new Discord.ActionRowBuilder().addComponents(
            module.exports.getSelectMenu({
                customId: 'InGameChatChannel',
                placeholder: Client.client.intlGet(guildId, 'inGameChatChannelCurrent', {
                    channel: Client.client.intlGet(guildId,
                        (normalizeChannel(chatChannel) === CHANNELS.CLAN) ?
                            'inGameChatChannelClan' : 'inGameChatChannelTeam')
                }),
                options: [
                    {
                        label: Client.client.intlGet(guildId, 'inGameChatChannelTeam'),
                        description: Client.client.intlGet(guildId, 'inGameChatChannelTeamDesc'),
                        value: CHANNELS.TEAM
                    },
                    {
                        label: Client.client.intlGet(guildId, 'inGameChatChannelClan'),
                        description: Client.client.intlGet(guildId, 'inGameChatChannelClanDesc'),
                        value: CHANNELS.CLAN
                    }]
            }));
    },

    /*
        Level of the server-log channel. The values are the ids of util/logLevels.js, so the relay understands
        them directly.
    */
    getServerLogLevelSelectMenu: function (guildId, logLevel) {
        const level = LogLevels.normalizeLogLevel(logLevel);

        return new Discord.ActionRowBuilder().addComponents(
            module.exports.getSelectMenu({
                customId: 'ServerLogLevel',
                placeholder: Client.client.intlGet(guildId, 'serverLogLevelCurrent', { level: level }),
                options: [
                    {
                        label: Client.client.intlGet(guildId, 'serverLogLevelOff'),
                        description: Client.client.intlGet(guildId, 'serverLogLevelOffDesc'),
                        value: 'off'
                    },
                    {
                        label: Client.client.intlGet(guildId, 'serverLogLevelError'),
                        description: Client.client.intlGet(guildId, 'serverLogLevelErrorDesc'),
                        value: 'error'
                    },
                    {
                        label: Client.client.intlGet(guildId, 'serverLogLevelInfo'),
                        description: Client.client.intlGet(guildId, 'serverLogLevelInfoDesc'),
                        value: 'info'
                    },
                    {
                        label: Client.client.intlGet(guildId, 'serverLogLevelFull'),
                        description: Client.client.intlGet(guildId, 'serverLogLevelFullDesc'),
                        value: 'full'
                    }]
            }));
    },

    /*
        The interval of the camera watch. The values are the ones of util/cameraWatch.js, so the handler and the menu can
        never disagree about what an interval is.
    */
    getCameraWatchIntervalSelectMenu: function (guildId, intervalSeconds) {
        const current = CameraWatch.normalizeIntervalSeconds(intervalSeconds);

        return new Discord.ActionRowBuilder().addComponents(
            module.exports.getSelectMenu({
                customId: 'CameraWatchInterval',
                placeholder: Client.client.intlGet(guildId, 'cameraWatchIntervalCurrent', {
                    interval: CameraWatch.formatInterval(current)
                }),
                options: CameraWatch.INTERVAL_OPTIONS.map((seconds) => {
                    const interval = CameraWatch.formatInterval(seconds);

                    return {
                        label: interval,
                        description: Client.client.intlGet(guildId, 'cameraWatchIntervalOptionDesc', {
                            interval: interval
                        }),
                        value: `${seconds}`
                    };
                })
            }));
    },

    getCommandDelaySelectMenu: function (guildId, delay) {
        return new Discord.ActionRowBuilder().addComponents(
            module.exports.getSelectMenu({
                customId: 'CommandDelay',
                placeholder: Client.client.intlGet(guildId, 'currentCommandDelay', { delay: delay }),
                options: [
                    {
                        label: Client.client.intlGet(guildId, 'noDelayCap'),
                        description: Client.client.intlGet(guildId, 'noCommandDelay'),
                        value: '0'
                    },
                    {
                        label: Client.client.intlGet(guildId, 'second', { second: '1' }),
                        description: Client.client.intlGet(guildId, 'secondCommandDelay', {
                            second: Client.client.intlGet(guildId, 'one')
                        }),
                        value: '1'
                    },
                    {
                        label: Client.client.intlGet(guildId, 'seconds', { seconds: '2' }),
                        description: Client.client.intlGet(guildId, 'secondsCommandDelay', {
                            seconds: Client.client.intlGet(guildId, 'two')
                        }),
                        value: '2'
                    },
                    {
                        label: Client.client.intlGet(guildId, 'seconds', { seconds: '3' }),
                        description: Client.client.intlGet(guildId, 'secondsCommandDelay', {
                            seconds: Client.client.intlGet(guildId, 'three')
                        }),
                        value: '3'
                    },
                    {
                        label: Client.client.intlGet(guildId, 'seconds', { seconds: '4' }),
                        description: Client.client.intlGet(guildId, 'secondsCommandDelay', {
                            seconds: Client.client.intlGet(guildId, 'four')
                        }),
                        value: '4'
                    },
                    {
                        label: Client.client.intlGet(guildId, 'seconds', { seconds: '5' }),
                        description: Client.client.intlGet(guildId, 'secondsCommandDelay', {
                            seconds: Client.client.intlGet(guildId, 'five')
                        }),
                        value: '5'
                    },
                    {
                        label: Client.client.intlGet(guildId, 'seconds', { seconds: '6' }),
                        description: Client.client.intlGet(guildId, 'secondsCommandDelay', {
                            seconds: Client.client.intlGet(guildId, 'six')
                        }),
                        value: '6'
                    },
                    {
                        label: Client.client.intlGet(guildId, 'seconds', { seconds: '7' }),
                        description: Client.client.intlGet(guildId, 'secondsCommandDelay', {
                            seconds: Client.client.intlGet(guildId, 'seven')
                        }),
                        value: '7'
                    },
                    {
                        label: Client.client.intlGet(guildId, 'seconds', { seconds: '8' }),
                        description: Client.client.intlGet(guildId, 'secondsCommandDelay', {
                            seconds: Client.client.intlGet(guildId, 'eight')
                        }),
                        value: '8'
                    }]
            }));
    },

    /*
        The select menus of a switch group: which switches belong to it, the day/night automation and the alarms
        that turn it on. Discord allows 25 options per menu: with more switches the menu offers the members first and
        as many others as fit.
    */
    getSmartSwitchGroupSelectMenus: function (guildId, serverId, groupId) {
        const instance = Client.client.getInstance(guildId);
        const server = instance.serverList[serverId];
        const group = server.switchGroups[groupId];
        const identifier = JSON.stringify({ "serverId": serverId, "groupId": groupId });
        const intl = (key, variables) => Client.client.intlGet(guildId, key, variables);
        const max = Constants.SELECT_MENU_MAX_OPTIONS || 25;
        const label = (text) => `${text}`.substring(0, 100) || '-';
        const rows = [];

        const switchIds = Object.keys(server.switches);
        if (switchIds.length !== 0) {
            const members = switchIds.filter((id) => group.switches.includes(id));
            const others = switchIds.filter((id) => !group.switches.includes(id));
            const shown = members.concat(others).slice(0, max);

            rows.push(new Discord.ActionRowBuilder().addComponents(module.exports.getSelectMenu({
                customId: `GroupSwitches${identifier}`,
                placeholder: intl('groupSwitchesPlaceholder', { count: `${members.length}` }),
                minValues: 0,
                maxValues: shown.length,
                options: shown.map((id) => {
                    const entity = server.switches[id];
                    return {
                        label: label(entity.name),
                        description: `ID ${id}${entity.location ? ` (${entity.location})` : ''}`,
                        value: id,
                        default: group.switches.includes(id)
                    };
                })
            })));
        }

        const mode = group.autoDayNight === 1 || group.autoDayNight === 2 ? group.autoDayNight : 0;
        const modeNames = [intl('offCap'), intl('autoDayCap'), intl('autoNightCap')];
        rows.push(new Discord.ActionRowBuilder().addComponents(module.exports.getSelectMenu({
            customId: `GroupAuto${identifier}`,
            placeholder: `${intl('autoSettingCap')}${modeNames[mode]}`,
            options: [
                { label: modeNames[0], description: intl('groupAutoOffDesc'), value: '0' },
                { label: modeNames[1], description: intl('groupAutoDayDesc'), value: '1' },
                { label: modeNames[2], description: intl('groupAutoNightDesc'), value: '2' }
            ]
        })));

        const alarmIds = Object.keys(server.alarms || {}).slice(0, max);
        if (alarmIds.length !== 0) {
            const triggers = Array.isArray(group.alarms) ? group.alarms : [];

            rows.push(new Discord.ActionRowBuilder().addComponents(module.exports.getSelectMenu({
                customId: `GroupAlarms${identifier}`,
                placeholder: intl('groupAlarmsPlaceholder'),
                minValues: 0,
                maxValues: alarmIds.length,
                options: alarmIds.map((id) => {
                    const alarm = server.alarms[id];
                    return {
                        label: label(alarm.name),
                        description: `ID ${id}${alarm.location ? ` (${alarm.location})` : ''}`,
                        value: id,
                        default: triggers.includes(id)
                    };
                })
            })));
        }

        return rows;
    },

    getAlarmCooldownSelectMenu: function (guildId, seconds) {
        const intl = (key, variables) => Client.client.intlGet(guildId, key, variables);
        const label = (s) => (s === 0 ? intl('offCap') : `${s} s`);

        return new Discord.ActionRowBuilder().addComponents(module.exports.getSelectMenu({
            customId: 'AlarmCooldown',
            placeholder: intl('settingCurrent', { value: label(seconds) }),
            options: GuildSettings.ALARM_COOLDOWN_OPTIONS.map((s) => ({
                label: label(s),
                description: s === 0 ? intl('alarmCooldownOptionOff') : intl('alarmCooldownOption', { seconds: `${s}` }),
                value: `${s}`
            }))
        }));
    },

    getRaidQuietSelectMenu: function (guildId, minutes) {
        const intl = (key, variables) => Client.client.intlGet(guildId, key, variables);

        return new Discord.ActionRowBuilder().addComponents(module.exports.getSelectMenu({
            customId: 'RaidQuiet',
            placeholder: intl('settingCurrent', { value: `${minutes} min` }),
            options: GuildSettings.RAID_QUIET_OPTIONS.map((m) => ({
                label: `${m} min`,
                description: intl('raidQuietOption', { minutes: `${m}` }),
                value: `${m}`
            }))
        }));
    },

    getUpkeepWarningSelectMenu: function (guildId, hours) {
        const intl = (key, variables) => Client.client.intlGet(guildId, key, variables);
        const label = (h) => (h === 0 ? intl('offCap') : `${h} h`);

        return new Discord.ActionRowBuilder().addComponents(module.exports.getSelectMenu({
            customId: 'UpkeepWarning',
            placeholder: intl('settingCurrent', { value: label(hours) }),
            options: GuildSettings.UPKEEP_WARNING_OPTIONS.map((h) => ({
                label: label(h),
                description: h === 0 ? intl('upkeepWarningOptionOff') : intl('upkeepWarningOption', { hours: `${h}` }),
                value: `${h}`
            }))
        }));
    },

    getTimeZoneSelectMenu: function (guildId, timeZone) {
        const intl = (key, variables) => Client.client.intlGet(guildId, key, variables);
        const now = new Date();
        const clock = (zone) => new Intl.DateTimeFormat('en-GB', {
            timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
        }).format(now);

        return new Discord.ActionRowBuilder().addComponents(module.exports.getSelectMenu({
            customId: 'TimeZone',
            placeholder: intl('settingCurrent', { value: timeZone }),
            options: GuildSettings.TIME_ZONE_OPTIONS.map((zone) => ({
                label: zone,
                description: intl('timeZoneOption', { time: clock(zone) }),
                value: zone
            }))
        }));
    },

    getSmartSwitchSelectMenu: function (guildId, serverId, entityId) {
        const instance = Client.client.getInstance(guildId);
        const entity = instance.serverList[serverId].switches[entityId];
        const identifier = JSON.stringify({ "serverId": serverId, "entityId": entityId });

        const autoSetting = Client.client.intlGet(guildId, 'autoSettingCap');
        const off = Client.client.intlGet(guildId, 'offCap');
        const autoDay = Client.client.intlGet(guildId, 'autoDayCap');
        const autoNight = Client.client.intlGet(guildId, 'autoNightCap');
        const autoOn = Client.client.intlGet(guildId, 'autoOnCap');
        const autoOff = Client.client.intlGet(guildId, 'autoOffCap');
        const autoOnProximity = Client.client.intlGet(guildId, 'autoOnProximityCap');
        const autoOffProximity = Client.client.intlGet(guildId, 'autoOffProximityCap');
        const autoOnAnyOnline = Client.client.intlGet(guildId, 'autoOnAnyOnlineCap');
        const autoOffAnyOnline = Client.client.intlGet(guildId, 'autoOffAnyOnlineCap');

        let autoDayNightOnOffString = autoSetting;
        if (entity.autoDayNightOnOff === 0) autoDayNightOnOffString += off;
        else if (entity.autoDayNightOnOff === 1) autoDayNightOnOffString += autoDay;
        else if (entity.autoDayNightOnOff === 2) autoDayNightOnOffString += autoNight;
        else if (entity.autoDayNightOnOff === 3) autoDayNightOnOffString += autoOn;
        else if (entity.autoDayNightOnOff === 4) autoDayNightOnOffString += autoOff;
        else if (entity.autoDayNightOnOff === 5) autoDayNightOnOffString += autoOnProximity;
        else if (entity.autoDayNightOnOff === 6) autoDayNightOnOffString += autoOffProximity;
        else if (entity.autoDayNightOnOff === 7) autoDayNightOnOffString += autoOnAnyOnline;
        else if (entity.autoDayNightOnOff === 8) autoDayNightOnOffString += autoOffAnyOnline;

        return new Discord.ActionRowBuilder().addComponents(
            module.exports.getSelectMenu({
                customId: `AutoDayNightOnOff${identifier}`,
                placeholder: `${autoDayNightOnOffString}`,
                options: [
                    {
                        label: off,
                        description: Client.client.intlGet(guildId, 'smartSwitchNormal'),
                        value: '0'
                    },
                    {
                        label: autoDay,
                        description: Client.client.intlGet(guildId, 'smartSwitchAutoDay'),
                        value: '1'
                    },
                    {
                        label: autoNight,
                        description: Client.client.intlGet(guildId, 'smartSwitchAutoNight'),
                        value: '2'
                    },
                    {
                        label: autoOn,
                        description: Client.client.intlGet(guildId, 'smartSwitchAutoOn'),
                        value: '3'
                    },
                    {
                        label: autoOff,
                        description: Client.client.intlGet(guildId, 'smartSwitchAutoOff'),
                        value: '4'
                    },
                    {
                        label: autoOnProximity,
                        description: Client.client.intlGet(guildId, 'smartSwitchAutoOnProximity'),
                        value: '5'
                    },
                    {
                        label: autoOffProximity,
                        description: Client.client.intlGet(guildId, 'smartSwitchAutoOffProximity'),
                        value: '6'
                    },
                    {
                        label: autoOnAnyOnline,
                        description: Client.client.intlGet(guildId, 'smartSwitchAutoOnAnyOnline'),
                        value: '7'
                    },
                    {
                        label: autoOffAnyOnline,
                        description: Client.client.intlGet(guildId, 'smartSwitchAutoOffAnyOnline'),
                        value: '8'
                    }]
            }));
    },

    getVoiceGenderSelectMenu: function (guildId, gender) {
        return new Discord.ActionRowBuilder().addComponents(
            module.exports.getSelectMenu({
                customId: 'VoiceGender',
                placeholder: `${gender === 'male' ?
                    Client.client.intlGet(guildId, 'commandsVoiceMale') :
                    Client.client.intlGet(guildId, 'commandsVoiceFemale')}`,
                options: [
                    {
                        label: Client.client.intlGet(guildId, 'commandsVoiceMale'),
                        description: Client.client.intlGet(guildId, 'commandsVoiceMaleDescription'),
                        value: 'male'
                    },
                    {
                        label: Client.client.intlGet(guildId, 'commandsVoiceFemale'),
                        description: Client.client.intlGet(guildId, 'commandsVoiceFemaleDescription'),
                        value: 'female'
                    }]
            }));
    },
}