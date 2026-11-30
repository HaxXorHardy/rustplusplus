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
    The last name the bot saw of every player of a Battlemetrics server, kept in the runtime database. The players of
    a Battlemetrics instance only live in memory: after a restart the first name the bot saw was taken as it was, so a
    rename while the bot was down (deploys) was never reported. One row per player, written only when a player is new,
    renamed or logs in, so the database is not rewritten every minute.
*/

const getRuntimeDataStorage = require('./storage/getRuntimeDataStorage.js');

/* The rows are not per guild, a Battlemetrics instance serves all guilds. */
const GUILD_KEY = 'battlemetrics';
const KEY_PREFIX = 'playerName:';
/* Players not seen logging in for this long are forgotten. */
const FORGET_AFTER_MS = 180 * 24 * 60 * 60 * 1000;

function warn(text) {
    try {
        const Client = require('../structures/clientRegistry.js');
        if (Client.client && typeof Client.client.log === 'function') {
            Client.client.log(Client.client.intlGet(null, 'warningCap'), text, 'warn');
        }
    }
    catch (e) {
        /* Logging must not break the evaluation. */
    }
}

module.exports = {
    /**
     *  The stored names of the players of a server; forgets players not seen for half a year.
     *  @param {string|number} battlemetricsId
     *  @return {Map<string, string>|null} null when the database is not available.
     */
    load: function (battlemetricsId) {
        try {
            const storage = getRuntimeDataStorage();
            storage.deleteServerStatesWithPrefixOlderThan(GUILD_KEY, battlemetricsId, KEY_PREFIX,
                Date.now() - FORGET_AFTER_MS);

            const names = new Map();
            for (const state of storage.getServerStatesWithPrefix(GUILD_KEY, battlemetricsId, KEY_PREFIX)) {
                if (typeof state.value !== 'string') continue;
                names.set(state.stateKey.slice(KEY_PREFIX.length), state.value);
            }
            return names;
        }
        catch (e) {
            warn(`The Battlemetrics player names of ${battlemetricsId} could not be loaded: ${e && e.message ? e.message : e}`);
            return null;
        }
    },

    /**
     *  Stores the name of a player.
     *  @param {string|number} battlemetricsId
     *  @param {string} playerId
     *  @param {string} name
     */
    save: function (battlemetricsId, playerId, name) {
        try {
            getRuntimeDataStorage().setServerState(GUILD_KEY, battlemetricsId, `${KEY_PREFIX}${playerId}`, name);
        }
        catch (e) {
            warn(`The Battlemetrics player name of ${playerId} could not be stored: ${e && e.message ? e.message : e}`);
        }
    },
};
