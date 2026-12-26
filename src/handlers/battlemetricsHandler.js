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

const Battlemetrics = require('../structures/Battlemetrics.js');
const BattlemetricsInformationHandler = require('./battlemetricsInformationHandler.js');
const Constants = require('../util/constants.js');
const Config = require('../../config');
const DiscordMessages = require('../discordTools/discordMessages.js');
const RustPlusMode = require('../util/rustplusMode.js');
const Scrape = require('../util/scrape.js');

/* Renames sent in game per round and server: a burst must not flood the team chat (Discord gets all of them). */
const GLOBAL_NAME_CHANGES_IN_GAME_MAX = 5;

module.exports = {
    handler: async function (client, firstTime = false) {
        if (!Config.battlemetrics.enabled) return;

        const searchSteamProfiles = (client.battlemetricsIntervalCounter === 0) ? true : false;
        const calledSteamProfiles = new Object();

        if (!firstTime) await client.updateBattlemetricsInstances();

        /* Warm the time played cache before the embeds are built (rate limited, one time budget per round). */
        const warmDeadline = Battlemetrics.timePlayedRoundDeadline();
        for (const bmInstance of Object.values(client.battlemetricsInstances)) {
            if (!bmInstance || !bmInstance.lastUpdateSuccessful) continue;

            await bmInstance.warmTimePlayedCache(undefined, warmDeadline);
        }

        for (const guildItem of client.guilds.cache) {
            const guildId = guildItem[0];
            const instance = client.getInstance(guildId);
            const rustplus = client.rustplusInstances[guildId];

            if (!firstTime) await module.exports.handleBattlemetricsChanges(client, guildId);

            /*
                Without Rust+ the information channel is fed from Battlemetrics only: server overview, manual team
                and the optional online players. The old Rust+ sections (map/monument/event) are removed there.
            */
            if (RustPlusMode.isDisabled()) {
                await BattlemetricsInformationHandler.handler(client, guildId);
            }

            /* Update information channel battlemetrics players */
            if (!RustPlusMode.isDisabled()) {
                const activeServer = (instance.activeServer !== null) ? instance.serverList[instance.activeServer] : null;
                const bmId = (activeServer && activeServer.battlemetricsId) ? activeServer.battlemetricsId : null;
                let condition = instance.generalSettings.displayInformationBattlemetricsAllOnlinePlayers;
                condition &= instance.activeServer !== null;
                condition &= bmId !== null;
                condition &= client.battlemetricsInstances.hasOwnProperty(bmId);
                condition &= rustplus && rustplus.isOperational;

                /*
                    The information queue gives up an operation after 60 s and rejects (ESTEPTIMEOUT). Uncaught, that
                    ended as an Unhandled Rejection (1.41.8, 06:08 UTC) and skipped the trackers of this round. The
                    next round updates the message again.
                */
                try {
                    if (condition) {
                        await DiscordMessages.sendUpdateBattlemetricsOnlinePlayersInformationMessage(rustplus, bmId);
                    }
                    else {
                        await DiscordMessages.deleteInformationMessage(guildId, 'battlemetricsPlayers');
                    }
                }
                catch (e) {
                    client.log(client.intlGet(null, 'warningCap'),
                        `The Battlemetrics players message of ${guildId} was not updated: ` +
                        `${e && e.message ? e.message : e}`, 'warn');
                }
            }

            for (const [trackerId, content] of Object.entries(instance.trackers)) {
                const battlemetricsId = content.battlemetricsId;
                const bmInstance = client.battlemetricsInstances[battlemetricsId];

                if (!bmInstance || !bmInstance.lastUpdateSuccessful) continue;

                /*
                    The players since the wipe for the tracker's add player form, fetched ahead (one request every
                    10 minutes per server): the form has to be shown within 3 s and the request can take over 2 s.
                */
                bmInstance.getPlayersSinceWipe().catch(() => null);

                if (firstTime || searchSteamProfiles) {
                    for (const player of content.players) {
                        if (player.steamId === null) continue;

                        let name = null;
                        if (calledSteamProfiles.hasOwnProperty(player.steamId)) {
                            name = calledSteamProfiles[player.steamId];
                        }
                        else {
                            name = await Scrape.scrapeSteamProfileName(client, player.steamId);
                            calledSteamProfiles[player.steamId] = name;
                        }
                        if (name === null) continue;

                        name = (content.clanTag !== '' ? `${content.clanTag} ` : '') + `${name}`;

                        if (player.name !== name) {
                            await module.exports.trackerNewNameDetected(client, guildId, trackerId, battlemetricsId,
                                player.name, name);

                            /*
                                A rename does not change the Battlemetrics id: a known id is kept. Looking it up by
                                the new name unlinked the player (null) whenever Battlemetrics did not show that name
                                yet, and from then on no login, logout or rename of the player was reported.
                            */
                            if (!player.playerId) {
                                const newPlayerId = Object.keys(bmInstance.players)
                                    .find(e => bmInstance.players[e]['name'] === name);
                                if (newPlayerId) player.playerId = newPlayerId;
                            }
                            player.name = name;
                        }
                    }

                    client.setInstance(guildId, instance);

                    if (firstTime) {
                        await DiscordMessages.sendTrackerMessage(guildId, trackerId);
                        continue;
                    }
                }

                const trackerPlayerIds = content.players.map(e => e.playerId);

                /*
                    Check if Player changed name. Measured against the name stored in the tracker, which is kept in
                    the instance file: the players of the Battlemetrics instance only live in memory and are built
                    from scratch after a restart, so a rename across a restart was never reported and the tracker
                    kept showing the old name.
                */
                await module.exports.syncTrackerPlayerNames(client, guildId, trackerId, content, bmInstance);

                /* Check if Player just came online */
                for (const playerId of trackerPlayerIds.filter(e => bmInstance.newPlayers.includes(e))) {
                    for (const player of content.players) {
                        if (player.playerId !== playerId) continue;

                        const str = client.intlGet(guildId, 'playerJustConnectedTracker', {
                            name: player.name,
                            tracker: content.name
                        });
                        await DiscordMessages.sendActivityNotificationMessage(
                            guildId, content.serverId, Constants.COLOR_ACTIVE, str, null, content.title,
                            content.everyone);
                        if (rustplus && (rustplus.serverId === content.serverId) && content.inGame) {
                            rustplus.sendInGameMessage(str);
                        }
                    }
                }

                /* Check if Player just came online */
                for (const playerId of trackerPlayerIds.filter(e => bmInstance.loginPlayers.includes(e))) {
                    for (const player of content.players) {
                        if (player.playerId !== playerId) continue;

                        const str = client.intlGet(guildId, 'playerJustConnectedTracker', {
                            name: player.name,
                            tracker: content.name
                        });
                        await DiscordMessages.sendActivityNotificationMessage(
                            guildId, content.serverId, Constants.COLOR_ACTIVE, str, null, content.title,
                            content.everyone);
                        if (rustplus && (rustplus.serverId === content.serverId) && content.inGame) {
                            rustplus.sendInGameMessage(str);
                        }
                    }
                }

                /* Check if Player just went offline */
                for (const playerId of trackerPlayerIds.filter(e => bmInstance.logoutPlayers.includes(e))) {
                    for (const player of content.players) {
                        if (player.playerId !== playerId) continue;

                        const str = client.intlGet(guildId, 'playerJustDisconnectedTracker', {
                            name: player.name,
                            tracker: content.name
                        });

                        await DiscordMessages.sendActivityNotificationMessage(
                            guildId, content.serverId, Constants.COLOR_INACTIVE, str, null, content.title,
                            content.everyone);
                        if (rustplus && (rustplus.serverId === content.serverId) && content.inGame) {
                            rustplus.sendInGameMessage(str);
                        }
                    }
                }

                client.setInstance(guildId, instance);

                await DiscordMessages.sendTrackerMessage(guildId, trackerId);
            }
        }

        if (client.battlemetricsIntervalCounter === 29) {
            client.battlemetricsIntervalCounter = 0;
        }
        else {
            client.battlemetricsIntervalCounter += 1;
        }
    },

    handleBattlemetricsChanges: async function (client, guildId) {
        const instance = client.getInstance(guildId);
        const settings = instance.generalSettings;

        const activeServer = instance.activeServer;
        const server = instance.serverList[activeServer];
        const battlemetricsIdActiveServer = server ? server.battlemetricsId : null;

        const battlemetricsIds = [];
        if (battlemetricsIdActiveServer && client.battlemetricsInstances.hasOwnProperty(battlemetricsIdActiveServer) &&
            client.battlemetricsInstances[battlemetricsIdActiveServer].lastUpdateSuccessful) {
            battlemetricsIds.push(battlemetricsIdActiveServer);
        }

        for (const [trackerId, content] of Object.entries(instance.trackers)) {
            const battlemetricsId = content.battlemetricsId;
            const bmInstance = client.battlemetricsInstances[battlemetricsId];

            if (!bmInstance || (bmInstance && !bmInstance.lastUpdateSuccessful)) continue;
            if (battlemetricsIds.includes(battlemetricsId)) continue;

            battlemetricsIds.push(battlemetricsId);
        }

        /* Go through each battlemetrics instance and notify changes */
        for (const battlemetricsId of battlemetricsIds) {
            const bmInstance = client.battlemetricsInstances[battlemetricsId];

            /* Server name changed? */
            if (settings.battlemetricsServerNameChanges && bmInstance.serverEvaluation.hasOwnProperty('server_name')) {
                const oldName = bmInstance.serverEvaluation['server_name'].from;
                const newName = bmInstance.serverEvaluation['server_name'].to;

                const title = client.intlGet(guildId, 'battlemetricsServerNameChanged');
                const description = `__**${client.intlGet(guildId, 'old')}:**__ ${oldName}\n` +
                    `__**${client.intlGet(guildId, 'new')}:**__ ${newName}`;

                await DiscordMessages.sendBattlemetricsEventMessage(guildId, battlemetricsId, title, description);
            }

            /* Players whos name have changed */
            if (settings.battlemetricsGlobalNameChanges && bmInstance.nameChangedPlayers.length !== 0) {
                const title = client.intlGet(guildId, 'battlemetricsPlayersNameChanged');

                const oldNameFieldName = client.intlGet(guildId, 'old');
                const playerIdFieldName = client.intlGet(guildId, 'playerId');
                const newNameFieldName = client.intlGet(guildId, 'new');

                let totalCharacters = 50; /* Start of with 50 characters as a base. */

                let oldName = [''], playerId = [''], newName = [''];
                let oldNameCharacters = 0, playerIdCharacters = 0, newNameCharacters = 0;
                let fieldIndex = 0;
                let isEmbedFull = false;
                let playerCounter = 0;
                for (const player of bmInstance.nameChangedPlayers) {
                    playerCounter += 1;
                    const fieldRowMaxLength = Constants.EMBED_FIELD_MAX_WIDTH_LENGTH_3;

                    let oldN = `${player.from}`;
                    oldN = oldN.length <= fieldRowMaxLength ? oldN : oldN.substring(0, fieldRowMaxLength - 2) + '..';
                    oldN += '\n';

                    const id = `[${player.id}](${Constants.BATTLEMETRICS_PROFILE_URL + `${player.id}`})\n`;

                    let newN = `${player.to}`;
                    newN = newN.length <= fieldRowMaxLength ? newN : newN.substring(0, fieldRowMaxLength - 2) + '..';
                    newN += '\n';



                    if (totalCharacters + (oldN.length + id.length + newN.length) >=
                        Constants.EMBED_MAX_TOTAL_CHARACTERS) {
                        isEmbedFull = true;
                        break;
                    }

                    if ((oldNameCharacters + oldN.length) > Constants.EMBED_MAX_FIELD_VALUE_CHARACTERS ||
                        (playerIdCharacters + id.length) > Constants.EMBED_MAX_FIELD_VALUE_CHARACTERS ||
                        (newNameCharacters + newN.length) > Constants.EMBED_MAX_FIELD_VALUE_CHARACTERS) {
                        fieldIndex += 1;

                        oldName.push('');
                        playerId.push('');
                        newName.push('');

                        oldNameCharacters = 0;
                        playerIdCharacters = 0;
                        newNameCharacters = 0;
                    }

                    oldNameCharacters += oldN.length;
                    playerIdCharacters += id.length;
                    newNameCharacters += newN.length;

                    totalCharacters += oldN.length + id.length + newN.length;

                    oldName[fieldIndex] += oldN;
                    playerId[fieldIndex] += id;
                    newName[fieldIndex] += newN;
                }

                let description = '';
                if (isEmbedFull) {
                    description = client.intlGet(guildId, 'andMorePlayers', {
                        number: bmInstance.nameChangedPlayers.length - playerCounter
                    });
                }

                const fields = [];
                for (let i = 0; i < (fieldIndex + 1); i++) {
                    fields.push({
                        name: i === 0 ? oldNameFieldName : '\u200B',
                        value: oldName[i] !== '' ? oldName[i] : client.intlGet(guildId, 'empty'),
                        inline: true
                    });
                    fields.push({
                        name: i === 0 ? playerIdFieldName : '\u200B',
                        value: playerId[i] !== '' ? playerId[i] : client.intlGet(guildId, 'empty'),
                        inline: true
                    });
                    fields.push({
                        name: i === 0 ? newNameFieldName : '\u200B',
                        value: newName[i] !== '' ? newName[i] : client.intlGet(guildId, 'empty'),
                        inline: true
                    });
                }

                await DiscordMessages.sendBattlemetricsEventMessage(guildId, battlemetricsId, title,
                    description, fields);

                module.exports.sendGlobalNameChangesInGame(client, guildId, battlemetricsId, bmInstance);
            }

            /* Players that just logged in */
            if (settings.battlemetricsGlobalLogin &&
                (bmInstance.loginPlayers.length !== 0 || bmInstance.newPlayers.length !== 0)) {
                const playerIds = Array.from(new Set(bmInstance.loginPlayers.concat(bmInstance.newPlayers)));
                const title = client.intlGet(guildId, 'battlemetricsPlayersLogin');

                let totalCharacters = 50; /* Start of with 50 characters as a base. */
                let fieldCharacters = 0;

                const fields = [''];
                let fieldIndex = 0;
                let isEmbedFull = false;
                let playerCounter = 0;
                for (const playerId of playerIds) {
                    playerCounter += 1;
                    const name = bmInstance.players[playerId]['name'].replace('[', '(').replace(']', ')');
                    const playerStr = `[${name}](${Constants.BATTLEMETRICS_PROFILE_URL + `${playerId}`})\n`;

                    if (totalCharacters + playerStr.length >= Constants.EMBED_MAX_TOTAL_CHARACTERS) {
                        isEmbedFull = true;
                        break;
                    }

                    if (fieldCharacters + playerStr.length >= Constants.EMBED_MAX_FIELD_VALUE_CHARACTERS) {
                        fieldCharacters = 0;
                        fieldIndex += 1;
                        fields.push('');
                    }

                    fields[fieldIndex] += playerStr;
                    totalCharacters += playerStr.length;
                    fieldCharacters += playerStr.length;
                }

                let description = '';
                if (isEmbedFull) {
                    description = client.intlGet(guildId, 'andMorePlayers', {
                        number: playerIds.length - playerCounter
                    });
                }

                let fieldCounter = 0;
                const outPutFields = [];
                for (const field of fields) {
                    outPutFields.push({
                        name: '\u200B',
                        value: field === '' ? '\u200B' : field,
                        inline: true
                    });
                    fieldCounter += 1;
                }

                await DiscordMessages.sendBattlemetricsEventMessage(guildId, battlemetricsId, title,
                    description, outPutFields);
            }

            /* Players that just logged out */
            if (settings.battlemetricsGlobalLogout && bmInstance.logoutPlayers.length !== 0) {
                const title = client.intlGet(guildId, 'battlemetricsPlayersLogout');

                let totalCharacters = 50; /* Start of with 50 characters as a base. */
                let fieldCharacters = 0;

                const fields = [''];
                let fieldIndex = 0;
                let isEmbedFull = false;
                let playerCounter = 0;
                for (const playerId of bmInstance.logoutPlayers) {
                    playerCounter += 1;
                    const name = bmInstance.players[playerId]['name'].replace('[', '(').replace(']', ')');
                    const playerStr = `[${name}](${Constants.BATTLEMETRICS_PROFILE_URL + `${playerId}`})\n`;

                    if (totalCharacters + playerStr.length >= Constants.EMBED_MAX_TOTAL_CHARACTERS) {
                        isEmbedFull = true;
                        break;
                    }

                    if (fieldCharacters + playerStr.length >= Constants.EMBED_MAX_FIELD_VALUE_CHARACTERS) {
                        fieldCharacters = 0;
                        fieldIndex += 1;
                        fields.push('');
                    }

                    fields[fieldIndex] += playerStr;
                    totalCharacters += playerStr.length;
                    fieldCharacters += playerStr.length;
                }

                let description = '';
                if (isEmbedFull) {
                    description = client.intlGet(guildId, 'andMorePlayers', {
                        number: bmInstance.logoutPlayers.length - playerCounter
                    });
                }

                let fieldCounter = 0;
                const outPutFields = [];
                for (const field of fields) {
                    outPutFields.push({
                        name: '\u200B',
                        value: field === '' ? '\u200B' : field,
                        inline: true
                    });
                    fieldCounter += 1;
                }

                await DiscordMessages.sendBattlemetricsEventMessage(guildId, battlemetricsId, title,
                    description, outPutFields);
            }
        }
    },

    /**
     *  Compares the names stored in a tracker with the current Battlemetrics names of its players, reports every
     *  rename and stores the new name. The stored name is the baseline, so a rename while the bot was down is
     *  reported as well. Players with a Steam id get their name from the Steam profile instead (one source per
     *  player, two would undo each other while Battlemetrics still shows the old name).
     *  @param {object} tracker The tracker (part of the instance, the caller stores the instance).
     *  @param {object} bmInstance The Battlemetrics instance of the tracker.
     *  @return {number} The number of players whose stored name changed.
     */
    syncTrackerPlayerNames: async function (client, guildId, trackerId, tracker, bmInstance) {
        if (!tracker || !Array.isArray(tracker.players) || !bmInstance) return 0;

        /* Streamer mode servers show random names that change every session. */
        if (bmInstance.streamerMode) return 0;

        const instance = client.getInstance(guildId);
        const report = !instance || !instance.generalSettings ||
            instance.generalSettings.battlemetricsTrackerNameChanges !== false;
        const sinceWipe = bmInstance.getCachedPlayersSinceWipe() || [];
        const sinceWipeFetchedAt = bmInstance.playersSinceWipeFetchedAt;
        const prefix = (typeof tracker.clanTag === 'string' && tracker.clanTag !== '') ? `${tracker.clanTag} ` : '';

        let changed = 0;
        for (const player of tracker.players) {
            if (player.steamId !== null && player.steamId !== undefined) continue;
            if (!player.playerId) continue;

            const current = module.exports.currentBattlemetricsName(bmInstance, sinceWipe, player.playerId,
                sinceWipeFetchedAt);
            if (!current) continue;

            const stored = (typeof player.name === 'string') ? player.name : '';
            if (stored === current || (prefix !== '' && stored === `${prefix}${current}`)) continue;

            /* Keep the clan tag when the stored name has it. */
            const newName = (prefix !== '' && stored.startsWith(prefix)) ? `${prefix}${current}` : current;
            player.name = newName;
            changed += 1;

            /* The name was not known when the player was added ('-'), that is no rename. */
            if (stored === '' || stored === '-') continue;

            if (report) {
                await module.exports.trackerNewNameDetected(client, guildId, trackerId, tracker.battlemetricsId,
                    stored, newName);

                /* In game like the logins and logouts of the tracker: its in-game setting, its server only. */
                const rustplus = client.rustplusInstances ? client.rustplusInstances[guildId] : null;
                if (rustplus && rustplus.serverId === tracker.serverId && tracker.inGame) {
                    rustplus.sendInGameMessage(client.intlGet(guildId, 'playerChangedNameTracker', {
                        oldName: stored,
                        newName: newName,
                        tracker: tracker.name
                    }));
                }
            }
        }

        if (changed !== 0) client.setInstance(guildId, instance);
        return changed;
    },

    /**
     *  Sends the renames of the players of a Battlemetrics server in game, when it is the server the bot is
     *  connected to. Players of a tracker that sends in game get the tracker message instead (not twice). At most
     *  GLOBAL_NAME_CHANGES_IN_GAME_MAX per round, all of them are in the Discord message.
     *  @return {number} The number of messages sent.
     */
    sendGlobalNameChangesInGame: function (client, guildId, battlemetricsId, bmInstance) {
        const instance = client.getInstance(guildId);
        if (!instance || !instance.generalSettings || !instance.generalSettings.battlemetricsGlobalNameChanges) return 0;
        if (!bmInstance || !Array.isArray(bmInstance.nameChangedPlayers)) return 0;

        const rustplus = client.rustplusInstances ? client.rustplusInstances[guildId] : null;
        if (!rustplus || !rustplus.isOperational) return 0;

        const server = instance.serverList ? instance.serverList[rustplus.serverId] : null;
        if (!server || `${server.battlemetricsId}` !== `${battlemetricsId}`) return 0;

        /*
            Players whose rename the tracker sends in game (syncTrackerPlayerNames): tracker name changes on, the
            tracker sends in game on this server, and the name comes from Battlemetrics (not from the Steam profile).
        */
        const trackedInGame = new Set();
        if (instance.generalSettings.battlemetricsTrackerNameChanges !== false) {
            for (const tracker of Object.values(instance.trackers || {})) {
                if (!tracker.inGame || tracker.serverId !== rustplus.serverId) continue;
                if (`${tracker.battlemetricsId}` !== `${battlemetricsId}`) continue;
                for (const player of tracker.players || []) {
                    const fromSteam = player.steamId !== null && player.steamId !== undefined;
                    if (player.playerId && !fromSteam) trackedInGame.add(`${player.playerId}`);
                }
            }
        }

        let sent = 0;
        for (const change of bmInstance.nameChangedPlayers) {
            if (trackedInGame.has(`${change.id}`)) continue;
            if (sent === GLOBAL_NAME_CHANGES_IN_GAME_MAX) break;

            rustplus.sendInGameMessage(client.intlGet(guildId, 'playerChangedNameGlobal', {
                oldName: change.from,
                newName: change.to
            }));
            sent += 1;
        }
        return sent;
    },

    /**
     *  The current Battlemetrics name of a player: the online name while the player is online. Offline, the newer of
     *  the name when last seen online and the players since the wipe: that list is cached (and kept when a refresh
     *  fails), a list fetched before the logout would undo a rename seen online and report it back and forth.
     *  @param {number|null|undefined} sinceWipeFetchedAt When the players since the wipe were fetched (ms).
     *  @return {string|null}
     */
    currentBattlemetricsName: function (bmInstance, sinceWipe, playerId, sinceWipeFetchedAt = null) {
        const seen = (bmInstance.players && Object.prototype.hasOwnProperty.call(bmInstance.players, playerId)) ?
            bmInstance.players[playerId] : null;
        const seenName = (seen && seen.name) ? seen.name : null;
        if (seenName && seen.status === true) return seenName;

        const sinceWipePlayer = (sinceWipe || []).find(e => e && `${e.id}` === `${playerId}`);
        const sinceWipeName = (sinceWipePlayer && sinceWipePlayer.name) ? sinceWipePlayer.name : null;

        const logout = (seen && seen.logoutDate) ? Date.parse(seen.logoutDate) : NaN;
        const seenIsNewer = Number.isFinite(logout) &&
            (!Number.isFinite(sinceWipeFetchedAt) || logout >= sinceWipeFetchedAt);
        if (seenName && seenIsNewer) return seenName;

        return sinceWipeName || seenName;
    },

    trackerNewNameDetected: async function (client, guildId, trackerId, battlemetricsId, oldName, newName) {
        const instance = client.getInstance(guildId);
        const trackerName = instance.trackers[trackerId].name;

        const title = client.intlGet(guildId, 'battlemetricsTrackerPlayerNameChanged');
        const description = `__**${client.intlGet(guildId, 'tracker')}:**__ ${trackerName}\n\n` +
            `__**${client.intlGet(guildId, 'old')}:**__ ${oldName}\n` +
            `__**${client.intlGet(guildId, 'new')}:**__ ${newName}`;

        await DiscordMessages.sendBattlemetricsEventMessage(guildId, battlemetricsId, title, description, null,
            instance.trackers[trackerId].everyone);
    },
}
