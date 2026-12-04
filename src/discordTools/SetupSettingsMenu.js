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
const Path = require('path');

const Constants = require('../util/constants.js');
const DiscordButtons = require('./discordButtons.js');
const DiscordEmbeds = require('./discordEmbeds.js');
const DiscordMessages = require('./discordMessages.js');
const DiscordSelectMenus = require('./discordSelectMenus.js');
const DiscordTools = require('./discordTools.js');
const GuildSettings = require('../util/guildSettings.js');
const MapEvents = require('../util/mapEvents.js');

module.exports = async (client, guild, forced = false) => {
    const instance = client.getInstance(guild.id);
    const channel = DiscordTools.getTextChannelById(guild.id, instance.channelId.settings);

    if (!channel) {
        client.log(client.intlGet(null, 'errorCap'), 'SetupSettingsMenu: ' +
            client.intlGet(null, 'invalidGuildOrChannel'), 'error');
        return;
    }

    if (instance.firstTime || forced) {
        await DiscordTools.clearTextChannel(guild.id, instance.channelId.settings, 100);

        await setupGeneralSettings(client, guild.id, channel);
        await setupNotificationSettings(client, guild.id, channel);

        instance.firstTime = false;
        client.setInstance(guild.id, instance);
    }
    else {
        await ensureInGameChatChannelSetting(client, guild, channel);
        await ensureInformationDisplaySettings(client, guild, channel);
        await ensureServerLogLevelSetting(client, guild, channel);
        await ensureCameraWatchSettings(client, guild, channel);
    }

    await ensureAlarmAndTimeSettings(client, guild, channel);
    await removeRetiredNotificationSettings(client, guild, channel);

    await removeDisabledInformationMessages(client, guild);

};

async function setupGeneralSettings(client, guildId, channel) {
    const instance = client.getInstance(guildId);

    await client.messageSend(channel, {
        files: [new Discord.AttachmentBuilder(
            Path.join(__dirname, '..',
                `resources/images/settings/general_settings_logo_${instance.generalSettings.language}.png`))]
    });

    await client.messageSend(channel, {
        embeds: [DiscordEmbeds.getEmbed({
            color: Constants.COLOR_SETTINGS,
            title: client.intlGet(guildId, 'selectLanguageSetting'),
            thumbnail: `attachment://settings_logo.png`,
            fields: [
                {
                    name: client.intlGet(guildId, 'noteCap'),
                    value: client.intlGet(guildId, 'selectLanguageExtendSetting'),
                    inline: true
                }]
        })],
        components: [DiscordSelectMenus.getLanguageSelectMenu(guildId, instance.generalSettings.language)],
        files: [new Discord.AttachmentBuilder(
            Path.join(__dirname, '..', 'resources/images/settings_logo.png'))]
    });

    await client.messageSend(channel, {
        embeds: [DiscordEmbeds.getEmbed({
            color: Constants.COLOR_SETTINGS,
            title: client.intlGet(guildId, 'commandsVoiceGenderDesc'),
            thumbnail: `attachment://settings_logo.png`
        })],
        components: [DiscordSelectMenus.getVoiceGenderSelectMenu(guildId, instance.generalSettings.voiceGender)],
        files: [new Discord.AttachmentBuilder(
            Path.join(__dirname, '..', 'resources/images/settings_logo.png'))]
    });

    await client.messageSend(channel, {
        embeds: [DiscordEmbeds.getEmbed({
            color: Constants.COLOR_SETTINGS,
            title: client.intlGet(guildId, 'selectInGamePrefixSetting'),
            thumbnail: `attachment://settings_logo.png`
        })],
        components: [DiscordSelectMenus.getPrefixSelectMenu(guildId, instance.generalSettings.prefix)],
        files: [new Discord.AttachmentBuilder(
            Path.join(__dirname, '..', 'resources/images/settings_logo.png'))]
    });

    await client.messageSend(channel, {
        embeds: [DiscordEmbeds.getEmbed({
            color: Constants.COLOR_SETTINGS,
            title: client.intlGet(guildId, 'selectTrademarkSetting'),
            thumbnail: `attachment://settings_logo.png`
        })],
        components: [DiscordSelectMenus.getTrademarkSelectMenu(guildId, instance.generalSettings.trademark)],
        files: [new Discord.AttachmentBuilder(
            Path.join(__dirname, '..', 'resources/images/settings_logo.png'))]
    });

    await client.messageSend(channel, {
        embeds: [DiscordEmbeds.getEmbed({
            color: Constants.COLOR_SETTINGS,
            title: client.intlGet(guildId, 'shouldCommandsEnabledSetting'),
            thumbnail: `attachment://settings_logo.png`
        })],
        components: [DiscordButtons.getInGameCommandsEnabledButton(guildId,
            instance.generalSettings.inGameCommandsEnabled)],
        files: [new Discord.AttachmentBuilder(
            Path.join(__dirname, '..', 'resources/images/settings_logo.png'))]
    });

    await client.messageSend(channel, {
        embeds: [DiscordEmbeds.getEmbed({
            color: Constants.COLOR_SETTINGS,
            title: client.intlGet(guildId, 'shouldBotBeMutedSetting'),
            thumbnail: `attachment://settings_logo.png`
        })],
        components: [DiscordButtons.getBotMutedInGameButton(guildId, instance.generalSettings.muteInGameBotMessages)],
        files: [new Discord.AttachmentBuilder(
            Path.join(__dirname, '..', 'resources/images/settings_logo.png'))]
    });

    await client.messageSend(channel, {
        embeds: [DiscordEmbeds.getEmbed({
            color: Constants.COLOR_SETTINGS,
            title: client.intlGet(guildId, 'inGameChatChannelSetting'),
            thumbnail: `attachment://settings_logo.png`,
            fields: [
                {
                    name: client.intlGet(guildId, 'noteCap'),
                    value: client.intlGet(guildId, 'inGameChatChannelNote'),
                    inline: true
                }]
        })],
        components: [DiscordSelectMenus.getInGameChatChannelSelectMenu(guildId,
            instance.generalSettings.inGameChatChannel)],
        files: [new Discord.AttachmentBuilder(
            Path.join(__dirname, '..', 'resources/images/settings_logo.png'))]
    });

    await client.messageSend(channel, {
        embeds: [DiscordEmbeds.getEmbed({
            color: Constants.COLOR_SETTINGS,
            title: client.intlGet(guildId, 'inGameTeamNotificationsSetting'),
            thumbnail: `attachment://settings_logo.png`
        })],
        components: [DiscordButtons.getInGameTeammateNotificationsButtons(guildId)],
        files: [new Discord.AttachmentBuilder(
            Path.join(__dirname, '..', 'resources/images/settings_logo.png'))]
    });

    await client.messageSend(channel, {
        embeds: [DiscordEmbeds.getEmbed({
            color: Constants.COLOR_SETTINGS,
            title: client.intlGet(guildId, 'commandDelaySetting'),
            thumbnail: `attachment://settings_logo.png`
        })],
        components: [DiscordSelectMenus.getCommandDelaySelectMenu(guildId, instance.generalSettings.commandDelay)],
        files: [new Discord.AttachmentBuilder(
            Path.join(__dirname, '..', 'resources/images/settings_logo.png'))]
    });

    await client.messageSend(channel, {
        embeds: [DiscordEmbeds.getEmbed({
            color: Constants.COLOR_SETTINGS,
            title: client.intlGet(guildId, 'shouldSmartAlarmsNotifyInGameSetting'),
            thumbnail: `attachment://settings_logo.png`,
        })],
        components: [DiscordButtons.getSmartAlarmNotifyInGameButton(guildId,
            instance.generalSettings.smartAlarmNotifyInGame)],
        files: [new Discord.AttachmentBuilder(
            Path.join(__dirname, '..', 'resources/images/settings_logo.png'))]
    });

    await client.messageSend(channel, {
        embeds: [DiscordEmbeds.getEmbed({
            color: Constants.COLOR_SETTINGS,
            title: client.intlGet(guildId, 'shouldSmartSwitchNotifyInGameWhenChangedFromDiscord'),
            thumbnail: `attachment://settings_logo.png`,
        })],
        components: [DiscordButtons.getSmartSwitchNotifyInGameWhenChangedFromDiscordButton(guildId,
            instance.generalSettings.smartSwitchNotifyInGameWhenChangedFromDiscord)],
        files: [new Discord.AttachmentBuilder(
            Path.join(__dirname, '..', 'resources/images/settings_logo.png'))]
    });

    await client.messageSend(channel, {
        embeds: [DiscordEmbeds.getEmbed({
            color: Constants.COLOR_SETTINGS,
            title: client.intlGet(guildId, 'shouldLeaderCommandEnabledSetting'),
            thumbnail: `attachment://settings_logo.png`,
        })],
        components: [DiscordButtons.getLeaderCommandEnabledButton(guildId,
            instance.generalSettings.leaderCommandEnabled)],
        files: [new Discord.AttachmentBuilder(
            Path.join(__dirname, '..', 'resources/images/settings_logo.png'))]
    });

    await client.messageSend(channel, {
        embeds: [DiscordEmbeds.getEmbed({
            color: Constants.COLOR_SETTINGS,
            title: client.intlGet(guildId, 'shouldLeaderCommandOnlyForPairedSetting'),
            thumbnail: `attachment://settings_logo.png`,
        })],
        components: [DiscordButtons.getLeaderCommandOnlyForPairedButton(guildId,
            instance.generalSettings.leaderCommandOnlyForPaired)],
        files: [new Discord.AttachmentBuilder(
            Path.join(__dirname, '..', 'resources/images/settings_logo.png'))]
    });

    await client.messageSend(channel, {
        embeds: [DiscordEmbeds.getEmbed({
            color: Constants.COLOR_SETTINGS,
            title: client.intlGet(guildId, 'mapWipeDetectedNotifySetting', { group: '@everyone' }),
            thumbnail: `attachment://settings_logo.png`
        })],
        components: [DiscordButtons.getMapWipeNotifyEveryoneButton(instance.generalSettings.mapWipeNotifyEveryone)],
        files: [new Discord.AttachmentBuilder(
            Path.join(__dirname, '..', 'resources/images/settings_logo.png'))]
    });

    await client.messageSend(channel, {
        embeds: [DiscordEmbeds.getEmbed({
            color: Constants.COLOR_SETTINGS,
            title: client.intlGet(guildId, 'itemAvailableNotifyInGameSetting'),
            thumbnail: `attachment://settings_logo.png`
        })],
        components: [DiscordButtons.getItemAvailableNotifyInGameButton(guildId,
            instance.generalSettings.itemAvailableInVendingMachineNotifyInGame)],
        files: [new Discord.AttachmentBuilder(
            Path.join(__dirname, '..', 'resources/images/settings_logo.png'))]
    });

    await client.messageSend(channel, {
        embeds: [DiscordEmbeds.getEmbed({
            color: Constants.COLOR_SETTINGS,
            title: client.intlGet(guildId, 'displayInformationBattlemetricsAllOnlinePlayers'),
            thumbnail: `attachment://settings_logo.png`
        })],
        components: [DiscordButtons.getDisplayInformationBattlemetricsAllOnlinePlayersButton(guildId,
            instance.generalSettings.displayInformationBattlemetricsAllOnlinePlayers)],
        files: [new Discord.AttachmentBuilder(
            Path.join(__dirname, '..', 'resources/images/settings_logo.png'))]
    });

    await client.messageSend(channel, {
        embeds: [DiscordEmbeds.getEmbed({
            color: Constants.COLOR_SETTINGS,
            title: client.intlGet(guildId, 'displayInformationEventInformation'),
            thumbnail: `attachment://settings_logo.png`
        })],
        components: [DiscordButtons.getDisplayInformationEventInformationButton(guildId,
            instance.generalSettings.displayInformationEventInformation)],
        files: [new Discord.AttachmentBuilder(
            Path.join(__dirname, '..', 'resources/images/settings_logo.png'))]
    });

    await client.messageSend(channel, {
        embeds: [DiscordEmbeds.getEmbed({
            color: Constants.COLOR_SETTINGS,
            title: client.intlGet(guildId, 'displayInformationMonumentInformation'),
            thumbnail: `attachment://settings_logo.png`
        })],
        components: [DiscordButtons.getDisplayInformationMonumentInformationButton(guildId,
            instance.generalSettings.displayInformationMonumentInformation)],
        files: [new Discord.AttachmentBuilder(
            Path.join(__dirname, '..', 'resources/images/settings_logo.png'))]
    });

    await client.messageSend(channel, {
        embeds: [DiscordEmbeds.getEmbed({
            color: Constants.COLOR_SETTINGS,
            title: client.intlGet(guildId, 'serverLogLevelSetting'),
            thumbnail: `attachment://settings_logo.png`,
            fields: [
                {
                    name: client.intlGet(guildId, 'noteCap'),
                    value: client.intlGet(guildId, 'serverLogLevelNote'),
                    inline: true
                }]
        })],
        components: [DiscordSelectMenus.getServerLogLevelSelectMenu(guildId,
            instance.generalSettings.serverLogLevel)],
        files: [new Discord.AttachmentBuilder(
            Path.join(__dirname, '..', 'resources/images/settings_logo.png'))]
    });

    await client.messageSend(channel, {
        embeds: [DiscordEmbeds.getEmbed({
            color: Constants.COLOR_SETTINGS,
            title: client.intlGet(guildId, 'cameraWatchSetting'),
            thumbnail: `attachment://settings_logo.png`,
            fields: [
                {
                    name: client.intlGet(guildId, 'noteCap'),
                    value: client.intlGet(guildId, 'cameraWatchNote'),
                    inline: true
                }]
        })],
        components: [DiscordButtons.getCameraWatchButton(guildId, instance.generalSettings.cameraWatchEnabled)],
        files: [new Discord.AttachmentBuilder(
            Path.join(__dirname, '..', 'resources/images/settings_logo.png'))]
    });

    await client.messageSend(channel, {
        embeds: [DiscordEmbeds.getEmbed({
            color: Constants.COLOR_SETTINGS,
            title: client.intlGet(guildId, 'cameraWatchIntervalSetting'),
            thumbnail: `attachment://settings_logo.png`,
            fields: [
                {
                    name: client.intlGet(guildId, 'noteCap'),
                    value: client.intlGet(guildId, 'cameraWatchIntervalNote'),
                    inline: true
                }]
        })],
        components: [DiscordSelectMenus.getCameraWatchIntervalSelectMenu(guildId,
            instance.generalSettings.cameraWatchIntervalSeconds)],
        files: [new Discord.AttachmentBuilder(
            Path.join(__dirname, '..', 'resources/images/settings_logo.png'))]
    });

    await client.messageSend(channel, {
        embeds: [DiscordEmbeds.getEmbed({
            color: Constants.COLOR_SETTINGS,
            title: client.intlGet(guildId, 'cameraWatchReportTeamSetting'),
            thumbnail: `attachment://settings_logo.png`,
            fields: [
                {
                    name: client.intlGet(guildId, 'noteCap'),
                    value: client.intlGet(guildId, 'cameraWatchReportTeamNote'),
                    inline: true
                }]
        })],
        components: [DiscordButtons.getCameraWatchReportTeamButton(guildId,
            instance.generalSettings.cameraWatchReportTeam)],
        files: [new Discord.AttachmentBuilder(
            Path.join(__dirname, '..', 'resources/images/settings_logo.png'))]
    });

    await client.messageSend(channel, {
        embeds: [DiscordEmbeds.getEmbed({
            color: Constants.COLOR_SETTINGS,
            title: client.intlGet(guildId, 'subscribeToChangesBattlemetrics'),
            thumbnail: `attachment://settings_logo.png`
        })],
        components: DiscordButtons.getSubscribeToChangesBattlemetricsButtons(guildId),
        files: [new Discord.AttachmentBuilder(
            Path.join(__dirname, '..', 'resources/images/settings_logo.png'))]
    });
}

async function setupNotificationSettings(client, guildId, channel) {
    const instance = client.getInstance(guildId);

    /* No event the Rust+ API still reports: no section (not even its header picture). */
    if (Object.keys(client.readNotificationSettingsTemplate()).length === 0) return;

    await client.messageSend(channel, {
        files: [new Discord.AttachmentBuilder(
            Path.join(__dirname, '..',
                `resources/images/settings/notification_settings_logo_${instance.generalSettings.language}.png`))]
    });

    const notificationSettings = client.readNotificationSettingsTemplate();

    /*
        The template defines the supported settings, its order is also used for the settings channel. Entries
        that are not part of the template are leftovers of older versions and have no translation.
    */
    for (const setting of Object.keys(notificationSettings)) {
        const notificationSetting = instance.notificationSettings[setting];
        if (!notificationSetting) continue;

        await client.messageSend(channel, {
            embeds: [DiscordEmbeds.getEmbed({
                color: Constants.COLOR_SETTINGS,
                title: client.intlGet(guildId, setting),
                thumbnail: `attachment://${notificationSetting.image}`
            })],
            components: [
                DiscordButtons.getNotificationButtons(
                    guildId, setting,
                    notificationSetting.discord,
                    notificationSetting.inGame,
                    notificationSetting.voice)],
            files: [
                new Discord.AttachmentBuilder(
                    Path.join(__dirname, '..',
                        `resources/images/events/${notificationSetting.image}`))]
        });
    }
}

/*
    Settings are only recreated on /reset settings (or on the very first run of the bot in a guild), so a setting
    that was added by a newer version has to be added here when it is missing in the settings Channel. It also
    replaces the message when its text changed (bot update or language change).
*/
async function ensureInGameChatChannelSetting(client, guild, channel) {
    const instance = client.getInstance(guild.id);

    try {
        const messages = await channel.messages.fetch({ limit: 100 });
        const message = messages.find((message) => message.components.some((row) =>
            row.components.some((component) => component.customId === 'InGameChatChannel')));

        if (message) {
            if (message.embeds.length !== 0 &&
                message.embeds[0].title === client.intlGet(guild.id, 'inGameChatChannelSetting')) {
                return;
            }

            await message.delete().catch(() => undefined);
        }

        await client.messageSend(channel, {
            embeds: [DiscordEmbeds.getEmbed({
                color: Constants.COLOR_SETTINGS,
                title: client.intlGet(guild.id, 'inGameChatChannelSetting'),
                thumbnail: `attachment://settings_logo.png`,
                fields: [
                    {
                        name: client.intlGet(guild.id, 'noteCap'),
                        value: client.intlGet(guild.id, 'inGameChatChannelNote'),
                        inline: true
                    }]
            })],
            components: [DiscordSelectMenus.getInGameChatChannelSelectMenu(guild.id,
                instance.generalSettings.inGameChatChannel)],
            files: [new Discord.AttachmentBuilder(
                Path.join(__dirname, '..', 'resources/images/settings_logo.png'))]
        });
    }
    catch (e) {
        client.log(client.intlGet(null, 'errorCap'),
            `Could not add the In-Game Chat Channel setting: ${e}. Use /reset settings instead.`, 'warn');
    }
}

/*
    The server-log level was added after the settings channel was introduced, so it is added here when it is
    missing (same pattern as ensureInGameChatChannelSetting).
*/
async function ensureServerLogLevelSetting(client, guild, channel) {
    const instance = client.getInstance(guild.id);

    try {
        const messages = await channel.messages.fetch({ limit: 100 });
        const message = messages.find((message) => message.components.some((row) =>
            row.components.some((component) => component.customId === 'ServerLogLevel')));

        if (message) {
            if (message.embeds.length !== 0 &&
                message.embeds[0].title === client.intlGet(guild.id, 'serverLogLevelSetting')) {
                return;
            }

            await message.delete().catch(() => undefined);
        }

        await client.messageSend(channel, {
            embeds: [DiscordEmbeds.getEmbed({
                color: Constants.COLOR_SETTINGS,
                title: client.intlGet(guild.id, 'serverLogLevelSetting'),
                thumbnail: `attachment://settings_logo.png`,
                fields: [
                    {
                        name: client.intlGet(guild.id, 'noteCap'),
                        value: client.intlGet(guild.id, 'serverLogLevelNote'),
                        inline: true
                    }]
            })],
            components: [DiscordSelectMenus.getServerLogLevelSelectMenu(guild.id,
                instance.generalSettings.serverLogLevel)],
            files: [new Discord.AttachmentBuilder(
                Path.join(__dirname, '..', 'resources/images/settings_logo.png'))]
        });
    }
    catch (e) {
        client.log(client.intlGet(null, 'errorCap'),
            `Could not add the Server Log Level setting: ${e}. Use /reset settings instead.`, 'warn');
    }
}

/*
    Same as ensureInGameChatChannelSetting but for the information channel display toggles that were added
    after the settings channel was originally created.
*/
async function ensureInformationDisplaySettings(client, guild, channel) {
    const instance = client.getInstance(guild.id);

    const settings = [
        {
            customId: 'DisplayInformationEventInformation',
            titleId: 'displayInformationEventInformation',
            enabled: instance.generalSettings.displayInformationEventInformation,
            getButton: DiscordButtons.getDisplayInformationEventInformationButton
        },
        {
            customId: 'DisplayInformationMonumentInformation',
            titleId: 'displayInformationMonumentInformation',
            enabled: instance.generalSettings.displayInformationMonumentInformation,
            getButton: DiscordButtons.getDisplayInformationMonumentInformationButton
        }
    ];

    try {
        const messages = await channel.messages.fetch({ limit: 100 });

        for (const setting of settings) {
            const message = messages.find((message) => message.components.some((row) =>
                row.components.some((component) => component.customId === setting.customId)));

            if (message) {
                if (message.embeds.length !== 0 &&
                    message.embeds[0].title === client.intlGet(guild.id, setting.titleId)) {
                    continue;
                }

                await message.delete().catch(() => undefined);
            }

            await client.messageSend(channel, {
                embeds: [DiscordEmbeds.getEmbed({
                    color: Constants.COLOR_SETTINGS,
                    title: client.intlGet(guild.id, setting.titleId),
                    thumbnail: `attachment://settings_logo.png`
                })],
                components: [setting.getButton(guild.id, setting.enabled)],
                files: [new Discord.AttachmentBuilder(
                    Path.join(__dirname, '..', 'resources/images/settings_logo.png'))]
            });
        }
    }
    catch (e) {
        client.log(client.intlGet(null, 'errorCap'),
            `Could not add the information channel settings: ${e}. Use /reset settings instead.`, 'warn');
    }
}

/*
    Same as ensureInGameChatChannelSetting but for the camera watch that was added after the settings channel was
    originally created: two messages, the on/off button and the interval.
*/
async function ensureCameraWatchSettings(client, guild, channel) {
    const instance = client.getInstance(guild.id);

    const settings = [
        {
            customId: 'CameraWatch',
            titleId: 'cameraWatchSetting',
            noteId: 'cameraWatchNote',
            getComponent: () => DiscordButtons.getCameraWatchButton(guild.id,
                instance.generalSettings.cameraWatchEnabled)
        },
        {
            customId: 'CameraWatchInterval',
            titleId: 'cameraWatchIntervalSetting',
            noteId: 'cameraWatchIntervalNote',
            getComponent: () => DiscordSelectMenus.getCameraWatchIntervalSelectMenu(guild.id,
                instance.generalSettings.cameraWatchIntervalSeconds)
        },
        {
            customId: 'CameraWatchReportTeam',
            titleId: 'cameraWatchReportTeamSetting',
            noteId: 'cameraWatchReportTeamNote',
            getComponent: () => DiscordButtons.getCameraWatchReportTeamButton(guild.id,
                instance.generalSettings.cameraWatchReportTeam)
        }
    ];

    try {
        const messages = await channel.messages.fetch({ limit: 100 });

        for (const setting of settings) {
            const message = messages.find((message) => message.components.some((row) =>
                row.components.some((component) => component.customId === setting.customId)));

            if (message) {
                if (message.embeds.length !== 0 &&
                    message.embeds[0].title === client.intlGet(guild.id, setting.titleId)) {
                    continue;
                }

                await message.delete().catch(() => undefined);
            }

            await client.messageSend(channel, {
                embeds: [DiscordEmbeds.getEmbed({
                    color: Constants.COLOR_SETTINGS,
                    title: client.intlGet(guild.id, setting.titleId),
                    thumbnail: `attachment://settings_logo.png`,
                    fields: [
                        {
                            name: client.intlGet(guild.id, 'noteCap'),
                            value: client.intlGet(guild.id, setting.noteId),
                            inline: true
                        }]
                })],
                components: [setting.getComponent()],
                files: [new Discord.AttachmentBuilder(
                    Path.join(__dirname, '..', 'resources/images/settings_logo.png'))]
            });
        }
    }
    catch (e) {
        client.log(client.intlGet(null, 'errorCap'),
            `Could not add the camera watch settings: ${e}. Use /reset settings instead.`, 'warn');
    }
}

/*
    Notification settings that were removed from the template (events the Rust+ API no longer reports: cargo ship,
    patrol helicopter, chinook, oil rig crates, vending machines, deep sea, traveling vendor) still have their message in
    a settings channel that was created before. Those messages go - and the header picture of the section once no
    setting is left; /reset settings is not needed.
*/
async function removeRetiredNotificationSettings(client, guild, channel) {
    const supported = client.readNotificationSettingsTemplate();

    try {
        const messages = await channel.messages.fetch({ limit: 100 });

        for (const message of messages.values()) {
            const setting = message.components.flatMap((row) => row.components)
                .map((component) => component.customId || '')
                .filter((id) => id.startsWith('DiscordNotification'))
                .map((id) => {
                    try {
                        return JSON.parse(id.replace('DiscordNotification', '')).setting;
                    }
                    catch (e) {
                        return null;
                    }
                })[0];

            if (setting && !supported.hasOwnProperty(setting)) {
                await message.delete().catch(() => undefined);
                continue;
            }

            /* The header picture of the section goes when no setting is left. */
            const header = message.components.length === 0 && message.attachments.size !== 0 &&
                [...message.attachments.values()].every((a) => `${a.name}`.startsWith('notification_settings_logo'));
            if (header && Object.keys(supported).length === 0) await message.delete().catch(() => undefined);
        }
    }
    catch (e) {
        client.log(client.intlGet(null, 'warningCap'), `Could not remove the retired notification settings: ${e}`,
            'warn');
    }
}

/*
    The settings of the alarms, the upkeep warning and the time zone (util/guildSettings.js): added to the settings
    channel when they are missing, like the camera watch. Until a value is chosen the environment applies.
*/
async function ensureAlarmAndTimeSettings(client, guild, channel) {
    const settings = [
        {
            customId: 'AlarmCooldown', titleId: 'alarmCooldownSetting', noteId: 'alarmCooldownNote',
            getComponent: () => DiscordSelectMenus.getAlarmCooldownSelectMenu(guild.id,
                GuildSettings.alarmCooldownSeconds(guild.id))
        },
        {
            customId: 'RaidMode', titleId: 'raidModeSetting', noteId: 'raidModeNote',
            getComponent: () => DiscordButtons.getRaidModeButton(guild.id, GuildSettings.raidModeEnabled(guild.id))
        },
        {
            customId: 'RaidQuiet', titleId: 'raidQuietSetting', noteId: 'raidQuietNote',
            getComponent: () => DiscordSelectMenus.getRaidQuietSelectMenu(guild.id,
                GuildSettings.raidQuietMinutes(guild.id))
        },
        {
            customId: 'AlarmEscalation', titleId: 'alarmEscalationSetting', noteId: 'alarmEscalationNote',
            getComponent: () => DiscordButtons.getAlarmEscalationButton(guild.id,
                GuildSettings.alarmEscalationEnabled(guild.id))
        },
        {
            customId: 'UpkeepWarning', titleId: 'upkeepWarningSetting', noteId: 'upkeepWarningNote',
            getComponent: () => DiscordSelectMenus.getUpkeepWarningSelectMenu(guild.id,
                GuildSettings.upkeepWarningHours(guild.id))
        },
        {
            customId: 'TimeZone', titleId: 'timeZoneSetting', noteId: 'timeZoneNote',
            getComponent: () => DiscordSelectMenus.getTimeZoneSelectMenu(guild.id, GuildSettings.timeZone(guild.id))
        }
    ];

    try {
        const messages = await channel.messages.fetch({ limit: 100 });

        /* Once one setting is posted anew (missing, or another language) the ones after it are posted anew too, so
           a setting added in an update sits in its place and not at the end of the channel. */
        let repostRest = false;

        for (const setting of settings) {
            const message = messages.find((message) => message.components.some((row) =>
                row.components.some((component) => component.customId === setting.customId)));

            if (message) {
                if (!repostRest && message.embeds.length !== 0 &&
                    message.embeds[0].title === client.intlGet(guild.id, setting.titleId)) {
                    continue;
                }

                await message.delete().catch(() => undefined);
            }

            repostRest = true;

            await client.messageSend(channel, {
                embeds: [DiscordEmbeds.getEmbed({
                    color: Constants.COLOR_SETTINGS,
                    title: client.intlGet(guild.id, setting.titleId),
                    thumbnail: `attachment://settings_logo.png`,
                    fields: [
                        {
                            name: client.intlGet(guild.id, 'noteCap'),
                            value: client.intlGet(guild.id, setting.noteId),
                            inline: true
                        }]
                })],
                components: [setting.getComponent()],
                files: [new Discord.AttachmentBuilder(
                    Path.join(__dirname, '..', 'resources/images/settings_logo.png'))]
            });
        }
    }
    catch (e) {
        client.log(client.intlGet(null, 'errorCap'),
            `Could not add the alarm and time settings: ${e}. Use /reset settings instead.`, 'warn');
    }
}

/*
    A section can be disabled while the bot is not connected to a server. In that case the periodic information
    handler never runs, so remove the message here on startup instead.
*/
async function removeDisabledInformationMessages(client, guild) {
    const instance = client.getInstance(guild.id);

    if (!instance.generalSettings.displayInformationEventInformation || !MapEvents.enabled()) {
        await DiscordMessages.deleteInformationMessage(guild.id, 'event');
    }

    if (!instance.generalSettings.displayInformationMonumentInformation) {
        await DiscordMessages.deleteInformationMessage(guild.id, 'monument');
    }
}