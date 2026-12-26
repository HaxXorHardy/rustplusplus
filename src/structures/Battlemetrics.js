/*
    Copyright (C) 2023 Alexander Emanuelsson (alexemanuelol)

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

const Axios = require('axios');

const Client = require('./clientRegistry.js');
const Config = require('../../config');
const BattlemetricsNameStore = require('../util/battlemetricsNameStore.js');
const BattlemetricsTime = require('../util/battlemetricsTime.js');
const getStaticFilesStorage = require('../util/storage/getStaticFilesStorage.js');
const Utils = require('../util/utils.js');

const randomUsernamesData = getStaticFilesStorage().getDatasetObject('RandomUsernames');
const randomUsernames = Array.isArray(randomUsernamesData.RandomUsernames) ? randomUsernamesData.RandomUsernames : [];

const SERVER_LOG_SIZE = 1000;
const CONNECTION_LOG_SIZE = 1000;
const PLAYER_CONNECTION_LOG_SIZE = 100;
const NAME_CHANGE_LOG_SIZE = 100;
const TIME_PLAYED_CACHE_TTL_MS = 60 * 60 * 1000; /* 1 hour */
const TIME_PLAYED_DEFAULT_LIMIT = 100;
const SESSION_START_DEFAULT_LIMIT = 10;
const SESSION_START_RETRY_MS = 10 * 60 * 1000; /* 10 minutes */
/* A request without an answer must not hang its caller forever (the information messages waited on one for hours). */
const REQUEST_TIMEOUT_MS = 20 * 1000;
const PLAYERS_SINCE_WIPE_CACHE_TTL_MS = 10 * 60 * 1000; /* 10 minutes */
const TIME_PLAYED_RETRY_MS = 10 * 60 * 1000; /* 10 minutes */
const TIME_PLAYED_ROUND_BUDGET_MS = 2 * 60 * 1000; /* 2 minutes */
const RATE_LIMIT_BACKOFF_MS = 60 * 1000; /* 1 minute */

/* Every instance shares the one token, so a 429 of one server is the rate limit of all of them. */
let rateLimitedUntil = 0;

/*
    The last forced wipe at or before a time: the first Thursday of the month at 19:00 UK time, which is 18:00 UTC
    from April to October (summer time, first Thursdays are never near the switch) and 19:00 UTC otherwise.
    @param {number} now Time in ms.
    @returns {number} Time in ms.
*/
function lastForcedWipe(now) {
    const date = new Date(now);
    for (let back = 0; back < 2; back++) {
        const year = date.getUTCFullYear();
        const month = date.getUTCMonth() - back;
        const first = new Date(Date.UTC(year, month, 1));
        const day = 1 + ((4 - first.getUTCDay() + 7) % 7);
        const hour = (first.getUTCMonth() >= 3 && first.getUTCMonth() <= 9) ? 18 : 19;
        const wipe = Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), day, hour);
        if (wipe <= now) return wipe;
    }
    return null;
}

/*
    The reason a request failed, as it should appear in the log: the HTTP status of an answered error (429 rate limit,
    5xx of the API) or the network error code of a request that never got an answer.
    @param {object} error The error the Axios library rejected with.
    @returns {string}
*/
/*
    Battlemetrics reports the server status as a string ("online"/"offline") in the current API, older responses
    used a boolean. Normalize both so every consumer (embeds, tracker, overview) can test `=== true`.
*/
function normalizeServerStatus(status) {
    if (typeof status === 'boolean') return status;
    if (typeof status === 'number') return status === 1;
    if (typeof status === 'string') return status.trim().toLowerCase() === 'online';
    return false;
}

function describeRequestFailure(error) {
    if (!error) return 'unknown error';

    const status = (error.response && Number.isFinite(error.response.status)) ? error.response.status : null;
    if (status !== null) return `HTTP ${status}`;

    if (error.code) return `${error.code}`;

    return `${error.message}`;
}

class Battlemetrics {

    /**
     *  Constructor for the Battlemetrics Class.
     *  @param {number|null} id The id of the server, default null.
     *  @param {string|null} name The name of the server, default null.
     */
    constructor(id = null, name = null) {
        this._id = id;
        this._name = name;

        this._data = null;

        this._ready = false;
        this._updatedAt = null;
        this._lastUpdateSuccessful = null;
        this._rustmapsAvailable = null;
        this._streamerMode = true; /* Until proven otherwise */
        this._serverLog = [];
        this._connectionLog = [];

        this._players = new Object();

        this._newPlayers = [];          /* New players in the players variable, updates every evaluation call. (id) */
        this._loginPlayers = [];        /* Players that just logged in, updates every evaluation call. (id) */
        this._logoutPlayers = [];       /* Players that just logged out, updates every evaluation call. (id) */
        this._nameChangedPlayers = [];  /* Players that changed name, updates every evaluation call({id, from, to}) */
        this._onlinePlayers = [];       /* Players that are online, updates every evaluation call. (id) */
        this._offlinePlayers = [];      /* Player that are offline, updates every evaluation call. (id) */

        this._serverEvaluation = new Object();

        /*
            The last names of the players as stored on disk ({ playerId: name }), loaded by setup(); null keeps them
            in memory only. Renames found by the first evaluation (nothing is reported then) wait for the next one.
        */
        this._knownNames = null;
        this._pendingNameChanges = [];
        this.nameStore = BattlemetricsNameStore;

        this._timePlayedCache = new Object();    /* { [playerId]: { seconds, fetchedAt } } */
        this._timePlayedPending = new Object();
        this._timePlayedTried = new Object();    /* { [playerId]: timestamp of the last failed lookup } */

        this._playersSinceWipe = null;          /* { fetchedAt, since, players: [{ id, name, time }] } */
        this._playersSinceWipePending = null;

        this._sessionStartPending = new Object();   /* { [playerId]: true } */
        this._sessionStartTried = new Object();     /* { [playerId]: timestamp of the last failed lookup } */

        /* Init API parameter variables */

        this.server_name = null;
        this.server_address = null;
        this.server_ip = null;
        this.server_port = null;
        this.server_players = null;
        this.server_maxPlayers = null;
        this.server_rank = null;
        this.server_location = null;
        this.server_status = null;
        this.server_private = null;
        this.server_createdAt = null;
        this.server_updatedAt = null;
        this.server_portQuery = null;
        this.server_country = null;
        this.server_queryStatus = null;
        this.server_official = null;
        this.server_rust_type = null;
        this.server_map = null;
        this.server_environment = null;
        this.server_rust_build = null;
        this.server_rust_ent_cnt_i = null;
        this.server_rust_fps = null;
        this.server_rust_fps_avg = null;
        this.server_rust_gc_cl = null;
        this.server_rust_gc_mb = null;
        this.server_rust_hash = null;
        this.server_rust_headerimage = null;
        this.server_rust_mem_pv = null;
        this.server_rust_mem_ws = null;
        this.server_pve = null;
        this.server_rust_uptime = null;
        this.server_rust_url = null;
        this.server_rust_world_seed = null;
        this.server_rust_world_size = null;
        this.server_rust_description = null;
        this.server_rust_modded = null;
        this.server_rust_queued_players = null;
        this.server_rust_gamemode = null;
        this.server_rust_born = null;
        this.server_rust_last_seed_change = null;
        this.server_rust_last_wipe = null;
        this.server_rust_last_wipe_ent = null;
        this.server_serverSteamId = null;
        this.map_url = null;
        this.map_thumbnailUrl = null;
        this.map_monuments = null;
        this.map_barren = null;
        this.map_updatedAt = null;
    }

    /***********************************************************************************
     *  Getters and Setters
     **********************************************************************************/

    get id() { return this._id; }
    set id(id) { this._id = id; }
    get name() { return this._name; }
    set name(name) { this._name = name; }
    get data() { return this._data; }
    set data(data) { this._data = data; }
    get ready() { return this._ready; }
    set ready(ready) { this._ready = ready; }
    get updatedAt() { return this._updatedAt; }
    set updatedAt(updatedAt) { this._updatedAt = updatedAt; }
    get lastUpdateSuccessful() { return this._lastUpdateSuccessful; }
    set lastUpdateSuccessful(lastUpdateSuccessful) { this._lastUpdateSuccessful = lastUpdateSuccessful; }
    get rustmapsAvailable() { return this._rustmapsAvailable; }
    set rustmapsAvailable(rustmapsAvailable) { this._rustmapsAvailable = rustmapsAvailable; }
    get streamerMode() { return this._streamerMode; }
    set streamerMode(streamerMode) { this._streamerMode = streamerMode; }
    get serverLog() { return this._serverLog; }
    set serverLog(serverLog) { this._serverLog = serverLog; }
    get connectionLog() { return this._connectionLog; }
    set connectionLog(connectionLog) { this._connectionLog = connectionLog; }
    get players() { return this._players; }
    set players(players) { this._players = players; }
    get newPlayers() { return this._newPlayers; }
    set newPlayers(newPlayers) { this._newPlayers = newPlayers; }
    get loginPlayers() { return this._loginPlayers; }
    set loginPlayers(loginPlayers) { this._loginPlayers = loginPlayers; }
    get logoutPlayers() { return this._logoutPlayers; }
    set logoutPlayers(logoutPlayers) { this._logoutPlayers = logoutPlayers; }
    get nameChangedPlayers() { return this._nameChangedPlayers; }
    set nameChangedPlayers(nameChangedPlayers) { this._nameChangedPlayers = nameChangedPlayers; }
    get onlinePlayers() { return this._onlinePlayers; }
    set onlinePlayers(onlinePlayers) { this._onlinePlayers = onlinePlayers; }
    get offlinePlayers() { return this._offlinePlayers; }
    set offlinePlayers(offlinePlayers) { this._offlinePlayers = offlinePlayers; }
    get serverEvaluation() { return this._serverEvaluation; }
    set serverEvaluation(serverEvaluation) { this._serverEvaluation = serverEvaluation; }

    /**
     *  Construct the Battlemetrics API call for searching servers by name.
     *  @param {string} name The name of the server.
     *  @return {string} The Battlemetrics API call string.
     */
    SEARCH_SERVER_NAME_API_CALL(name) {
        /* Server names contain spaces, brackets and pipes, they have to be escaped in the query. */
        return `https://api.battlemetrics.com/servers?filter[search]=${encodeURIComponent(name)}&filter[game]=rust`;
    }

    /**
     *  Construct the Battlemetrics API call for getting server data.
     *  @param {number} id The id of the server.
     *  @return {string} The Battlemetrics API call string.
     */
    GET_SERVER_DATA_API_CALL(id) {
        return `https://api.battlemetrics.com/servers/${id}?include=player`;
    }

    /**
     *  Construct the Battlemetrics API call for getting profile data.
     *  @param {number} id The id of the player.
     *  @return {string} The Battlemetrics API call string.
     */
    GET_PROFILE_DATA_API_CALL(id) {
        return `https://api.battlemetrics.com/players/${id}?include=identifier`;
    }

    /**
     *  Construct the Battlemetrics API call for getting a player with the servers included.
     *  Every included server carries meta.timePlayed, the time the player spent on that server.
     *  @param {number} id The id of the player.
     *  @return {string} The Battlemetrics API call string.
     */
    GET_PLAYER_API_CALL(id) {
        return `https://api.battlemetrics.com/players/${id}?include=server`;
    }

    /**
     *  Construct the Battlemetrics API call for getting the sessions of a player on a server.
     *
     *  The server request only carries the current session in its player metadata when Battlemetrics tracks the server
     *  with its own agent. The session history reports the same sessions for every server, so it is the source for the
     *  servers without that metadata.
     *
     *  @param {number} playerId The id of the player.
     *  @param {number} serverId The id of the server.
     *  @return {string} The Battlemetrics API call string.
     */
    GET_PLAYER_SESSIONS_API_CALL(playerId, serverId) {
        return `https://api.battlemetrics.com/players/${playerId}/relationships/sessions` +
            `?filter[servers]=${serverId}&page[size]=5&fields[session]=start,stop`;
    }

    /**
     *  Construct the Battlemetrics API call for getting most time played data.
     *  @param {number} id The id of the server.
     *  @param {number} days The number of days before today to look.
     *  @return {string} The Battlemetrics API call string.
     */
    GET_SERVER_MOST_TIME_PLAYED_API_CALL(id, days = null) {
        let period = 'AT'; /* All-time if days are not provided */
        if (days !== null) {
            const now = new Date().toISOString();
            const daysAgo = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
            period = `${daysAgo}:${now}`
        }

        return `https://api.battlemetrics.com/servers/${id}/relationships/leaderboards/time?filter[period]=${period}`;
    }

    /**
     *  Construct the Battlemetrics API call for the players with the most time played on the server since a time.
     *  @param {number} id The id of the server.
     *  @param {number} since Time in ms.
     *  @return {string} The Battlemetrics API call string.
     */
    GET_SERVER_TIME_PLAYED_SINCE_API_CALL(id, since) {
        return `https://api.battlemetrics.com/servers/${id}/relationships/leaderboards/time` +
            `?filter[period]=${new Date(since).toISOString()}:${new Date().toISOString()}&page[size]=100`;
    }

    /**
     *  Construct the Battlemetrics player profile URL.
     *  @param {number} id The id of the player.
     *  @return {string} The Battlemetrics player profile URL.
     */
    GET_BATTLEMETRICS_PLAYER_URL(id) {
        return `https://www.battlemetrics.com/players/${id}`;
    }

    /***********************************************************************************
     *  Private methods
     **********************************************************************************/

    /**
     *  Request a get call from the Axios library.
     *  @param {string} api_call The request api call string.
     *  @return {object} The response from Axios library.
     */
    async #request(api_call) {
        if (!Config.battlemetrics.enabled) return null;

        try {
            return await Axios.get(api_call, {
                timeout: REQUEST_TIMEOUT_MS,
                headers: {
                    Authorization: `Bearer ${Config.battlemetrics.token.trim()}`,
                },
            });
        }
        catch (e) {
            /*
                The reason of a failed request is what the log needs: 429 means the rate limit was hit, ECONNRESET or
                ETIMEDOUT mean the API could not be reached. Without it the request just failed for 'no reason'.
            */
            return {
                status: (e && e.response && Number.isFinite(e.response.status)) ? e.response.status : null,
                reason: describeRequestFailure(e),
            };
        }
    }

    /**
     *  Parse the data from a most time played api call.
     *  @param {object} data The data to be parsed.
     *  @return {object} The parsed data object.
     */
    #parseMostTimePlayedApiResponse(data) {
        const parsed = new Object();
        parsed['players'] = [];

        if (!data || !Array.isArray(data.data)) return parsed;

        for (const entity of data.data) {
            if (!entity || entity.type !== 'leaderboardPlayer' || !entity.attributes) continue;

            const player = new Object();
            player['id'] = entity.id;
            player['name'] = Utils.removeInvisibleCharacters(entity.attributes.name);
            player['time'] = entity.attributes.value;
            player['rank'] = entity.attributes.rank;
            player['url'] = this.GET_BATTLEMETRICS_PLAYER_URL(entity.id);

            parsed['players'].push(player);
        }

        if (data.links && data.links.hasOwnProperty('next')) {
            parsed['next'] = data.links.next;
        }

        return parsed;
    }

    /**
     *  Parse the data from a profile data api call.
     *  @param {object} data The data to be parsed.
     *  @return {object} The parsed data object.
     */
    #parseProfileDataApiResponse(data) {
        const parsed = [];

        for (const name of data.included) {
            if (name.type !== 'identifier') continue;
            if (!name.hasOwnProperty('attributes')) continue;
            if (!name['attributes'].hasOwnProperty('type')) continue;
            if (name['attributes']['type'] !== 'name') continue;
            if (!name['attributes'].hasOwnProperty('identifier')) continue;
            if (!name['attributes'].hasOwnProperty('lastSeen')) continue;

            parsed.push({
                'name': name['attributes']['identifier'],
                'lastSeen': name['attributes']['lastSeen']
            });
        }

        return parsed;
    }

    /**
     *  Update the server log of the server.
     *  @param {object} data Types 0 = Online, 1 = Offline. And time in iso format.
     */
    #updateServerLog(data) {
        if (this.serverLog.length === SERVER_LOG_SIZE) {
            this.serverLog.pop();
        }
        this.serverLog.unshift(data);
    }

    /**
     *  Update the connection log of a player.
     *  @param {number} id The id of the player.
     *  @param {object} data Types 0 = Login, 1 = Logout. And time in iso format.
     */
    #updateConnectionLog(id, data) {
        if (!this.players.hasOwnProperty(id)) return;

        if (this.players[id]['connectionLog'].length === PLAYER_CONNECTION_LOG_SIZE) {
            this.players[id]['connectionLog'].pop();
        }
        this.players[id]['connectionLog'].unshift(data);

        /* Add to server connection log of all players */
        if (this.connectionLog.length === CONNECTION_LOG_SIZE) {
            this.connectionLog.pop();
        }
        this.connectionLog.unshift({ id: id, data: data });
    }

    /**
     *  Update the name change history of a player.
     *  @param {number} id The id of the player.
     *  @param {object} data From and To names and time in iso format.
     */
    #updateNameChangeHistory(id, data) {
        if (!this.players.hasOwnProperty(id)) return;

        if (this.players[id]['nameChangeHistory'].length === NAME_CHANGE_LOG_SIZE) {
            this.players[id]['nameChangeHistory'].pop();
        }
        this.players[id]['nameChangeHistory'].unshift(data);
    }

    /**
     *  Evaluate if a server parameter have changed.
     *  @param {string} key The parameter key.
     *  @param {string} value1 The value of the current server setting.
     *  @param {string} value2 The value of the new server setting.
     */
    #evaluateServerParameter(key, value1, value2, firstTime) {
        if (firstTime) return;

        let isDifferent = false;
        if (Array.isArray(value1) || Array.isArray(value2)) {
            /* map_monuments is null while Battlemetrics has no rust_maps data: null against an array is a change. */
            if (!Array.isArray(value1) || !Array.isArray(value2)) {
                isDifferent = true;
            }
            else if (value1.length != value2.length || !value1.every(function (u, i) { return u === value2[i] })) {
                isDifferent = true;
            }
        }
        else {
            if (value1 !== value2) {
                isDifferent = true;
            }
        }

        if (isDifferent) {
            this.serverEvaluation[key] = { from: value1, to: value2 }

            const time = new Date().toISOString();
            this.#updateServerLog({ key: key, from: value1, to: value2, time: time });
        }
    }

    /**
     *  Format the time from timestamp to now [seconds,HH:MM].
     *  @param {string} timestamp The timestamp from before.
     *  @return {Array} index 0: seconds, index 1: The formatted time, null if invalid.
     */
    #formatTime(timestamp) {
        const date = new Date(timestamp);
        const now = Date.now();
        const diffMs = now - date;
        const diffHours = Math.floor(diffMs / (1000 * 60 * 60));
        const diffMinutes = Math.floor((diffMs / (1000 * 60)) % 60);
        const hoursStr = diffHours.toString().padStart(2, '0');
        const minutesStr = diffMinutes.toString().padStart(2, '0');
        return [parseInt(diffMs / 1000), `${hoursStr}:${minutesStr}`];
    }

    /***********************************************************************************
     *  Public methods
     **********************************************************************************/

    /**
     *  Request the data part of an API call.
     *  @param {string} api_call The request api call string.
     *  @return {(object|null)} The response data.
     */
    async request(api_call) {
        if (!Config.battlemetrics.enabled || this.id === null) return null;

        const response = await this.#request(api_call);
        if (response === null) return null;

        if (response.status !== 200) {
            if (response.status === 429) rateLimitedUntil = Date.now() + RATE_LIMIT_BACKOFF_MS;
            Client.client.log(Client.client.intlGet(null, 'errorCap'),
                Client.client.intlGet(null, 'battlemetricsApiRequestFailed', {
                    api_call: `${api_call} (${response.reason === undefined ? 'unknown error' : response.reason})`,
                }), 'error');
            return null;
        }

        return response.data;
    }

    /**
     *  Setup the Battlemetrics instance based on the id or name of the server.
     *  This will update the instance for the first time with server data and
     *  decide if the server is streamer mode or not.
     */
    async setup() {
        if (!Config.battlemetrics.enabled) return;

        if (this.id === null && this.name === null) {
            Client.client.log(Client.client.intlGet(null, 'errorCap'),
                Client.client.intlGet(null, 'battlemetricsIdAndNameMissing'), 'error');
            return;
        }

        if (this.id === null && this.name !== null) {
            this.id = await this.getServerIdFromName(this.name);
            if (!this.id) return;
        }

        await this.updateStreamerMode();

        this.loadKnownNames();

        this.lastUpdateSuccessful = true;
        await this.evaluation(null, true);
    }

    /**
     *  Loads the last names of the players stored on disk, the baseline for renames across a restart.
     */
    loadKnownNames() {
        if (this.id === null) return;
        this._knownNames = this.nameStore.load(this.id);
    }

    /**
     *  Stores the name of a player on disk when it is new or changed, or always with force (a login: keeps the
     *  player from being forgotten).
     */
    #rememberName(id, name, force = false) {
        if (this._knownNames === null) return;

        const key = `${id}`;
        if (!force && this._knownNames.get(key) === name) return;

        this._knownNames.set(key, name);
        this.nameStore.save(this.id, key, name);
    }

    /**
     *  Sends a request to get most time played data 30 days back and from that
     *  evaluate if the names are part of the "streamer mode names"-list or not.
     *  If any name can't be found in the "streamer mode names"-list, streamerMode
     *  flag will be set to false.
     */
    async updateStreamerMode() {
        const data = await this.request(this.GET_SERVER_MOST_TIME_PLAYED_API_CALL(this.id, 30));
        if (!data) return;

        const parsed = this.#parseMostTimePlayedApiResponse(data);
        for (const player of parsed.players) {
            if (!randomUsernames.includes(player.name)) this.streamerMode = false;
        }
    }

    /**
     *  The last wipe of the server: the one the server reports, but never before the last forced wipe (every server
     *  is wiped then, a date before it is out of date). The forced wipe when the server reports none.
     *  @return {number} Time in ms.
     */
    getLastWipeTime() {
        const now = Date.now();
        const forced = lastForcedWipe(now);
        const reported = this.server_rust_last_wipe ? Date.parse(this.server_rust_last_wipe) : NaN;
        if (Number.isFinite(reported) && reported <= now && (forced === null || reported >= forced)) return reported;
        return forced;
    }

    /**
     *  The players with the most time played on the server since the last wipe (up to 100, most time first), kept
     *  for 10 minutes. One request at a time; null when Battlemetrics did not answer.
     *  @return {Promise<Array|null>} [{ id, name, time }]
     */
    async getPlayersSinceWipe() {
        const since = this.getLastWipeTime();
        const cached = this._playersSinceWipe;
        if (cached && cached.since === since && Date.now() - cached.fetchedAt < PLAYERS_SINCE_WIPE_CACHE_TTL_MS) {
            return cached.players;
        }
        if (this._playersSinceWipePending) return this._playersSinceWipePending;

        this._playersSinceWipePending = (async () => {
            try {
                const data = await this.request(this.GET_SERVER_TIME_PLAYED_SINCE_API_CALL(this.id, since));
                if (!data || !Array.isArray(data.data)) return null;

                const players = this.#parseMostTimePlayedApiResponse(data).players
                    .map(e => ({ id: `${e.id}`, name: e.name, time: e.time }));
                this._playersSinceWipe = { fetchedAt: Date.now(), since: since, players: players };
                return players;
            }
            finally {
                this._playersSinceWipePending = null;
            }
        })();
        return this._playersSinceWipePending;
    }

    /**
     *  The players since the last wipe as they were last fetched (also when older than 10 minutes), or null.
     *  @return {Array|null} [{ id, name, time }]
     */
    getCachedPlayersSinceWipe() {
        return this._playersSinceWipe ? this._playersSinceWipe.players : null;
    }

    /** When the cached players since the last wipe were fetched (ms), or null. */
    get playersSinceWipeFetchedAt() {
        return this._playersSinceWipe ? this._playersSinceWipe.fetchedAt : null;
    }

    /**
     *  Get the id of a server based on the name of that server.
     *  @param {string} name The name of the server.
     *  @return {number|null} The id of the server.
     */
    async getServerIdFromName(name) {
        if (!Config.battlemetrics.enabled) return null;

        /* SEARCH_SERVER_NAME_API_CALL escapes the name, encoding it here as well made the search look for '%20'. */
        const search = this.SEARCH_SERVER_NAME_API_CALL(name);
        const response = await this.#request(search);
        if (response === null) return null;

        if (response.status !== 200) {
            Client.client.log(Client.client.intlGet(null, 'errorCap'),
                Client.client.intlGet(null, 'battlemetricsApiRequestFailed', {
                    api_call: `${search} (${response.reason === undefined ? 'unknown error' : response.reason})`,
                }), 'error');
            return null;
        }

        /* Find the correct server. */
        for (const server of response.data.data) {
            if (server.attributes.name === name) {
                return server.id;
            }
        }

        return null;
    }

    /**
     *  Get the profile data of a player.
     *  @param {id} id The id of the player.
     *  @return {object|null} The profile data object of the player.
     */
    async getProfileData(playerId) {
        const data = await this.request(this.GET_PROFILE_DATA_API_CALL(playerId));
        if (!data) return [];

        return this.#parseProfileDataApiResponse(data);
    }

    /**
     *  Evaluate the server data to check for changes.
     *  @param {bool} firstTime True if it is the first time evaluating, else false.
     *  @return {bool|null} null if id is not set, false if something went wrong, true if successful.
     */
    async evaluation(data = null, firstTime = false) {
        if (!Config.battlemetrics.enabled || this.id === null) return null;

        if (data === null) {
            data = await this.request(this.GET_SERVER_DATA_API_CALL(this.id));
        }

        if (!data || !data.data || !data.data.attributes) {
            this.lastUpdateSuccessful = false;
            Client.client.log(Client.client.intlGet(null, 'errorCap'),
                Client.client.intlGet(null, 'battlemetricsFailedToUpdate', { server: this.id }), 'error');
            return false;
        }

        this.lastUpdateSuccessful = true;
        this.data = data;

        const time = new Date().toISOString();
        this.updatedAt = time;

        /* Server parameter evaluation */

        const attributes = data.data.attributes;
        this.serverEvaluation = new Object();
        this.#evaluateServerParameter('server_name', this.server_name, attributes.name, firstTime);
        this.#evaluateServerParameter('server_address', this.server_address, attributes.address, firstTime);
        this.#evaluateServerParameter('server_ip', this.server_ip, attributes.ip, firstTime);
        this.#evaluateServerParameter('server_port', this.server_port, attributes.port, firstTime);
        this.#evaluateServerParameter('server_players', this.server_players, attributes.players, firstTime);
        this.#evaluateServerParameter('server_maxPlayers', this.server_maxPlayers, attributes.maxPlayers, firstTime);
        this.#evaluateServerParameter('server_rank', this.server_rank, attributes.rank, firstTime);
        this.#evaluateServerParameter('server_location', this.server_location, attributes.location, firstTime);
        this.#evaluateServerParameter('server_status', this.server_status,
            normalizeServerStatus(attributes.status), firstTime);
        this.#evaluateServerParameter('server_private', this.server_private, attributes.private, firstTime);
        this.#evaluateServerParameter('server_createdAt', this.server_createdAt, attributes.createdAt, firstTime);
        this.#evaluateServerParameter('server_updatedAt', this.server_updatedAt, attributes.updatedAt, firstTime);
        this.#evaluateServerParameter('server_portQuery', this.server_portQuery, attributes.portQuery, firstTime);
        this.#evaluateServerParameter('server_country', this.server_country, attributes.country, firstTime);
        this.#evaluateServerParameter('server_queryStatus', this.server_queryStatus, attributes.queryStatus, firstTime);

        const details = attributes.details || {};
        this.#evaluateServerParameter('server_official', this.server_official, details.official, firstTime);
        this.#evaluateServerParameter('server_rust_type', this.server_rust_type, details.rust_type, firstTime);
        this.#evaluateServerParameter('server_map', this.server_map, details.map, firstTime);
        this.#evaluateServerParameter('server_environment', this.server_environment, details.environment, firstTime);
        this.#evaluateServerParameter('server_rust_build', this.server_rust_build, details.rust_build, firstTime);
        this.#evaluateServerParameter('server_rust_ent_cnt_i', this.server_rust_ent_cnt_i,
            details.rust_ent_cnt_i, firstTime);
        this.#evaluateServerParameter('server_rust_fps', this.server_rust_fps, details.rust_fps, firstTime);
        this.#evaluateServerParameter('server_rust_fps_avg', this.server_rust_fps_avg, details.rust_fps_avg, firstTime);
        this.#evaluateServerParameter('server_rust_gc_cl', this.server_rust_gc_cl, details.rust_gc_cl, firstTime);
        this.#evaluateServerParameter('server_rust_gc_mb', this.server_rust_gc_mb, details.rust_gc_mb, firstTime);
        this.#evaluateServerParameter('server_rust_hash', this.server_rust_hash, details.rust_hash, firstTime);
        this.#evaluateServerParameter('server_rust_headerimage', this.server_rust_headerimage,
            details.rust_headerimage, firstTime);
        this.#evaluateServerParameter('server_rust_mem_pv', this.server_rust_mem_pv, details.rust_mem_pv, firstTime);
        this.#evaluateServerParameter('server_rust_mem_ws', this.server_rust_mem_ws, details.rust_mem_ws, firstTime);
        this.#evaluateServerParameter('server_pve', this.server_pve, details.pve, firstTime);
        this.#evaluateServerParameter('server_rust_uptime', this.server_rust_uptime, details.rust_uptime, firstTime);
        this.#evaluateServerParameter('server_rust_url', this.server_rust_url, details.rust_url, firstTime);
        this.#evaluateServerParameter('server_rust_world_seed', this.server_rust_world_seed,
            details.rust_world_seed, firstTime);
        this.#evaluateServerParameter('server_rust_world_size', this.server_rust_world_size,
            details.rust_world_size, firstTime);
        this.#evaluateServerParameter('server_rust_description', this.server_rust_description,
            details.rust_description, firstTime);
        this.#evaluateServerParameter('server_rust_modded', this.server_rust_modded, details.rust_modded, firstTime);
        this.#evaluateServerParameter('server_rust_queued_players', this.server_rust_queued_players,
            details.rust_queued_players, firstTime);
        this.#evaluateServerParameter('server_rust_gamemode', this.server_rust_gamemode,
            details.rust_gamemode, firstTime);
        this.#evaluateServerParameter('server_rust_born', this.server_rust_born, details.rust_born, firstTime);
        this.#evaluateServerParameter('server_rust_last_seed_change', this.server_rust_last_seed_change,
            details.rust_last_seed_change, firstTime);
        this.#evaluateServerParameter('server_rust_last_wipe', this.server_rust_last_wipe,
            details.rust_last_wipe, firstTime);
        this.#evaluateServerParameter('server_rust_last_wipe_ent', this.server_rust_last_wipe_ent,
            details.rust_last_wipe_ent, firstTime);
        this.#evaluateServerParameter('server_serverSteamId', this.server_serverSteamId,
            details.serverSteamId, firstTime);

        const rustMaps = details.rust_maps;
        if (rustMaps) {
            this.#evaluateServerParameter('map_url', this.map_url, rustMaps.url, firstTime);
            this.#evaluateServerParameter('map_thumbnailUrl', this.map_thumbnailUrl, rustMaps.thumbnailUrl, firstTime);
            this.#evaluateServerParameter('map_monuments', this.map_monuments, rustMaps.monuments, firstTime);
            this.#evaluateServerParameter('map_barren', this.map_barren, rustMaps.barren, firstTime);
            this.#evaluateServerParameter('map_updatedAt', this.map_updatedAt, rustMaps.updatedAt, firstTime);
        }

        /* Players evaluation */

        this.newPlayers = [];
        this.loginPlayers = [];
        this.logoutPlayers = [];
        /* The handler does not report the first evaluation: its renames are reported with the next one. */
        const carriedNameChanges = this._pendingNameChanges;
        this._pendingNameChanges = [];
        this.nameChangedPlayers = firstTime ? [] : carriedNameChanges;
        const nameChanges = firstTime ? this._pendingNameChanges : this.nameChangedPlayers;
        /* Stored only now that they are reported: a restart before that finds them again. */
        if (!firstTime) {
            for (const change of carriedNameChanges) this.#rememberName(change.id, change.to);
        }
        const prevOnlinePlayers = this.onlinePlayers;
        this.onlinePlayers = [];
        this.offlinePlayers = [];

        const included = Array.isArray(data.included) ? data.included : [];
        for (const entity of included) {
            if (!entity || entity.type !== 'player' || !entity.attributes) continue;
            const metadata = (entity.meta && Array.isArray(entity.meta.metadata)) ? entity.meta.metadata : [];

            const name = Utils.removeInvisibleCharacters(entity.attributes.name);

            if (!randomUsernames.includes(name)) this.streamerMode = false;

            /**
             * Attributes description from Battlemetrics API Documentation
             *
             *  id              Unique identifier of player.
             *  name            The most recent name the player was seen using.
             *  private         True if this is a private profile. Private profiles disable public profiles
             *                  and remove the player from search and player lists.
             *  positiveMatch   Players with positiveMatch set to true will only match with a guaranteed
             *                  unique identifier.
             *  createdAt       When player was created.
             *  updatedAt       When player was last updated
             *  firstTime       True when this is the first time the player has been seen on the associated
             *                  server.
             */

            if (!this.players.hasOwnProperty(entity.id)) {  /* New Player */
                this.players[entity.id] = new Object();

                /* From Battlemetrics */
                this.players[entity.id]['id'] = entity.id;
                this.players[entity.id]['name'] = name;
                this.players[entity.id]['private'] = entity.attributes.private;
                this.players[entity.id]['positiveMatch'] = entity.attributes.positiveMatch;
                this.players[entity.id]['createdAt'] = entity.attributes.createdAt;
                this.players[entity.id]['updatedAt'] = entity.attributes.updatedAt;
                const firstTimeVar = metadata.find(e => e && e.key === 'firstTime');
                if (firstTimeVar) this.players[entity.id]['firstTime'] = firstTimeVar.value;

                /* Other */
                this.players[entity.id]['url'] = this.GET_BATTLEMETRICS_PLAYER_URL(entity.id);
                this.players[entity.id]['status'] = true;
                this.players[entity.id]['nameChangeHistory'] = [];
                this.players[entity.id]['connectionLog'] = [];
                this.players[entity.id]['logoutDate'] = null;

                /* A player that is online on the first evaluation was already online before this instance existed. */
                this.players[entity.id]['onlineSince'] = firstTime ? null : time;

                if (!firstTime) this.#updateConnectionLog(entity.id, { type: 0, time: time }); /* 0 = Login event */

                /* New in memory, but maybe known from before a restart under another name. */
                const known = this._knownNames !== null ? this._knownNames.get(`${entity.id}`) : undefined;
                const bothRandom = randomUsernames.includes(known) && randomUsernames.includes(name);
                if (known !== undefined && known !== name && !bothRandom) {
                    nameChanges.push({ id: entity.id, from: known, to: name });
                    this.#updateNameChangeHistory(entity.id, { from: known, to: name, time: time });
                    /* A rename of the first evaluation is stored when it is reported (next evaluation). */
                    if (!firstTime) this.#rememberName(entity.id, name, true);
                }
                else {
                    /* At startup only new players are written, later every login refreshes the row. */
                    this.#rememberName(entity.id, name, !firstTime);
                }

                this.newPlayers.push(entity.id);
            }
            else {  /* Existing Player */
                /* From Battlemetrics */
                this.players[entity.id]['id'] = entity.id;
                if (this.players[entity.id]['name'] !== name) {
                    nameChanges.push({
                        id: entity.id,
                        from: this.players[entity.id]['name'],
                        to: name
                    });
                    this.#updateNameChangeHistory(entity.id, {
                        from: this.players[entity.id]['name'],
                        to: name,
                        time: time
                    });
                    this.players[entity.id]['name'] = name;
                    this.#rememberName(entity.id, name);
                }
                this.players[entity.id]['private'] = entity.attributes.private;
                this.players[entity.id]['positiveMatch'] = entity.attributes.positiveMatch;
                this.players[entity.id]['createdAt'] = entity.attributes.createdAt;
                this.players[entity.id]['updatedAt'] = entity.attributes.updatedAt;
                const firstTime = metadata.find(e => e && e.key === 'firstTime');
                if (firstTime) this.players[entity.id]['firstTime'] = firstTime.value;

                /* Other */
                this.players[entity.id]['url'] = this.GET_BATTLEMETRICS_PLAYER_URL(entity.id);
                if (this.players[entity.id]['status'] === false) {
                    this.players[entity.id]['status'] = true;
                    this.players[entity.id]['onlineSince'] = time;
                    delete this._sessionStartTried[entity.id];  /* A new session, look its start up again. */
                    this.#updateConnectionLog(entity.id, { type: 0, time: time }); /* 0 = Login event */
                    this.#rememberName(entity.id, name, true);
                    this.loginPlayers.push(entity.id);
                }
            }

            /* The length of the current session is part of the metadata of the server request. */
            this.players[entity.id]['sessionTime'] = BattlemetricsTime.getSessionSeconds(entity.meta);

            this.onlinePlayers.push(entity.id);
        }

        const offlinePlayers = prevOnlinePlayers.filter(e => !this.onlinePlayers.includes(e));
        for (const id of offlinePlayers) {
            this.players[id]['status'] = false;
            this.players[id]['logoutDate'] = time;
            this.players[id]['onlineSince'] = null;
            delete this._sessionStartTried[id];
            this.#updateConnectionLog(id, { type: 1, time: time }); /* 1 = Logout event */
            this.logoutPlayers.push(id);
        }

        for (const [playerId, content] of Object.entries(this.players)) {
            if (content['status'] === false) this.offlinePlayers.push(playerId);
        }

        this.update(data);

        /* Servers without session data in the response get it from the session history (rate limited). */
        await this.warmSessionStarts();

        return true;
    }

    /**
     *  Update all parameters with fresh data.
     *  @param {object} data The data to update with.
     */
    update(data) {
        this.ready = true;
        this.id = data.data.id;

        const attributes = data.data.attributes;
        this.server_name = attributes.name;
        this.server_address = attributes.address;
        this.server_ip = attributes.ip;
        this.server_port = attributes.port;
        this.server_players = attributes.players;
        this.server_maxPlayers = attributes.maxPlayers;
        this.server_rank = attributes.rank;
        this.server_location = attributes.location;
        this.server_status = normalizeServerStatus(attributes.status);
        this.server_private = attributes.private;
        this.server_createdAt = attributes.createdAt;
        this.server_updatedAt = attributes.updatedAt;
        this.server_portQuery = attributes.portQuery;
        this.server_country = attributes.country;
        this.server_queryStatus = attributes.queryStatus;

        const details = attributes.details || {};
        this.server_official = details.official;
        this.server_rust_type = details.rust_type;
        this.server_map = details.map;
        this.server_environment = details.environment;
        this.server_rust_build = details.rust_build;
        this.server_rust_ent_cnt_i = details.rust_ent_cnt_i;
        this.server_rust_fps = details.rust_fps;
        this.server_rust_fps_avg = details.rust_fps_avg;
        this.server_rust_gc_cl = details.rust_gc_cl;
        this.server_rust_gc_mb = details.rust_gc_mb;
        this.server_rust_hash = details.rust_hash;
        this.server_rust_headerimage = details.rust_headerimage;
        this.server_rust_mem_pv = details.rust_mem_pv;
        this.server_rust_mem_ws = details.rust_mem_ws;
        this.server_pve = details.pve;
        this.server_rust_uptime = details.rust_uptime;
        this.server_rust_url = details.rust_url;
        this.server_rust_world_seed = details.rust_world_seed;
        this.server_rust_world_size = details.rust_world_size;
        this.server_rust_description = details.rust_description;
        this.server_rust_modded = details.rust_modded;
        this.server_rust_queued_players = details.rust_queued_players;
        this.server_rust_gamemode = details.rust_gamemode;
        this.server_rust_born = details.rust_born;
        this.server_rust_last_seed_change = details.rust_last_seed_change;
        this.server_rust_last_wipe = details.rust_last_wipe;
        this.server_rust_last_wipe_ent = details.rust_last_wipe_ent;
        this.server_serverSteamId = details.serverSteamId;

        const rustMaps = details.rust_maps;
        if (rustMaps) {
            this.rustmapsAvailable = true;
            this.map_url = rustMaps.url;
            this.map_thumbnailUrl = rustMaps.thumbnailUrl;
            this.map_monuments = rustMaps.monuments;
            this.map_barren = rustMaps.barren;
            this.map_updatedAt = rustMaps.updatedAt;
        }
        else {
            this.rustmapsAvailable = false;
            this.map_url = null;
            this.map_thumbnailUrl = null;
            this.map_monuments = null;
            this.map_barren = null;
            this.map_updatedAt = null;
        }
    }

    /**
     *  The length of the current session (seconds) of a player.
     *
     *  The start of the running session is the source: the open session of the session history (or the login this
     *  instance observed itself), and the length is counted from it live. The 'time' metadata of the server request is
     *  not the session length (it differs from the running session by hours), so it is only a fallback for a player
     *  whose session start is not known.
     *
     *  @param {string} playerId The id of the player to get the session length from.
     *  @return {number|null} The length of the current session in seconds, null when it is not known.
     */
    #getSessionSeconds(playerId) {
        if (!this.players.hasOwnProperty(playerId)) return null;

        const onlineSince = this.players[playerId]['onlineSince'];
        if (onlineSince) {
            const seconds = this.#formatTime(onlineSince)[0];
            if (Number.isFinite(seconds)) return seconds;
        }

        const sessionTime = this.players[playerId]['sessionTime'];
        return typeof (sessionTime) === 'number' ? sessionTime : null;
    }

    /**
     *  Get the online time (the length of the current session) of a player.
     *
     *  lastUpdateSuccessful is deliberately not checked here. The flag only says that the latest request failed, not
     *  that the data is unusable: the session of the last successful request is one cycle old at worst, which is much
     *  better than blanking the time of every player because of a single error response.
     *
     *  @param {string} playerId The id of the player to get online time from.
     *  @return {Array} index 0: seconds online, index 1: The formatted online time of a player.
     */
    getOnlineTime(playerId) {
        const seconds = this.#getSessionSeconds(playerId);

        return seconds !== null ? BattlemetricsTime.formatSeconds(seconds) : null;
    }

    /**
     *  Get the offline time of a player.
     *
     *  See getOnlineTime() for why lastUpdateSuccessful is not part of the check.
     *
     *  @param {string} playerId The id of the player to get offline time from.
     *  @return {Array} index 0: seconds offline, index 1: The formatted offline time of a player.
     */
    getOfflineTime(playerId) {
        if (!this.players.hasOwnProperty(playerId) || !this.players[playerId]['logoutDate']) {
            return null;
        }

        return this.#formatTime(this.players[playerId]['logoutDate']);
    }

    /**
     *  Get an array of online players ordered by the length of their current session.
     *  @return {Array} An array of online players ordered by the length of their current session.
     */
    getOnlinePlayerIdsOrderedByTime() {
        const unordered = [];
        for (const playerId of this.onlinePlayers) {
            const seconds = this.#getSessionSeconds(playerId);
            unordered.push([seconds !== null ? seconds : 0, playerId]);
        }
        let ordered = unordered.sort(function (a, b) { return b[0] - a[0] })
        return ordered.map(e => e[1]);
    }

    /**
     *  Get an array of offline players ordered by least time since online.
     *  @return {Array} An array of online players ordered by least time since online.
     */
    getOfflinePlayerIdsOrderedByLeastTimeSinceOnline() {
        const unordered = [];
        for (const playerId of this.offlinePlayers) {
            const seconds = this.#formatTime(this.players[playerId]['logoutDate']);
            unordered.push([seconds !== null ? seconds[0] : 0, playerId]);
        }
        let ordered = unordered.sort(function (a, b) { return a[0] - b[0] })
        return ordered.map(e => e[1]);
    }

    /**
     *  Get the cached time played on this server (in seconds) of a player.
     *  @param {string} playerId The Battlemetrics player id.
     *  @return {number|null} The time played on this server in seconds or null when not cached.
     */
    getCachedTimePlayed(playerId) {
        const cached = this._timePlayedCache[playerId];
        return cached ? cached.seconds : null;
    }

    /**
     *  Get the time played on this server (in seconds) of a player, using the cache when fresh.
     *  @param {string} playerId The Battlemetrics player id.
     *  @return {number|null} The time played on this server in seconds or null when it could not be fetched.
     */
    async getTotalTimePlayed(playerId) {
        const cached = this._timePlayedCache[playerId];
        if (cached && (Date.now() - cached.fetchedAt) < TIME_PLAYED_CACHE_TTL_MS) {
            return cached.seconds;
        }

        const times = await this.fetchTimesPlayed(playerId);
        if (times === null) {
            this._timePlayedTried[playerId] = Date.now();
            return cached ? cached.seconds : null;
        }

        delete this._timePlayedTried[playerId];
        this._timePlayedCache[playerId] = {
            seconds: times.server,
            totalSeconds: times.total,
            fetchedAt: Date.now()
        };
        return times.server;
    }

    /**
     *  Get the cached time played on all Rust servers together (in seconds) of a player.
     *  Players Battlemetrics only matched by name (no RCON on the server) get the time on this server instead.
     *  @param {string} playerId The Battlemetrics player id.
     *  @return {number|null} The time played on all Rust servers in seconds or null when not cached.
     */
    getCachedRustTimePlayed(playerId) {
        const cached = this._timePlayedCache[playerId];
        return (cached && typeof (cached.totalSeconds) === 'number') ? cached.totalSeconds : null;
    }

    /**
     *  Fetch the time a player spent on this server and on all Rust servers together (in seconds).
     *  Battlemetrics reports it as meta.timePlayed of every server entry of the player, so one request gives both.
     *  The profile wide total of the time played statistics is deliberately not used: it sums every server and
     *  every name based match of a profile together, which produces numbers far beyond any real play time.
     *  @param {string} playerId The Battlemetrics player id.
     *  For a player only matched by name the total is the time on this server (see below).
     *  @return {object|null} { server, total } in seconds (each may be null) or null when nothing could be read.
     */
    async fetchTimesPlayed(playerId) {
        const player = await this.request(this.GET_PLAYER_API_CALL(playerId));
        if (!player || !Array.isArray(player.included)) return null;

        let server = null;
        let total = null;
        for (const entity of player.included) {
            if (entity.type !== 'server') continue;

            /* Only Rust servers count towards the total (a profile can carry servers of other games). */
            const game = (entity.relationships && entity.relationships.game && entity.relationships.game.data) ?
                entity.relationships.game.data.id : null;
            if (typeof (game) === 'string' && game !== 'rust') continue;

            const value = entity.meta ? entity.meta.timePlayed : null;
            if (typeof (value) !== 'number') continue;

            total = (total === null) ? value : total + value;
            if (String(entity.id) === String(this.id)) server = value;
        }

        /* Battlemetrics only knows the Steam id of a player on servers that share their RCON with it
         * (positiveMatch). On all other servers it matches players by name, so one record collects every
         * player of that name on hundreds of servers and its total is meaningless: use the server hours. */
        const positiveMatch = player.data && player.data.attributes ?
            player.data.attributes.positiveMatch === true : false;
        if (!positiveMatch) total = server;

        if (server === null && total === null) return null;
        return { server: server, total: total };
    }

    /**
     *  Fetch the time a player spent on this server (in seconds).
     *  @param {string} playerId The Battlemetrics player id.
     *  @return {number|null} The time played on this server in seconds or null.
     */
    async fetchTotalTimePlayed(playerId) {
        const times = await this.fetchTimesPlayed(playerId);
        return times ? times.server : null;
    }

    /**
     *  Fetch the start of the current session of a player on this server.
     *  @param {string} playerId The Battlemetrics player id.
     *  @return {string|null} The ISO timestamp the running session started at, null when there is none.
     */
    async fetchSessionStart(playerId) {
        const data = await this.request(this.GET_PLAYER_SESSIONS_API_CALL(playerId, this.id));
        if (!data || !Array.isArray(data.data)) return null;

        for (const entity of data.data) {
            if (entity.type !== 'session') continue;
            if (!entity.attributes || entity.attributes.stop !== null) continue;
            if (typeof (entity.attributes.start) !== 'string') continue;

            return entity.attributes.start;
        }

        return null;
    }

    /**
     *  Find the Battlemetrics player id of a player based on the name in the players list.
     *  @param {string} name The name of the player.
     *  @return {string|null} The Battlemetrics player id or null.
     */
    getPlayerIdByName(name) {
        if (typeof (name) !== 'string' || name === '') return null;

        for (const [playerId, player] of Object.entries(this.players)) {
            if (player['name'] === name) return playerId;
        }

        return null;
    }

    /**
     *  Warm the time played cache of the given player ids (rate limited).
     *  @param {Array} playerIds The Battlemetrics player ids to warm.
     *  @param {number} maxPerCall Maximum number of fetches per call.
     *  @param {number} deadline Time (ms) after which no further fetch is started.
     */
    async #warmTimePlayed(playerIds, maxPerCall, deadline) {
        if (!Config.battlemetrics.enabled) return;

        let fetched = 0;
        for (const playerId of playerIds) {
            if (fetched >= maxPerCall) break;
            /* A 429 or a slow API must not hold the round up for half an hour: the next round goes on. */
            if (Battlemetrics.isRateLimited() || Date.now() >= deadline) break;

            const cached = this._timePlayedCache[playerId];
            if (cached && (Date.now() - cached.fetchedAt) < TIME_PLAYED_CACHE_TTL_MS) continue;
            if (this._timePlayedPending.hasOwnProperty(playerId)) continue;

            const tried = this._timePlayedTried[playerId];
            if (tried && (Date.now() - tried) < TIME_PLAYED_RETRY_MS) continue;

            this._timePlayedPending[playerId] = true;
            try {
                await this.getTotalTimePlayed(playerId);
            }
            finally {
                delete this._timePlayedPending[playerId];
            }
            fetched += 1;
        }
    }

    /**
     *  Warm the time played cache of the currently online players (rate limited).
     *  @param {number} maxPerCall Maximum number of fetches per call.
     *  @param {number} deadline Time (ms) after which no further fetch is started.
     */
    async warmTimePlayedCache(maxPerCall = TIME_PLAYED_DEFAULT_LIMIT,
        deadline = Battlemetrics.timePlayedRoundDeadline()) {
        await this.#warmTimePlayed(this.onlinePlayers.slice(), maxPerCall, deadline);
    }

    /**
     *  Complete the start of the sessions this instance does not know yet (rate limited).
     *
     *  Only players without a known start are looked up: a login this instance saw itself is precise to one poll, and
     *  the session history gives the start of the running session (the metadata of the server request is not it).
     *
     *  @param {number} maxPerCall Maximum number of fetches per call.
     */
    async #warmSessionStarts(maxPerCall) {
        if (!Config.battlemetrics.enabled || this.lastUpdateSuccessful !== true) return;

        let fetched = 0;
        for (const playerId of this.onlinePlayers) {
            if (fetched >= maxPerCall) break;

            const player = this.players[playerId];
            if (!player) continue;
            if (player['onlineSince']) continue;
            if (this._sessionStartPending.hasOwnProperty(playerId)) continue;

            const tried = this._sessionStartTried[playerId];
            if (tried && (Date.now() - tried) < SESSION_START_RETRY_MS) continue;

            this._sessionStartPending[playerId] = true;
            try {
                const start = await this.fetchSessionStart(playerId);
                if (start !== null) {
                    this.players[playerId]['onlineSince'] = start;
                    delete this._sessionStartTried[playerId];
                }
                else {
                    this._sessionStartTried[playerId] = Date.now();
                }
            }
            finally {
                delete this._sessionStartPending[playerId];
            }
            fetched += 1;
        }
    }

    /**
     *  Complete the start of the sessions of the currently online players (rate limited).
     *  @param {number} maxPerCall Maximum number of fetches per call.
     */
    async warmSessionStarts(maxPerCall = SESSION_START_DEFAULT_LIMIT) {
        await this.#warmSessionStarts(maxPerCall);
    }

    /**
     *  Warm the time played cache of a set of players identified by their in-game name (rate limited).
     *  @param {Array} names The in-game names of the players.
     *  @param {number} maxPerCall Maximum number of fetches per call.
     *  @param {number} deadline Time (ms) after which no further fetch is started.
     */
    async warmTimePlayedCacheByNames(names, maxPerCall = TIME_PLAYED_DEFAULT_LIMIT,
        deadline = Battlemetrics.timePlayedRoundDeadline()) {
        const playerIds = [];
        for (const name of names) {
            const playerId = this.getPlayerIdByName(name);
            if (playerId !== null && !playerIds.includes(playerId)) playerIds.push(playerId);
        }

        await this.#warmTimePlayed(playerIds, maxPerCall, deadline);
    }

    /**
     *  True while the API answered 429 within the last minute (the token is shared by every instance).
     *  @return {boolean}
     */
    static isRateLimited() {
        return Date.now() < rateLimitedUntil;
    }

    /**
     *  Forget a 429 (tests).
     */
    static resetRateLimit() {
        rateLimitedUntil = 0;
    }

    /**
     *  The time after which a time played warming round starts no further fetch.
     *  @return {number} Time in ms.
     */
    static timePlayedRoundDeadline() {
        return Date.now() + TIME_PLAYED_ROUND_BUDGET_MS;
    }
}

Battlemetrics.normalizeServerStatus = normalizeServerStatus;

module.exports = Battlemetrics;
