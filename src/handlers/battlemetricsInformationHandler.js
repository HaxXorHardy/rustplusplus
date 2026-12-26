/*
    Copyright (C) 2026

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

/*
    Information channel of the Battlemetrics-only mode (RPP_RUSTPLUS_ENABLED=false).

    The normal information messages are driven by the Rust+ polling/background loops of a connected server. Without
    Rust+ there is no such instance, so this handler updates the channel from the Battlemetrics rounds instead:
    only the server overview (Battlemetrics data), the manually configured team and the optional Battlemetrics online
    players are shown. Sections that come from the Rust+ API (map image, monuments, events) are removed.
*/

const BattlemetricsServer = require('../util/battlemetricsServer.js');
const DiscordMessages = require('../discordTools/discordMessages.js');
const ManualTeam = require('../util/manualTeam.js');
const RustPlusMode = require('../util/rustplusMode.js');

const contexts = new Map();

function contextFor(guildId) {
    let context = contexts.get(guildId);
    if (!context) {
        context = { guildId: guildId, serverId: null, lastInformationOrderCheckMs: undefined };
        contexts.set(guildId, context);
    }

    return context;
}

/* Keeps the stored names of manual team members in sync with their Battlemetrics profile. */
function syncTeamNames(client, guildId, instance, server, bmInstance) {
    if (!server || !bmInstance || !bmInstance.players || !Array.isArray(server.manualTeam)) return false;

    let changed = false;
    for (const member of server.manualTeam) {
        if (!member) continue;

        if (!member.playerId) {
            const resolvedId = ManualTeam.findPlayerIdByName(bmInstance, member.name);
            if (resolvedId !== null) {
                member.playerId = resolvedId;
                changed = true;
            }
        }

        if (!member.playerId) continue;

        const player = bmInstance.players[member.playerId];
        if (!player || !player.name) continue;

        if (member.name !== player.name) {
            member.name = player.name;
            changed = true;
        }
    }

    if (changed) client.setInstance(guildId, instance);
    return changed;
}

async function updateGuild(client, guildId) {
    if (!RustPlusMode.isDisabled()) return;

    const instance = client.getInstance(guildId);
    if (!instance) return;

    const serverId = instance.activeServer;
    const server = (serverId !== null && serverId !== undefined) ? instance.serverList[serverId] : null;
    const context = contextFor(guildId);
    context.serverId = serverId;

    /* Rust+ only sections never belong in the Battlemetrics overview. */
    for (const type of ['map', 'monument', 'event']) {
        await DiscordMessages.deleteInformationMessage(guildId, type);
    }

    if (!server) {
        for (const type of ['server', 'team', 'battlemetricsPlayers']) {
            await DiscordMessages.deleteInformationMessage(guildId, type);
        }
        return;
    }

    const bmId = (server.battlemetricsId !== null && server.battlemetricsId !== undefined) ?
        server.battlemetricsId : null;
    const bmInstance = (bmId !== null) ? client.battlemetricsInstances[bmId] : null;

    if (bmInstance && bmInstance.lastUpdateSuccessful) {
        /* Keep the server entry (title, image, description, connect) in sync with Battlemetrics. */
        const signature = (s) => JSON.stringify([s.title, s.description, s.img, s.url, s.connect]);
        const before = signature(server);
        const titleBefore = server.title;
        BattlemetricsServer.updateFromBattlemetrics(server, bmInstance);
        const metadataChanged = signature(server) !== before;
        if (metadataChanged) {
            client.setInstance(guildId, instance);
            await DiscordMessages.sendServerMessage(guildId, serverId);
        }

        /* A renamed server also renames its trackers' footer/title. */
        if (server.title !== titleBefore) {
            let trackersChanged = false;
            for (const [trackerId, tracker] of Object.entries(instance.trackers || {})) {
                if (tracker && tracker.battlemetricsId !== null &&
                    `${tracker.battlemetricsId}` === `${bmId}`) {
                    tracker.title = server.title;
                    trackersChanged = true;
                    await DiscordMessages.sendTrackerMessage(guildId, trackerId);
                }
            }
            if (trackersChanged) client.setInstance(guildId, instance);
        }

        syncTeamNames(client, guildId, instance, server, bmInstance);
    }

    await DiscordMessages.sendUpdateServerInformationMessage(context);
    await DiscordMessages.sendUpdateTeamInformationMessage(context);

    if (instance.generalSettings.displayInformationBattlemetricsAllOnlinePlayers &&
        bmInstance && bmInstance.lastUpdateSuccessful) {
        await DiscordMessages.sendUpdateBattlemetricsOnlinePlayersInformationMessage(context, bmId);
    }
    else {
        await DiscordMessages.deleteInformationMessage(guildId, 'battlemetricsPlayers');
    }

    await DiscordMessages.ensureInformationMessageOrder(context);
}

module.exports = {
    handler: async function (client, guildId) {
        try {
            await updateGuild(client, guildId);
        }
        catch (e) {
            const cap = (client && typeof client.intlGet === 'function') ?
                client.intlGet(null, 'warningCap') : 'WARNING';
            const log = (client && typeof client.log === 'function') ? client.log.bind(client) :
                (cap, text, level) => console.warn(text);
            log(cap, `The Battlemetrics information message of ${guildId} was not updated: ` +
                `${e && e.message ? e.message : e}`, 'warn');
        }
    },

    /* Used by /reset information and after a server is added or activated. */
    refresh: async function (client, guildId) {
        await module.exports.handler(client, guildId);
    },

    updateGuild: updateGuild,
};
