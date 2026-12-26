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

const BattlemetricsInformationHandler = require('./battlemetricsInformationHandler.js');
const CustomIds = require('../util/customIds.js');
const DiscordMessages = require('../discordTools/discordMessages.js');
const DiscordTools = require('../discordTools/discordTools.js');
const CredentialsLoginHandler = require('./credentialsLoginHandler.js');
const RemoveServerDevices = require('../discordTools/RemoveServerDevices.js');
const SmartSwitchGroupHandler = require('./smartSwitchGroupHandler.js');
const SwitchTimeouts = require('../util/switchTimeouts.js');
const DiscordButtons = require('../discordTools/discordButtons.js');
const DiscordEmbeds = require('../discordTools/discordEmbeds.js');
const DiscordModals = require('../discordTools/discordModals.js');
const RustPlusSync = require('../util/rustplusSync.js');
const RustPlusMode = require('../util/rustplusMode.js');
const GuildSettings = require('../util/guildSettings.js');
const UnreachableDevices = require('../util/unreachableDevices.js');
const WipeHelper = require('./wipeHelper.js');

/* Notification buttons share one handler: the customId prefix selects which channel flag is toggled.
   Adding a channel means adding one entry here, not another copy of the toggle block. */
const NOTIFICATION_BUTTON_PREFIXES = {
    DiscordNotification: 'discord',
    InGameNotification: 'inGame',
    VoiceNotification: 'voice',
};

/* Guilds whose ServerConnect click is still running (one connection per guild). */
const serverConnectInFlight = new Set();

module.exports = async (client, interaction) => {
    const instance = client.getInstance(interaction.guildId);
    const guildId = interaction.guildId;
    const rustplus = client.rustplusInstances[guildId];

    const verifyId = Math.floor(100000 + Math.random() * 900000);
    client.logInteraction(interaction, verifyId, 'userButton');

    if (!client.isAllowedUser(interaction)) {
        client.log(client.intlGet(null, 'infoCap'), client.intlGet(null, 'userPartOfBlacklist', {
            id: `${verifyId}`,
            user: `${interaction.user.username} (${interaction.user.id})`
        }));
        /* Acknowledged, or Discord shows the user "This interaction failed" after 3 s. */
        await client.interactionDeferUpdate(interaction);
        return;
    }

    /* A login button of an older message must not start any Rust+ communication while it is disabled. */
    if (RustPlusMode.isDisabled() && interaction.customId.startsWith('CredentialsLogin')) {
        const str = client.intlGet(guildId, 'rustplusDisabled');
        await client.interactionReply(interaction, DiscordEmbeds.getActionInfoEmbed(1, str));
        client.log(client.intlGet(null, 'warningCap'), str);
        return;
    }

    const notificationPrefix = Object.keys(NOTIFICATION_BUTTON_PREFIXES)
        .find(prefix => interaction.customId.startsWith(prefix));

    if (notificationPrefix) {
        const field = NOTIFICATION_BUTTON_PREFIXES[notificationPrefix];
        const ids = JSON.parse(interaction.customId.replace(notificationPrefix, ''));
        const setting = instance.notificationSettings[ids.setting];

        /* A retired setting whose message was not removed yet. */
        if (!setting) {
            await interaction.message.delete().catch(() => undefined);
            return;
        }

        setting[field] = !setting[field];
        client.setInstance(guildId, instance);

        if (rustplus) rustplus.notificationSettings[ids.setting][field] = setting[field];

        client.log(client.intlGet(null, 'infoCap'), client.intlGet(null, 'buttonValueChange', {
            id: `${verifyId}`,
            value: `${setting[field]}`
        }));

        await client.interactionUpdate(interaction, {
            components: [DiscordButtons.getNotificationButtons(
                guildId, ids.setting, setting.discord, setting.inGame, setting.voice)]
        });
    }
    else if (interaction.customId === 'CredentialsLoginQr') {
        await interaction.deferReply({ flags: Discord.MessageFlags.Ephemeral });
        await CredentialsLoginHandler.startQr(client, interaction);
    }
    else if (interaction.customId === 'CredentialsLoginToken') {
        await interaction.showModal(DiscordModals.getCredentialsLoginTokenModal(guildId));
    }
    else if (interaction.customId === 'CredentialsLoginPassword') {
        await interaction.showModal(DiscordModals.getCredentialsLoginModal(guildId));
    }
    else if (interaction.customId === 'CredentialsLoginCode') {
        await interaction.showModal(DiscordModals.getCredentialsLoginCodeModal(guildId));
    }
    else if (interaction.customId === 'CredentialsLoginDone') {
        await interaction.deferReply({ flags: Discord.MessageFlags.Ephemeral });
        await CredentialsLoginHandler.confirm(client, interaction);
    }
    else if (interaction.customId === 'AllowInGameCommands') {
        instance.generalSettings.inGameCommandsEnabled = !instance.generalSettings.inGameCommandsEnabled;
        client.setInstance(guildId, instance);

        if (rustplus) rustplus.generalSettings.inGameCommandsEnabled = instance.generalSettings.inGameCommandsEnabled;

        client.log(client.intlGet(null, 'infoCap'), client.intlGet(null, 'buttonValueChange', {
            id: `${verifyId}`,
            value: `${instance.generalSettings.inGameCommandsEnabled}`
        }));

        await client.interactionUpdate(interaction, {
            components: [DiscordButtons.getInGameCommandsEnabledButton(guildId,
                instance.generalSettings.inGameCommandsEnabled)]
        });
    }
    else if (interaction.customId === 'BotMutedInGame') {
        instance.generalSettings.muteInGameBotMessages = !instance.generalSettings.muteInGameBotMessages;
        client.setInstance(guildId, instance);

        if (rustplus) rustplus.generalSettings.muteInGameBotMessages = instance.generalSettings.muteInGameBotMessages;

        client.log(client.intlGet(null, 'infoCap'), client.intlGet(null, 'buttonValueChange', {
            id: `${verifyId}`,
            value: `${instance.generalSettings.muteInGameBotMessages}`
        }));

        await client.interactionUpdate(interaction, {
            components: [DiscordButtons.getBotMutedInGameButton(guildId,
                instance.generalSettings.muteInGameBotMessages)]
        });
    }
    else if (interaction.customId === 'InGameTeammateConnection') {
        instance.generalSettings.connectionNotify = !instance.generalSettings.connectionNotify;
        client.setInstance(guildId, instance);

        if (rustplus) rustplus.generalSettings.connectionNotify = instance.generalSettings.connectionNotify;

        client.log(client.intlGet(null, 'infoCap'), client.intlGet(null, 'buttonValueChange', {
            id: `${verifyId}`,
            value: `${instance.generalSettings.connectionNotify}`
        }));

        await client.interactionUpdate(interaction, {
            components: [DiscordButtons.getInGameTeammateNotificationsButtons(guildId)]
        });
    }
    else if (interaction.customId === 'InGameTeammateAfk') {
        instance.generalSettings.afkNotify = !instance.generalSettings.afkNotify;
        client.setInstance(guildId, instance);

        if (rustplus) rustplus.generalSettings.afkNotify = instance.generalSettings.afkNotify;

        client.log(client.intlGet(null, 'infoCap'), client.intlGet(null, 'buttonValueChange', {
            id: `${verifyId}`,
            value: `${instance.generalSettings.afkNotify}`
        }));

        await client.interactionUpdate(interaction, {
            components: [DiscordButtons.getInGameTeammateNotificationsButtons(guildId)]
        });
    }
    else if (interaction.customId === 'InGameTeammateDeath') {
        instance.generalSettings.deathNotify = !instance.generalSettings.deathNotify;
        client.setInstance(guildId, instance);

        if (rustplus) rustplus.generalSettings.deathNotify = instance.generalSettings.deathNotify;

        client.log(client.intlGet(null, 'infoCap'), client.intlGet(null, 'buttonValueChange', {
            id: `${verifyId}`,
            value: `${instance.generalSettings.deathNotify}`
        }));

        await client.interactionUpdate(interaction, {
            components: [DiscordButtons.getInGameTeammateNotificationsButtons(guildId)]
        });
    }
    else if (interaction.customId === 'InGameTeammateDeathDm') {
        instance.generalSettings.deathNotifyDm = !instance.generalSettings.deathNotifyDm;
        client.setInstance(guildId, instance);

        if (rustplus) rustplus.generalSettings.deathNotifyDm = instance.generalSettings.deathNotifyDm;

        client.log(client.intlGet(null, 'infoCap'), client.intlGet(null, 'buttonValueChange', {
            id: `${verifyId}`,
            value: `${instance.generalSettings.deathNotifyDm}`
        }));

        await client.interactionUpdate(interaction, {
            components: [DiscordButtons.getInGameTeammateNotificationsButtons(guildId)]
        });
    }
    else if (interaction.customId === 'SmartAlarmNotifyInGame') {
        instance.generalSettings.smartAlarmNotifyInGame = !instance.generalSettings.smartAlarmNotifyInGame;
        client.setInstance(guildId, instance);

        if (rustplus) rustplus.generalSettings.smartAlarmNotifyInGame =
            instance.generalSettings.smartAlarmNotifyInGame;

        client.log(client.intlGet(null, 'infoCap'), client.intlGet(null, 'buttonValueChange', {
            id: `${verifyId}`,
            value: `${instance.generalSettings.smartAlarmNotifyInGame}`
        }));

        await client.interactionUpdate(interaction, {
            components: [DiscordButtons.getSmartAlarmNotifyInGameButton(
                guildId,
                instance.generalSettings.smartAlarmNotifyInGame)]
        });
    }
    else if (interaction.customId === 'SmartSwitchNotifyInGameWhenChangedFromDiscord') {
        instance.generalSettings.smartSwitchNotifyInGameWhenChangedFromDiscord =
            !instance.generalSettings.smartSwitchNotifyInGameWhenChangedFromDiscord;
        client.setInstance(guildId, instance);

        if (rustplus) rustplus.generalSettings.smartSwitchNotifyInGameWhenChangedFromDiscord =
            instance.generalSettings.smartSwitchNotifyInGameWhenChangedFromDiscord;

        client.log(client.intlGet(null, 'infoCap'), client.intlGet(null, 'buttonValueChange', {
            id: `${verifyId}`,
            value: `${instance.generalSettings.smartSwitchNotifyInGameWhenChangedFromDiscord}`
        }));

        await client.interactionUpdate(interaction, {
            components: [DiscordButtons.getSmartSwitchNotifyInGameWhenChangedFromDiscordButton(
                guildId,
                instance.generalSettings.smartSwitchNotifyInGameWhenChangedFromDiscord)]
        });
    }
    else if (interaction.customId === 'LeaderCommandEnabled') {
        instance.generalSettings.leaderCommandEnabled = !instance.generalSettings.leaderCommandEnabled;
        client.setInstance(guildId, instance);

        if (rustplus) rustplus.generalSettings.leaderCommandEnabled = instance.generalSettings.leaderCommandEnabled;

        client.log(client.intlGet(null, 'infoCap'), client.intlGet(null, 'buttonValueChange', {
            id: `${verifyId}`,
            value: `${instance.generalSettings.leaderCommandEnabled}`
        }));

        await client.interactionUpdate(interaction, {
            components: [DiscordButtons.getLeaderCommandEnabledButton(
                guildId,
                instance.generalSettings.leaderCommandEnabled)]
        });
    }
    else if (interaction.customId === 'LeaderCommandOnlyForPaired') {
        instance.generalSettings.leaderCommandOnlyForPaired = !instance.generalSettings.leaderCommandOnlyForPaired;
        client.setInstance(guildId, instance);

        if (rustplus) rustplus.generalSettings.leaderCommandOnlyForPaired =
            instance.generalSettings.leaderCommandOnlyForPaired;

        client.log(client.intlGet(null, 'infoCap'), client.intlGet(null, 'buttonValueChange', {
            id: `${verifyId}`,
            value: `${instance.generalSettings.leaderCommandOnlyForPaired}`
        }));

        await client.interactionUpdate(interaction, {
            components: [DiscordButtons.getLeaderCommandOnlyForPairedButton(
                guildId,
                instance.generalSettings.leaderCommandOnlyForPaired)]
        });
    }
    else if (interaction.customId === 'MapWipeNotifyEveryone') {
        instance.generalSettings.mapWipeNotifyEveryone = !instance.generalSettings.mapWipeNotifyEveryone;
        client.setInstance(guildId, instance);

        if (rustplus) rustplus.generalSettings.mapWipeNotifyEveryone =
            instance.generalSettings.mapWipeNotifyEveryone;

        client.log(client.intlGet(null, 'infoCap'), client.intlGet(null, 'buttonValueChange', {
            id: `${verifyId}`,
            value: `${instance.generalSettings.mapWipeNotifyEveryone}`
        }));

        await client.interactionUpdate(interaction, {
            components: [DiscordButtons.getMapWipeNotifyEveryoneButton(instance.generalSettings.mapWipeNotifyEveryone)]
        });
    }
    else if (interaction.customId === 'ItemAvailableNotifyInGame') {
        instance.generalSettings.itemAvailableInVendingMachineNotifyInGame =
            !instance.generalSettings.itemAvailableInVendingMachineNotifyInGame;
        client.setInstance(guildId, instance);

        if (rustplus) rustplus.generalSettings.itemAvailableInVendingMachineNotifyInGame =
            instance.generalSettings.itemAvailableInVendingMachineNotifyInGame;

        client.log(client.intlGet(null, 'infoCap'), client.intlGet(null, 'buttonValueChange', {
            id: `${verifyId}`,
            value: `${instance.generalSettings.itemAvailableInVendingMachineNotifyInGame}`
        }));

        await client.interactionUpdate(interaction, {
            components: [DiscordButtons.getItemAvailableNotifyInGameButton(guildId,
                instance.generalSettings.itemAvailableInVendingMachineNotifyInGame)]
        });
    }
    else if (interaction.customId === 'DisplayInformationBattlemetricsAllOnlinePlayers') {
        instance.generalSettings.displayInformationBattlemetricsAllOnlinePlayers =
            !instance.generalSettings.displayInformationBattlemetricsAllOnlinePlayers;
        client.setInstance(guildId, instance);

        if (rustplus) rustplus.generalSettings.displayInformationBattlemetricsAllOnlinePlayers =
            instance.generalSettings.displayInformationBattlemetricsAllOnlinePlayers;

        client.log(client.intlGet(null, 'infoCap'), client.intlGet(null, 'buttonValueChange', {
            id: `${verifyId}`,
            value: `${instance.generalSettings.displayInformationBattlemetricsAllOnlinePlayers}`
        }));

        await client.interactionUpdate(interaction, {
            components: [DiscordButtons.getDisplayInformationBattlemetricsAllOnlinePlayersButton(guildId,
                instance.generalSettings.displayInformationBattlemetricsAllOnlinePlayers)]
        });
    }
    else if (interaction.customId === 'DisplayInformationEventInformation') {
        instance.generalSettings.displayInformationEventInformation =
            !instance.generalSettings.displayInformationEventInformation;
        client.setInstance(guildId, instance);

        if (rustplus) rustplus.generalSettings.displayInformationEventInformation =
            instance.generalSettings.displayInformationEventInformation;

        client.log(client.intlGet(null, 'infoCap'), client.intlGet(null, 'buttonValueChange', {
            id: `${verifyId}`,
            value: `${instance.generalSettings.displayInformationEventInformation}`
        }));

        await client.interactionUpdate(interaction, {
            components: [DiscordButtons.getDisplayInformationEventInformationButton(guildId,
                instance.generalSettings.displayInformationEventInformation)]
        });

        if (instance.generalSettings.displayInformationEventInformation) {
            if (rustplus && rustplus.isOperational) {
                await DiscordMessages.sendUpdateEventInformationMessage(rustplus);
                await DiscordMessages.ensureInformationMessageOrder(rustplus);
            }
        }
        else {
            await DiscordMessages.deleteInformationMessage(guildId, 'event');
        }
    }
    else if (interaction.customId === 'DisplayInformationMonumentInformation') {
        instance.generalSettings.displayInformationMonumentInformation =
            !instance.generalSettings.displayInformationMonumentInformation;
        client.setInstance(guildId, instance);

        if (rustplus) rustplus.generalSettings.displayInformationMonumentInformation =
            instance.generalSettings.displayInformationMonumentInformation;

        client.log(client.intlGet(null, 'infoCap'), client.intlGet(null, 'buttonValueChange', {
            id: `${verifyId}`,
            value: `${instance.generalSettings.displayInformationMonumentInformation}`
        }));

        await client.interactionUpdate(interaction, {
            components: [DiscordButtons.getDisplayInformationMonumentInformationButton(guildId,
                instance.generalSettings.displayInformationMonumentInformation)]
        });

        if (instance.generalSettings.displayInformationMonumentInformation) {
            if (rustplus && rustplus.isOperational) {
                await DiscordMessages.sendUpdateMonumentInformationMessage(rustplus);
                await DiscordMessages.ensureInformationMessageOrder(rustplus);
            }
        }
        else {
            await DiscordMessages.deleteInformationMessage(guildId, 'monument');
        }
    }
    else if (interaction.customId === 'CameraWatch') {
        instance.generalSettings.cameraWatchEnabled = !instance.generalSettings.cameraWatchEnabled;
        client.setInstance(guildId, instance);

        if (rustplus) {
            rustplus.generalSettings.cameraWatchEnabled = instance.generalSettings.cameraWatchEnabled;

            /* A watch that is switched on checks right away instead of waiting for the next interval. */
            if (instance.generalSettings.cameraWatchEnabled) {
                rustplus.lastCameraWatchMs = 0;
                rustplus.cameraWatchPausedUntilMs = 0;
            }
        }

        client.log(client.intlGet(null, 'infoCap'), client.intlGet(null, 'buttonValueChange', {
            id: `${verifyId}`,
            value: `${instance.generalSettings.cameraWatchEnabled}`
        }));

        await client.interactionUpdate(interaction, {
            components: [DiscordButtons.getCameraWatchButton(guildId, instance.generalSettings.cameraWatchEnabled)]
        });
    }
    else if (interaction.customId === 'RaidMode') {
        instance.generalSettings.raidModeEnabled = !GuildSettings.raidModeEnabled(guildId);
        client.setInstance(guildId, instance);

        client.log(client.intlGet(null, 'infoCap'), client.intlGet(null, 'buttonValueChange', {
            id: `${verifyId}`,
            value: `${instance.generalSettings.raidModeEnabled}`
        }));

        await client.interactionUpdate(interaction, {
            components: [DiscordButtons.getRaidModeButton(guildId, instance.generalSettings.raidModeEnabled)]
        });
    }
    else if (interaction.customId === 'AlarmEscalation') {
        instance.generalSettings.alarmEscalationEnabled = !GuildSettings.alarmEscalationEnabled(guildId);
        client.setInstance(guildId, instance);

        client.log(client.intlGet(null, 'infoCap'), client.intlGet(null, 'buttonValueChange', {
            id: `${verifyId}`,
            value: `${instance.generalSettings.alarmEscalationEnabled}`
        }));

        await client.interactionUpdate(interaction, {
            components: [DiscordButtons.getAlarmEscalationButton(guildId, instance.generalSettings.alarmEscalationEnabled)]
        });
    }
    else if (interaction.customId === 'CameraWatchReportTeam') {
        instance.generalSettings.cameraWatchReportTeam = !instance.generalSettings.cameraWatchReportTeam;
        client.setInstance(guildId, instance);

        if (rustplus) rustplus.generalSettings.cameraWatchReportTeam =
            instance.generalSettings.cameraWatchReportTeam;

        client.log(client.intlGet(null, 'infoCap'), client.intlGet(null, 'buttonValueChange', {
            id: `${verifyId}`,
            value: `${instance.generalSettings.cameraWatchReportTeam}`
        }));

        await client.interactionUpdate(interaction, {
            components: [DiscordButtons.getCameraWatchReportTeamButton(guildId,
                instance.generalSettings.cameraWatchReportTeam)]
        });
    }
    else if (interaction.customId === 'BattlemetricsServerNameChanges') {
        instance.generalSettings.battlemetricsServerNameChanges =
            !instance.generalSettings.battlemetricsServerNameChanges;
        client.setInstance(guildId, instance);

        if (rustplus) rustplus.generalSettings.battlemetricsServerNameChanges =
            instance.generalSettings.battlemetricsServerNameChanges;

        client.log(client.intlGet(null, 'infoCap'), client.intlGet(null, 'buttonValueChange', {
            id: `${verifyId}`,
            value: `${instance.generalSettings.battlemetricsServerNameChanges}`
        }));

        await client.interactionUpdate(interaction, {
            components: DiscordButtons.getSubscribeToChangesBattlemetricsButtons(guildId)
        });
    }
    else if (interaction.customId === 'BattlemetricsTrackerNameChanges') {
        instance.generalSettings.battlemetricsTrackerNameChanges =
            !instance.generalSettings.battlemetricsTrackerNameChanges;
        client.setInstance(guildId, instance);

        if (rustplus) rustplus.generalSettings.battlemetricsTrackerNameChanges =
            instance.generalSettings.battlemetricsTrackerNameChanges;

        client.log(client.intlGet(null, 'infoCap'), client.intlGet(null, 'buttonValueChange', {
            id: `${verifyId}`,
            value: `${instance.generalSettings.battlemetricsTrackerNameChanges}`
        }));

        await client.interactionUpdate(interaction, {
            components: DiscordButtons.getSubscribeToChangesBattlemetricsButtons(guildId)
        });
    }
    else if (interaction.customId === 'BattlemetricsGlobalNameChanges') {
        instance.generalSettings.battlemetricsGlobalNameChanges =
            !instance.generalSettings.battlemetricsGlobalNameChanges;
        client.setInstance(guildId, instance);

        if (rustplus) rustplus.generalSettings.battlemetricsGlobalNameChanges =
            instance.generalSettings.battlemetricsGlobalNameChanges;

        client.log(client.intlGet(null, 'infoCap'), client.intlGet(null, 'buttonValueChange', {
            id: `${verifyId}`,
            value: `${instance.generalSettings.battlemetricsGlobalNameChanges}`
        }));

        await client.interactionUpdate(interaction, {
            components: DiscordButtons.getSubscribeToChangesBattlemetricsButtons(guildId)
        });
    }
    else if (interaction.customId === 'BattlemetricsGlobalLogin') {
        instance.generalSettings.battlemetricsGlobalLogin =
            !instance.generalSettings.battlemetricsGlobalLogin;
        client.setInstance(guildId, instance);

        if (rustplus) rustplus.generalSettings.battlemetricsGlobalLogin =
            instance.generalSettings.battlemetricsGlobalLogin;

        client.log(client.intlGet(null, 'infoCap'), client.intlGet(null, 'buttonValueChange', {
            id: `${verifyId}`,
            value: `${instance.generalSettings.battlemetricsGlobalLogin}`
        }));

        await client.interactionUpdate(interaction, {
            components: DiscordButtons.getSubscribeToChangesBattlemetricsButtons(guildId)
        });
    }
    else if (interaction.customId === 'BattlemetricsGlobalLogout') {
        instance.generalSettings.battlemetricsGlobalLogout =
            !instance.generalSettings.battlemetricsGlobalLogout;
        client.setInstance(guildId, instance);

        if (rustplus) rustplus.generalSettings.battlemetricsGlobalLogout =
            instance.generalSettings.battlemetricsGlobalLogout;

        client.log(client.intlGet(null, 'infoCap'), client.intlGet(null, 'buttonValueChange', {
            id: `${verifyId}`,
            value: `${instance.generalSettings.battlemetricsGlobalLogout}`
        }));

        await client.interactionUpdate(interaction, {
            components: DiscordButtons.getSubscribeToChangesBattlemetricsButtons(guildId)
        });
    }
    else if (interaction.customId.startsWith('ServerConnect')) {
        const ids = JSON.parse(interaction.customId.replace('ServerConnect', ''));
        const server = instance.serverList[ids.serverId];

        if (!server) {
            await interaction.message.delete();
            return;
        }

        /*
            Acknowledged first: removing the previous server's devices and rewriting its message can take longer
            than Discord's 3 s for the first answer (10062 Unknown interaction). The message is edited at the end.
        */
        await client.interactionDeferUpdate(interaction);

        /* A second click while the first one still runs would create a second live connection for the guild. */
        if (serverConnectInFlight.has(guildId)) return;
        serverConnectInFlight.add(guildId);

        try {
            client.resetRustplusVariables(guildId);

            if (instance.activeServer !== null) {
                /*
                    Only the devices of the connected server are listed, the messages of the previous server have to
                    go before the new one is connected. Its server message stays, it is only rewritten below.
                */
                if (instance.activeServer !== ids.serverId) {
                    await RemoveServerDevices(client, guildId, instance.activeServer);
                }

                await DiscordMessages.sendServerMessage(guildId, instance.activeServer, null);
            }

            instance.activeServer = ids.serverId;
            client.setInstance(guildId, instance);

            /*
                Disconnect the previous instance if any. Read again: the awaits above take a while, the instance
                captured at the start may have been replaced (reconnect, another connect) in the meantime.
            */
            const previousRustplus = client.rustplusInstances[guildId];
            if (previousRustplus) {
                previousRustplus.isDeleted = true;
                previousRustplus.disconnect();
            }

            /* Battlemetrics-only mode: activating a server only switches the overview, no connection is opened. */
            if (RustPlusMode.isDisabled()) {
                await DiscordMessages.sendServerMessage(guildId, ids.serverId, null, interaction);
                await BattlemetricsInformationHandler.refresh(client, guildId);
                return;
            }

            /* Create the rustplus instance */
            const newRustplus = client.createRustplusInstance(
                guildId, server.serverIp, server.appPort, server.steamId, server.playerToken);

            await DiscordMessages.sendServerMessage(guildId, ids.serverId, null, interaction);

            if (newRustplus) newRustplus.isNewConnection = true;
        }
        finally {
            serverConnectInFlight.delete(guildId);
        }
    }
    else if (interaction.customId.startsWith('ServerEdit')) {
        const ids = JSON.parse(interaction.customId.replace('ServerEdit', ''));
        const server = instance.serverList[ids.serverId];

        if (!server) {
            await interaction.message.delete();
            return;
        }

        const modal = DiscordModals.getServerEditModal(guildId, ids.serverId);
        await interaction.showModal(modal);
    }
    else if (interaction.customId.startsWith('DeleteUnreachableDevices')) {
        const ids = JSON.parse(interaction.customId.replace('DeleteUnreachableDevices', ''));
        const server = instance.serverList[ids.serverId];

        /* Deletes every unreachable device at once: at least as protected as the single-device delete buttons. */
        if (!client.hasAdminPrivileges(interaction)) {
            await client.interactionDeferUpdate(interaction);
            return;
        }

        if (!server) {
            await interaction.message.delete();
            return;
        }

        await client.interactionDeferUpdate(interaction);

        const groupsToUpdate = [];
        for (const [entityId, content] of Object.entries(server.switches)) {
            if (!content.reachable) {
                await DiscordTools.deleteMessageById(guildId, instance.channelId.switches, content.messageId);
                RustPlusSync.markDeviceDeleted(instance, server, entityId);
                delete server.switches[entityId];
                SwitchTimeouts.cancel(guildId, ids.serverId, entityId);

                /* As in SmartSwitchDelete: a group must not keep the id, its status command would read a gone switch. */
                for (const [groupId, groupContent] of Object.entries(server.switchGroups)) {
                    if (groupContent.switches.includes(`${entityId}`)) {
                        groupContent.switches = groupContent.switches.filter(e => e !== `${entityId}`);
                        if (!groupsToUpdate.includes(groupId)) groupsToUpdate.push(groupId);
                    }
                }
            }
        }

        client.setInstance(guildId, instance);
        for (const groupId of groupsToUpdate) {
            await DiscordMessages.sendSmartSwitchGroupMessage(guildId, ids.serverId, groupId);
        }

        for (const [entityId, content] of Object.entries(server.alarms)) {
            if (!content.reachable) {
                await DiscordTools.deleteMessageById(guildId, instance.channelId.alarms, content.messageId)
                RustPlusSync.markDeviceDeleted(instance, server, entityId);
                delete server.alarms[entityId];
            }
        }

        for (const [entityId, content] of Object.entries(server.storageMonitors)) {
            if (!content.reachable) {
                await DiscordTools.deleteMessageById(guildId, instance.channelId.storageMonitors, content.messageId)
                RustPlusSync.markDeviceDeleted(instance, server, entityId);
                delete server.storageMonitors[entityId];
            }
        }

        client.setInstance(guildId, instance);
    }
    else if (interaction.customId.startsWith('CustomTimersEdit')) {
        const ids = JSON.parse(interaction.customId.replace('CustomTimersEdit', ''));
        const server = instance.serverList[ids.serverId];

        if (!server) {
            await interaction.message.delete();
            return;
        }

        const modal = DiscordModals.getCustomTimersEditModal(guildId, ids.serverId);
        await interaction.showModal(modal);
    }
    else if (interaction.customId.startsWith('CreateTracker')) {
        const ids = JSON.parse(interaction.customId.replace('CreateTracker', ''));
        const server = instance.serverList[ids.serverId];

        if (!server) {
            await interaction.message.delete();
            return;
        }

        await client.interactionDeferUpdate(interaction);

        /* Find an available tracker id */
        const trackerId = client.findAvailableTrackerId(guildId);

        instance.trackers[trackerId] = {
            name: 'Tracker',
            serverId: ids.serverId,
            battlemetricsId: server.battlemetricsId,
            title: server.title,
            img: server.img,
            clanTag: '',
            everyone: false,
            inGame: true,
            players: [],
            messageId: null
        }
        client.setInstance(guildId, instance);

        await DiscordMessages.sendTrackerMessage(guildId, trackerId);
    }
    else if (interaction.customId.startsWith('CreateGroup')) {
        const ids = JSON.parse(interaction.customId.replace('CreateGroup', ''));
        const server = instance.serverList[ids.serverId];

        if (!server) {
            await interaction.message.delete();
            return;
        }

        await client.interactionDeferUpdate(interaction);

        const groupId = client.findAvailableGroupId(guildId, ids.serverId);

        server.switchGroups[groupId] = {
            name: 'Group',
            command: `${groupId}`,
            switches: [],
            image: 'smart_switch.png',
            messageId: null
        }
        client.setInstance(guildId, instance);

        client.log(client.intlGet(null, 'infoCap'), client.intlGet(null, 'buttonValueChange', {
            id: `${verifyId}`,
            value: `${groupId}`
        }));

        await DiscordMessages.sendSmartSwitchGroupMessage(guildId, ids.serverId, groupId);
    }
    else if (interaction.customId.startsWith('ServerDisconnect') ||
        interaction.customId.startsWith('ServerReconnecting')) {
        const ids = JSON.parse(interaction.customId.replace('ServerDisconnect', '')
            .replace('ServerReconnecting', ''));
        const server = instance.serverList[ids.serverId];

        if (!server) {
            await interaction.message.delete();
            return;
        }

        /* Acknowledged first: removing the devices below can take longer than Discord's 3 s for the first answer. */
        await client.interactionDeferUpdate(interaction);

        /*
            A stale Disconnect button of another server (its message was not rewritten) must not end the connection
            the guild has now: only the message is brought up to date, as ServerDelete does.
        */
        const isCurrent = ids.serverId === instance.activeServer || (rustplus && ids.serverId === rustplus.serverId);
        if (!isCurrent) {
            await DiscordMessages.sendServerMessage(guildId, ids.serverId, null, interaction);
            return;
        }

        instance.activeServer = null;
        client.setInstance(guildId, instance);

        client.resetRustplusVariables(guildId);

        if (rustplus) {
            rustplus.isDeleted = true;
            rustplus.disconnect();
            delete client.rustplusInstances[guildId];
        }

        /* A server that is not connected anymore has no devices to show. */
        await RemoveServerDevices(client, guildId, ids.serverId);

        await DiscordMessages.sendServerMessage(guildId, ids.serverId, null, interaction);

        if (RustPlusMode.isDisabled()) {
            await BattlemetricsInformationHandler.refresh(client, guildId);
        }
    }
    else if (interaction.customId.startsWith('ServerDelete')) {
        const ids = JSON.parse(interaction.customId.replace('ServerDelete', ''));
        const server = instance.serverList[ids.serverId];

        if (!client.hasAdminPrivileges(interaction)) {
            await client.interactionDeferUpdate(interaction);
            return;
        }

        if (!server) {
            await interaction.message.delete();
            return;
        }

        /* The click was never answered; clearing the device channels takes far longer than Discord's 3 s. */
        await client.interactionDeferUpdate(interaction);

        /* Only the server that is being deleted may end the connection, never another one of the guild. */
        if (rustplus && (ids.serverId === instance.activeServer || ids.serverId === rustplus.serverId)) {
            await DiscordTools.clearTextChannel(rustplus.guildId, instance.channelId.switches, 100);
            await DiscordTools.clearTextChannel(rustplus.guildId, instance.channelId.switchGroups, 100);
            await DiscordTools.clearTextChannel(rustplus.guildId, instance.channelId.storageMonitors, 100);

            client.resetRustplusVariables(guildId);

            rustplus.isDeleted = true;
            rustplus.disconnect();
            delete client.rustplusInstances[guildId];
        }
        else if (ids.serverId === instance.activeServer) {
            /* Between two connection attempts there is no instance, only the reconnect that waits. */
            client.resetRustplusVariables(guildId);
        }

        /*
            The active server must point at an existing entry even when the bot was not connected while deleting,
            otherwise every later request and the information channel update would fail silently.
        */
        if (ids.serverId === instance.activeServer) {
            instance.activeServer = null;
            client.setInstance(guildId, instance);
        }

        for (const [entityId, content] of Object.entries(server.alarms)) {
            await DiscordTools.deleteMessageById(guildId, instance.channelId.alarms, content.messageId);
        }

        await DiscordTools.deleteMessageById(guildId, instance.channelId.servers, server.messageId);

        /*
            The account of the Rust+ app stays paired with the server, so it has to be remembered that the server was
            removed here - otherwise the next refresh would adopt it again.
        */
        if (server.guid) {
            if (!instance.deletedServers) instance.deletedServers = {};
            instance.deletedServers[server.guid] = Date.now();
        }

        delete instance.serverList[ids.serverId];
        client.setInstance(guildId, instance);

        if (RustPlusMode.isDisabled()) {
            await BattlemetricsInformationHandler.refresh(client, guildId);
        }
    }
    else if (interaction.customId.startsWith('SmartSwitchOn') ||
        interaction.customId.startsWith('SmartSwitchOff')) {
        const ids = JSON.parse(interaction.customId.replace('SmartSwitchOn', '').replace('SmartSwitchOff', ''));
        const server = instance.serverList[ids.serverId];

        if (!server || (server && !server.switches.hasOwnProperty(ids.entityId))) {
            await interaction.message.delete();
            return;
        }

        if (!rustplus || (rustplus && (rustplus.serverId !== ids.serverId))) {
            await client.interactionDeferUpdate(interaction);
            return;
        }

        /*
            Acknowledged first: the Rust+ request and the in-game message can take longer than Discord's 3 s.
            The switch message is edited through the interaction at the end.
        */
        await client.interactionDeferUpdate(interaction);

        SwitchTimeouts.cancel(guildId, ids.serverId, ids.entityId);

        const active = (interaction.customId.startsWith('SmartSwitchOn')) ? true : false;
        const prevActive = server.switches[ids.entityId].active;
        server.switches[ids.entityId].active = active;
        client.setInstance(guildId, instance);

        rustplus.interactionSwitches.push(ids.entityId);

        const response = await rustplus.turnSmartSwitchAsync(ids.entityId, active);
        if (!(await rustplus.isResponseValid(response))) {
            /* Only not_found means the switch is gone, a timeout or a closed socket says nothing about it. */
            if (UnreachableDevices.isNotFound(response)) {
                if (server.switches[ids.entityId].reachable) {
                    await DiscordMessages.sendSmartSwitchNotFoundMessage(guildId, ids.serverId, ids.entityId);
                }
                server.switches[ids.entityId].reachable = false;
            }
            server.switches[ids.entityId].active = prevActive;
            client.setInstance(guildId, instance);

            rustplus.interactionSwitches = rustplus.interactionSwitches.filter(e => e !== ids.entityId);
        }
        else {
            server.switches[ids.entityId].reachable = true;
            client.setInstance(guildId, instance);
        }

        if (instance.generalSettings.smartSwitchNotifyInGameWhenChangedFromDiscord) {
            const user = interaction.user.username;
            const name = server.switches[ids.entityId].name;
            const status = active ? client.intlGet(guildId, 'onCap') : client.intlGet(guildId, 'offCap');
            const str = client.intlGet(guildId, 'userTurnedOnOffSmartSwitchFromDiscord', {
                user: user,
                name: name,
                status: status
            });

            await rustplus.sendInGameMessage(str);
        }

        client.log(client.intlGet(null, 'infoCap'), client.intlGet(null, 'buttonValueChange', {
            id: `${verifyId}`,
            value: `${active}`
        }));

        DiscordMessages.sendSmartSwitchMessage(guildId, ids.serverId, ids.entityId, interaction);
        SmartSwitchGroupHandler.updateSwitchGroupIfContainSwitch(client, guildId, ids.serverId, ids.entityId);
    }
    else if (interaction.customId.startsWith('SmartSwitchEdit')) {
        const ids = JSON.parse(interaction.customId.replace('SmartSwitchEdit', ''));
        const server = instance.serverList[ids.serverId];

        if (!server || (server && !server.switches.hasOwnProperty(ids.entityId))) {
            await interaction.message.delete();
            return;
        }

        const modal = DiscordModals.getSmartSwitchEditModal(guildId, ids.serverId, ids.entityId);
        await interaction.showModal(modal);
    }
    else if (interaction.customId.startsWith('SmartSwitchDelete')) {
        const ids = JSON.parse(interaction.customId.replace('SmartSwitchDelete', ''));
        const server = instance.serverList[ids.serverId];

        if (!client.hasAdminPrivileges(interaction)) {
            await client.interactionDeferUpdate(interaction);
            return;
        }

        if (!server || (server && !server.switches.hasOwnProperty(ids.entityId))) {
            await interaction.message.delete();
            return;
        }

        /* Acknowledged first: the message is removed through a regular Discord call, which can take over 3 s. */
        await client.interactionDeferUpdate(interaction);

        await DiscordTools.deleteMessageById(guildId, instance.channelId.switches,
            server.switches[ids.entityId].messageId);

        RustPlusSync.markDeviceDeleted(instance, server, ids.entityId);
        delete server.switches[ids.entityId];
        client.setInstance(guildId, instance);

        if (rustplus) {
            SwitchTimeouts.cancel(guildId, ids.serverId, ids.entityId);
        }

        for (const [groupId, content] of Object.entries(server.switchGroups)) {
            if (content.switches.includes(ids.entityId.toString())) {
                server.switchGroups[groupId].switches = content.switches.filter(e => e !== ids.entityId.toString());
                client.setInstance(guildId, instance);
                await DiscordMessages.sendSmartSwitchGroupMessage(guildId, ids.serverId, groupId);
            }
        }
        client.setInstance(guildId, instance);
    }
    else if (interaction.customId.startsWith('SmartAlarmEveryone')) {
        const ids = JSON.parse(interaction.customId.replace('SmartAlarmEveryone', ''));
        const server = instance.serverList[ids.serverId];

        if (!server || (server && !server.alarms.hasOwnProperty(ids.entityId))) {
            await interaction.message.delete();
            return;
        }

        server.alarms[ids.entityId].everyone = !server.alarms[ids.entityId].everyone;
        client.setInstance(guildId, instance);

        client.log(client.intlGet(null, 'infoCap'), client.intlGet(null, 'buttonValueChange', {
            id: `${verifyId}`,
            value: `${server.alarms[ids.entityId].everyone}`
        }));

        await DiscordMessages.sendSmartAlarmMessage(guildId, ids.serverId, ids.entityId, interaction);
    }
    else if (interaction.customId.startsWith('SmartAlarmDelete')) {
        const ids = JSON.parse(interaction.customId.replace('SmartAlarmDelete', ''));
        const server = instance.serverList[ids.serverId];

        if (!client.hasAdminPrivileges(interaction)) {
            await client.interactionDeferUpdate(interaction);
            return;
        }

        if (!server || (server && !server.alarms.hasOwnProperty(ids.entityId))) {
            await interaction.message.delete();
            return;
        }

        /* Acknowledged first: the message is removed through a regular Discord call, which can take over 3 s. */
        await client.interactionDeferUpdate(interaction);

        await DiscordTools.deleteMessageById(guildId, instance.channelId.alarms,
            server.alarms[ids.entityId].messageId);

        RustPlusSync.markDeviceDeleted(instance, server, ids.entityId);
        delete server.alarms[ids.entityId];
        client.setInstance(guildId, instance);
    }
    else if (interaction.customId.startsWith('SmartAlarmEdit')) {
        const ids = JSON.parse(interaction.customId.replace('SmartAlarmEdit', ''));
        const server = instance.serverList[ids.serverId];

        if (!server || (server && !server.alarms.hasOwnProperty(ids.entityId))) {
            await interaction.message.delete();
            return;
        }

        const modal = DiscordModals.getSmartAlarmEditModal(guildId, ids.serverId, ids.entityId);
        await interaction.showModal(modal);
    }
    else if (interaction.customId.startsWith('StorageMonitorToolCupboardEveryone')) {
        const ids = CustomIds.parse(interaction.customId, 'StorageMonitorToolCupboardEveryone',
            ['serverId', 'entityId']);
        const server = instance.serverList[ids.serverId];

        if (!server || (server && !server.storageMonitors.hasOwnProperty(ids.entityId))) {
            await interaction.message.delete();
            return;
        }

        server.storageMonitors[ids.entityId].everyone = !server.storageMonitors[ids.entityId].everyone;
        client.setInstance(guildId, instance);

        client.log(client.intlGet(null, 'infoCap'), client.intlGet(null, 'buttonValueChange', {
            id: `${verifyId}`,
            value: `${server.storageMonitors[ids.entityId].everyone}`
        }));

        await DiscordMessages.sendStorageMonitorMessage(guildId, ids.serverId, ids.entityId, interaction);
    }
    else if (interaction.customId.startsWith('StorageMonitorToolCupboardInGame')) {
        const ids = CustomIds.parse(interaction.customId, 'StorageMonitorToolCupboardInGame',
            ['serverId', 'entityId']);
        const server = instance.serverList[ids.serverId];

        if (!server || (server && !server.storageMonitors.hasOwnProperty(ids.entityId))) {
            await interaction.message.delete();
            return;
        }

        server.storageMonitors[ids.entityId].inGame = !server.storageMonitors[ids.entityId].inGame;
        client.setInstance(guildId, instance);

        client.log(client.intlGet(null, 'infoCap'), client.intlGet(null, 'buttonValueChange', {
            id: `${verifyId}`,
            value: `${server.storageMonitors[ids.entityId].inGame}`
        }));

        await DiscordMessages.sendStorageMonitorMessage(guildId, ids.serverId, ids.entityId, interaction);
    }
    else if (interaction.customId.startsWith('StorageMonitorEdit')) {
        const ids = CustomIds.parse(interaction.customId, 'StorageMonitorEdit', ['serverId', 'entityId']);
        const server = instance.serverList[ids.serverId];

        if (!server || (server && !server.storageMonitors.hasOwnProperty(ids.entityId))) {
            await interaction.message.delete();
            return;
        }

        const modal = DiscordModals.getStorageMonitorEditModal(guildId, ids.serverId, ids.entityId);
        await interaction.showModal(modal);
    }
    else if (interaction.customId.startsWith('StorageMonitorToolCupboardDelete')) {
        const ids = CustomIds.parse(interaction.customId, 'StorageMonitorToolCupboardDelete',
            ['serverId', 'entityId']);
        const server = instance.serverList[ids.serverId];

        if (!client.hasAdminPrivileges(interaction)) {
            await client.interactionDeferUpdate(interaction);
            return;
        }

        if (!server || (server && !server.storageMonitors.hasOwnProperty(ids.entityId))) {
            await interaction.message.delete();
            return;
        }

        /* Acknowledged first: the message is removed through a regular Discord call, which can take over 3 s. */
        await client.interactionDeferUpdate(interaction);

        await DiscordTools.deleteMessageById(guildId, instance.channelId.storageMonitors,
            server.storageMonitors[ids.entityId].messageId);

        RustPlusSync.markDeviceDeleted(instance, server, ids.entityId);
        delete server.storageMonitors[ids.entityId];
        client.setInstance(guildId, instance);
    }
    else if (interaction.customId.startsWith('StorageMonitorRecycle')) {
        const ids = CustomIds.parse(interaction.customId, 'StorageMonitorRecycle', ['serverId', 'entityId']);
        const server = instance.serverList[ids.serverId];

        if (!server || (server && !server.storageMonitors.hasOwnProperty(ids.entityId))) {
            await interaction.message.delete();
            return;
        }

        await client.interactionDeferUpdate(interaction);

        if (!rustplus || (rustplus && rustplus.serverId !== ids.serverId)) return;

        const entityInfo = await rustplus.getEntityInfoAsync(ids.entityId);
        if (!(await rustplus.isResponseValid(entityInfo))) {
            /* Only not_found means the monitor is gone, a timeout or a closed socket says nothing about it. */
            if (UnreachableDevices.isNotFound(entityInfo)) {
                if (server.storageMonitors[ids.entityId].reachable) {
                    await DiscordMessages.sendStorageMonitorNotFoundMessage(guildId, ids.serverId, ids.entityId);
                }
                server.storageMonitors[ids.entityId].reachable = false;
            }
            client.setInstance(guildId, instance);

            await DiscordMessages.sendStorageMonitorMessage(guildId, ids.serverId, ids.entityId);
            return;
        }

        server.storageMonitors[ids.entityId].reachable = true;
        client.setInstance(guildId, instance);

        const items = client.rustlabs.getRecycleDataFromArray(entityInfo.entityInfo.payload.items);

        const message = await DiscordMessages.sendStorageMonitorRecycleMessage(
            guildId, ids.serverId, ids.entityId, items);

        /* The send fails (undefined) when the channel is gone or Discord refused it: nothing to delete then. */
        if (!message) return;

        setTimeout(async () => {
            await DiscordTools.deleteMessageById(guildId, instance.channelId.storageMonitors, message.id);
        }, 30000);
    }
    else if (interaction.customId.startsWith('StorageMonitorContainerDelete')) {
        const ids = CustomIds.parse(interaction.customId, 'StorageMonitorContainerDelete',
            ['serverId', 'entityId']);
        const server = instance.serverList[ids.serverId];

        if (!client.hasAdminPrivileges(interaction)) {
            await client.interactionDeferUpdate(interaction);
            return;
        }

        if (!server || (server && !server.storageMonitors.hasOwnProperty(ids.entityId))) {
            await interaction.message.delete();
            return;
        }

        /* Acknowledged first: the message is removed through a regular Discord call, which can take over 3 s. */
        await client.interactionDeferUpdate(interaction);

        await DiscordTools.deleteMessageById(guildId, instance.channelId.storageMonitors,
            server.storageMonitors[ids.entityId].messageId);

        RustPlusSync.markDeviceDeleted(instance, server, ids.entityId);
        delete server.storageMonitors[ids.entityId];
        client.setInstance(guildId, instance);
    }
    else if (interaction.customId === 'RecycleDelete') {
        if (!client.hasAdminPrivileges(interaction)) {
            await client.interactionDeferUpdate(interaction);
            return;
        }

        await interaction.message.delete();
    }
    else if (interaction.customId.startsWith('GroupTurnOn') ||
        interaction.customId.startsWith('GroupTurnOff')) {
        const ids = JSON.parse(interaction.customId.replace('GroupTurnOn', '').replace('GroupTurnOff', ''));
        const server = instance.serverList[ids.serverId];

        if (!server || (server && !server.switchGroups.hasOwnProperty(ids.groupId))) {
            await interaction.message.delete();
            return;
        }

        /* Awaited: the group message is edited through this interaction afterwards (setGroup options.interaction). */
        await client.interactionDeferUpdate(interaction);

        if (rustplus) {
            if (rustplus.serverId === ids.serverId) {
                /*
                    A running "on/off for X minutes" of the group must not switch it back after the button. Only for
                    this server: group ids are per server, a button of another server must not cancel this one's timer.
                */
                SmartSwitchGroupHandler.cancelGroupTimer(rustplus, ids.groupId);

                const active = (interaction.customId.startsWith('GroupTurnOn') ? true : false);

                if (instance.generalSettings.smartSwitchNotifyInGameWhenChangedFromDiscord) {
                    const user = interaction.user.username;
                    const name = server.switchGroups[ids.groupId].name;
                    const status = active ? client.intlGet(guildId, 'onCap') : client.intlGet(guildId, 'offCap');
                    const str = client.intlGet(guildId, 'userTurnedOnOffSmartSwitchGroupFromDiscord', {
                        user: user,
                        name: name,
                        status: status
                    });

                    await rustplus.sendInGameMessage(str);
                }

                client.log(client.intlGet(null, 'infoCap'), client.intlGet(null, 'buttonValueChange', {
                    id: `${verifyId}`,
                    value: `${active}`
                }));

                await SmartSwitchGroupHandler.setGroup(client, rustplus, guildId, ids.serverId, ids.groupId, active,
                    { interaction: interaction });
            }
        }
    }
    else if (interaction.customId.startsWith('WipeRemoveDevicesConfirm')) {
        const ids = JSON.parse(interaction.customId.replace('WipeRemoveDevicesConfirm', ''));

        if (!await client.requireAdminPrivileges(interaction)) return;
        if (!instance.serverList[ids.serverId]) {
            await client.interactionDeferUpdate(interaction);
            return;
        }

        await client.interactionDeferUpdate(interaction);
        const removed = await WipeHelper.removeOldDevices(client, guildId, ids.serverId, { all: Boolean(ids.all) });

        client.log(client.intlGet(null, 'infoCap'), client.intlGet(null, 'buttonValueChange', {
            id: `${verifyId}`,
            value: `removed ${JSON.stringify(removed)}`
        }));

        await client.interactionEditReply(interaction, {
            embeds: DiscordEmbeds.getActionInfoEmbed(0, client.intlGet(guildId, 'wipeRemoveDevicesDone', {
                switches: `${removed.switches}`, alarms: `${removed.alarms}`, monitors: `${removed.storageMonitors}`
            })).embeds,
            components: []
        });
    }
    else if (interaction.customId.startsWith('WipeRemoveDevices')) {
        const ids = JSON.parse(interaction.customId.replace('WipeRemoveDevices', ''));
        const server = instance.serverList[ids.serverId];

        if (!await client.requireAdminPrivileges(interaction)) return;
        if (!server) {
            await client.interactionDeferUpdate(interaction);
            return;
        }

        /* A second, private step: removing devices cannot be undone. */
        const devices = WipeHelper.devicesToRemove(server, { all: Boolean(ids.all) });
        await client.interactionReply(interaction, {
            embeds: DiscordEmbeds.getActionInfoEmbed(1, client.intlGet(guildId, 'wipeRemoveDevicesAsk', {
                switches: `${devices.switches.length}`, alarms: `${devices.alarms.length}`,
                monitors: `${devices.storageMonitors.length}`
            })).embeds,
            components: [DiscordButtons.getWipeRemoveDevicesButton(guildId, ids.serverId, true, Boolean(ids.all))],
            ephemeral: true
        });
    }
    else if (interaction.customId.startsWith('GroupToggle')) {
        const ids = JSON.parse(interaction.customId.replace('GroupToggle', ''));
        const server = instance.serverList[ids.serverId];

        if (!server || (server && !server.switchGroups.hasOwnProperty(ids.groupId))) {
            await interaction.message.delete();
            return;
        }

        await client.interactionDeferUpdate(interaction);

        if (rustplus && rustplus.serverId === ids.serverId) {
            const state = SmartSwitchGroupHandler.getGroupState(server, server.switchGroups[ids.groupId]);
            const active = state.on === 0;

            if (instance.generalSettings.smartSwitchNotifyInGameWhenChangedFromDiscord) {
                await rustplus.sendInGameMessage(client.intlGet(guildId, 'userTurnedOnOffSmartSwitchGroupFromDiscord', {
                    user: interaction.user.username,
                    name: server.switchGroups[ids.groupId].name,
                    status: active ? client.intlGet(guildId, 'onCap') : client.intlGet(guildId, 'offCap')
                }));
            }

            client.log(client.intlGet(null, 'infoCap'), client.intlGet(null, 'buttonValueChange', {
                id: `${verifyId}`,
                value: `${active}`
            }));

            await SmartSwitchGroupHandler.setGroup(client, rustplus, guildId, ids.serverId, ids.groupId, active,
                { interaction: interaction });
        }
    }
    else if (interaction.customId.startsWith('GroupTimer')) {
        const ids = JSON.parse(interaction.customId.replace('GroupTimer', ''));
        const server = instance.serverList[ids.serverId];

        if (!server || (server && !server.switchGroups.hasOwnProperty(ids.groupId))) {
            await interaction.message.delete();
            return;
        }

        const modal = DiscordModals.getGroupTimerModal(guildId, ids.serverId, ids.groupId);
        await interaction.showModal(modal);
    }
    else if (interaction.customId.startsWith('GroupEdit')) {
        const ids = JSON.parse(interaction.customId.replace('GroupEdit', ''));
        const server = instance.serverList[ids.serverId];

        if (!server || (server && !server.switchGroups.hasOwnProperty(ids.groupId))) {
            await interaction.message.delete();
            return;
        }

        const modal = DiscordModals.getGroupEditModal(guildId, ids.serverId, ids.groupId);
        await interaction.showModal(modal);
    }
    else if (interaction.customId.startsWith('GroupDelete')) {
        const ids = JSON.parse(interaction.customId.replace('GroupDelete', ''));
        const server = instance.serverList[ids.serverId];

        if (!client.hasAdminPrivileges(interaction)) {
            await client.interactionDeferUpdate(interaction);
            return;
        }

        if (!server || (server && !server.switchGroups.hasOwnProperty(ids.groupId))) {
            await interaction.message.delete();
            return;
        }

        /* Acknowledged first: the message is removed through a regular Discord call, which can take over 3 s. */
        await client.interactionDeferUpdate(interaction);

        if (rustplus) {
            SmartSwitchGroupHandler.cancelGroupTimer(rustplus, ids.groupId);
        }

        if (server.switchGroups.hasOwnProperty(ids.groupId)) {
            await DiscordTools.deleteMessageById(guildId, instance.channelId.switchGroups,
                server.switchGroups[ids.groupId].messageId);

            delete server.switchGroups[ids.groupId];
            client.setInstance(guildId, instance);
        }
    }
    else if (interaction.customId.startsWith('TrackerEveryone')) {
        const ids = JSON.parse(interaction.customId.replace('TrackerEveryone', ''));
        const tracker = instance.trackers[ids.trackerId];

        if (!tracker) {
            await interaction.message.delete();
            return;
        }

        tracker.everyone = !tracker.everyone;
        client.setInstance(guildId, instance);

        client.log(client.intlGet(null, 'infoCap'), client.intlGet(null, 'buttonValueChange', {
            id: `${verifyId}`,
            value: `${tracker.everyone}`
        }));

        await DiscordMessages.sendTrackerMessage(guildId, ids.trackerId, interaction);
    }
    else if (interaction.customId.startsWith('TrackerUpdate')) {
        const ids = JSON.parse(interaction.customId.replace('TrackerUpdate', ''));
        const tracker = instance.trackers[ids.trackerId];

        if (!tracker) {
            await interaction.message.delete();
            return;
        }

        // TODO! Remove name change icon from status

        await DiscordMessages.sendTrackerMessage(guildId, ids.trackerId, interaction);
    }
    else if (interaction.customId.startsWith('TrackerEdit')) {
        const ids = JSON.parse(interaction.customId.replace('TrackerEdit', ''));
        const tracker = instance.trackers[ids.trackerId];

        if (!tracker) {
            await interaction.message.delete();
            return;
        }

        const modal = DiscordModals.getTrackerEditModal(guildId, ids.trackerId);
        await interaction.showModal(modal);
    }
    else if (interaction.customId.startsWith('TrackerDelete')) {
        const ids = JSON.parse(interaction.customId.replace('TrackerDelete', ''));
        const tracker = instance.trackers[ids.trackerId];

        if (!client.hasAdminPrivileges(interaction)) {
            await client.interactionDeferUpdate(interaction);
            return;
        }

        if (!tracker) {
            await interaction.message.delete();
            return;
        }

        /* Acknowledged first: the message is removed through a regular Discord call, which can take over 3 s. */
        await client.interactionDeferUpdate(interaction);

        await DiscordTools.deleteMessageById(guildId, instance.channelId.trackers,
            tracker.messageId);

        delete instance.trackers[ids.trackerId];
        client.setInstance(guildId, instance);
    }
    else if (interaction.customId.startsWith('TrackerAddPlayer')) {
        const ids = JSON.parse(interaction.customId.replace('TrackerAddPlayer', ''));
        const tracker = instance.trackers[ids.trackerId];

        if (!tracker) {
            await interaction.message.delete();
            return;
        }

        /*
            The offline choice lists the players since the wipe (fetched ahead by the Battlemetrics handler). The form
            must be shown within 3 s: without an answer in time it uses the last fetched list, or else the players seen
            since the bot started.
        */
        const bmInstance = client.battlemetricsInstances[tracker.battlemetricsId];
        let sinceWipe = null;
        if (bmInstance) {
            const request = bmInstance.getPlayersSinceWipe().catch(() => null);
            sinceWipe = await Promise.race([request, new Promise(resolve => setTimeout(() => resolve(null), 1800))]);
            if (sinceWipe === null) sinceWipe = bmInstance.getCachedPlayersSinceWipe();
        }

        const modal = DiscordModals.getTrackerAddPlayerModal(guildId, ids.trackerId, sinceWipe);
        await interaction.showModal(modal);
    }
    else if (interaction.customId.startsWith('TrackerRemovePlayer')) {
        const ids = JSON.parse(interaction.customId.replace('TrackerRemovePlayer', ''));
        const tracker = instance.trackers[ids.trackerId];

        if (!tracker) {
            await interaction.message.delete();
            return;
        }

        const modal = DiscordModals.getTrackerRemovePlayerModal(guildId, ids.trackerId);
        await interaction.showModal(modal);
    }
    else if (interaction.customId.startsWith('TrackerInGame')) {
        const ids = JSON.parse(interaction.customId.replace('TrackerInGame', ''));
        const tracker = instance.trackers[ids.trackerId];

        if (!tracker) {
            await interaction.message.delete();
            return;
        }

        tracker.inGame = !tracker.inGame;
        client.setInstance(guildId, instance);


        client.log(client.intlGet(null, 'infoCap'), client.intlGet(null, 'buttonValueChange', {
            id: `${verifyId}`,
            value: `${tracker.inGame}`
        }));

        await DiscordMessages.sendTrackerMessage(guildId, ids.trackerId, interaction);
    }

    client.log(client.intlGet(null, 'infoCap'), client.intlGet(null, 'userButtonInteractionSuccess', {
        id: `${verifyId}`
    }));
}
