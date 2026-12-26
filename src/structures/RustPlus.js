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

const Fs = require('fs');
const Path = require('path');
const RustPlusLib = require('@liamcottle/rustplus.js');
/* translate v3 is ESM only, require() of ESM (Node >= 22.12) returns the module namespace. */
const Translate = require('translate').default;

const Client = require('./clientRegistry.js');
const CallSite = require('../util/callSite.js');
const Config = require('../../config');
const Constants = require('../util/constants.js');
const Decay = require('../util/decay.js');
const DiscordEmbeds = require('../discordTools/discordEmbeds');
const DiscordMessages = require('../discordTools/discordMessages.js');
const DiscordVoice = require('../discordTools/discordVoice.js');
const DiscordTools = require('../discordTools/discordTools.js');
const InGameChatHandler = require('../handlers/inGameChatHandler.js');
const InstanceUtils = require('../util/instanceUtils.js');
const Languages = require('../util/languages.js');
const Logger = require('./Logger.js');
const Map = require('../util/map.js');
const Monuments = require('../util/monuments.js');
const getRuntimeDataStorage = require('../util/storage/getRuntimeDataStorage.js');
const ReconnectBackoff = require('../util/reconnectBackoff.js');
const RustPlusApi = require('../util/rustplusApi.js');
const RustPlusAuth = require('../util/rustplusAuth.js');
const RustPlusLite = require('../structures/RustPlusLite');
const TokenRecovery = require('../util/tokenRecovery.js');
const RustPlusMode = require('../util/rustplusMode.js');
const RustPlusSocket = require('../util/rustplusSocket.js');
const RustPlusSync = require('../util/rustplusSync.js');
const RustPlusTransport = require('../util/rustplusTransport.js');
const BotStatus = require('../util/botStatus.js');
const SwitchTimeouts = require('../util/switchTimeouts.js');
const TeamHandler = require('../handlers/teamHandler.js');
const Timer = require('../util/timer.js');

const TOKENS_LIMIT = 24;        /* Per player */
const TOKENS_REPLENISH = 3;     /* Per second */

/* One replenish step per second, and the longest a request waits for a free token. */
const TOKENS_REPLENISH_MS = 1000;
const TOKENS_WAIT_TIMEOUT_MS = 30 * 1000;

/*
    A rebuilt connection must not be triggered twice by the burst of not_found answers of the same dead socket.
*/
const CONNECTION_REBUILD_MIN_MS = 60 * 1000;

/*
    Subscribe one alarm: { ok, gone, reason }. gone when the server does not know the entity anymore (not_found:
    destroyed in game, or paired with another server). setSubscriptionAsync resolves with the error instead of throwing
    it, a throw is caught all the same. Shared by subscribeEntities and subscribeAlarm.
*/
async function subscribeAlarmEntity(rustplus, id) {
    let response;

    try {
        response = await rustplus.setSubscriptionAsync(`${id}`, true);
    }
    catch (e) {
        return { ok: false, gone: false, reason: e && e.message ? e.message : `${e}` };
    }

    if (response instanceof Error) return { ok: false, gone: false, reason: response.message };
    if (response && response.error) {
        return { ok: false, gone: `${response.error}`.includes('not_found'), reason: `${response.error}` };
    }

    return { ok: true, gone: false, reason: null };
}

class RustPlus extends RustPlusLib {
    /* The auto ON/OFF timers of switches and groups: per guild and server, they outlive a reconnect. */
    get currentSwitchTimeouts() { return SwitchTimeouts.of(this.guildId, this.serverId); }

    constructor(guildId, serverIp, appPort, steamId, playerToken, useFacepunchProxy = false) {
        super(serverIp, appPort, steamId, playerToken, useFacepunchProxy);

        this.serverId = `${this.server}-${this.port}`;
        this.guildId = guildId;
        this.useFacepunchProxy = useFacepunchProxy;   /* Websocket transport, see util/rustplusTransport.js */
        this.rustplusEnabled = RustPlusMode.isEnabled(); /* False: every Rust+ API communication is disabled. */
        this.serverGuid = null;     /* Pairing id (uuid) of the server, used by the authenticated socket. */
        this.authToken = null;      /* Account token of the Rust+ web login, see scripts/rustplusLogin.js. */
        this.runtimeDataStorage = getRuntimeDataStorage();
        this.persistentRuntimeStateRestored = false;

        this.leaderRustPlusInstance = null;
        this.leaderReconnectAttempts = 0;           /* Failed leader connections in a row, see RustPlusLite. */
        this.uptimeServer = null;
        this.transportReconnectScheduled = false;   /* A dropped request already asked for a reconnect. */
        this.authRetryTimer = null;                 /* Retry of a connection whose login/token is not usable. */
        this.authRetryAttempt = 0;                  /* Failed attempts in a row, the retry delay grows with it. */
        this.awaitingTokenRenewal = false;          /* connect() waits for a renewal of an expired token. */
        this.lastConnectionRebuildMs = 0;           /* Throttles the rebuild of a socket with a stale token. */

        /* Status flags */
        this.isOperational = false;         /* Connected to the server, and request is verified. */
        this.isDeleted = false;             /* Deleted or retired: it must never connect again. */
        this.operationalWatchdog = null;    /* Checks that the first poll follows "RUSTPLUS OPERATIONAL". */
        this.isNewConnection = false;       /* Is it an actively selected connection (pressed CONNECT button)? */
        this.isFirstPoll = true;            /* Is this the first poll since connection started? */

        /* Interval ids */
        this.pollingTaskId = 0;             /* The id of the main polling mechanism of the rustplus instance. */
        this.tokensReplenishTaskId = 0;     /* The id of the replenish task for rustplus tokens. */

        /* Other variable initializations */
        this.tokens = TOKENS_LIMIT;                 /* The amount of tokens that is available at start. */
        /*
            Timestamp of the last refill. The bucket is refilled from the elapsed time (see replenishTokens), so a lost
            replenish interval - a replaced socket, a reconnected instance - cannot starve the polling loop.
        */
        this.tokensUpdatedMs = Date.now();
        this.consecutiveFailedPolls = 0;            /* Polls in a row that got no valid answer from the server. */
        this.lastSuccessfulPollMs = 0;              /* Last poll the server answered, proves the account token works. */
        this.isPolling = false;                     /* Is a poll cycle running right now? */
        this.timers = new Object();                 /* Stores all custom timers that are created. */
        this.markers = new Object();                /* Stores all custom markers that are created. */
        this.storageMonitors = new Object();        /* Contain content information of paired storage monitors. */
        this.passedFirstSunriseOrSunset = false;    /* Becomes true when first sunrise/sunset. */
        this.startTimeObject = new Object();        /* Stores in-game time points before first sunrise/sunset. */
        this.storageMonitorIntervalCounter = null;  /* Counter to decide when storage monitors should be updated */
        this.smartSwitchIntervalCounter = 10;       /* Counter to decide when smart switches should be updated */
        this.smartAlarmIntervalCounter = 20;        /* Counter to decide when smart alarms should be updated */
        this.interactionSwitches = [];              /* Stores the ids of smart switches that are interacted in-game. */
        this.messagesSentByBot = [];                /* Stores the last messages sent by the bot to the team chat */

        /* Chat handler variables */
        this.inGameChatQueue = [];
        this.inGameChatTimeout = null;

        /* Stores found vending machine items that are subscribed to */
        this.foundSubscriptionItems = { all: [], buy: [], sell: [] };
        this.currentOrderList = [];  /* Stores the current order list from the market. */
        this.currentOrderPage = 1;  /* Stores the current order page from the market. */

        /* When a new item is added to subscription list, dont notify about the already available items. */
        this.firstPollItems = { all: [], buy: [], sell: [] };

        this.allConnections = [];
        this.playerConnections = new Object();
        this.allDeaths = [];
        this.playerDeaths = new Object();
        this.events = {
            all: [],
            cargo: [],
            heli: [],
            small: [],
            large: [],
            chinook: [],
            travelingVendor: [],
            deepSea: []
        };
        this.patrolHelicopterTracers = new Object();
        this.cargoShipTracers = new Object();

        /* Rustplus structures */
        this.map = null;            /* Stores the Map structure. */
        this.info = null;           /* Stores the Info structure. */
        this.time = null;           /* Stores the Time structure. */
        this.team = null;           /* Stores the Team structure. */
        this.clanInfo = null;       /* Stores the clan of the paired account, null when not fetched (yet). */
        this.inGameChatChannelUnavailable = false;  /* Set once a missing clan chat was reported to the log. */
        this.mapMarkers = null;     /* Stores the MapMarkers structure. */

        this.loadRustPlusEvents();
    }

    loadRustPlusEvents() {
        const eventFiles = Fs.readdirSync(
            Path.join(__dirname, '..', 'rustplusEvents')).filter(file => file.endsWith('.js'));
        for (const file of eventFiles) {
            const event = require(`../rustplusEvents/${file}`);
            this.on(event.name, (...args) => event.execute(this, Client.client, ...args));
        }
    }

    loadMarkers() {
        const instance = Client.client.getInstance(this.guildId);

        for (const [name, location] of Object.entries(instance.serverList[this.serverId].markers)) {
            this.markers[name] = { x: location.x, y: location.y, location: location.location };
        }
    }

    getRuntimeState(stateKey) {
        return this.runtimeDataStorage.getServerState(this.guildId, this.serverId, stateKey);
    }

    setRuntimeState(stateKey, value) {
        this.runtimeDataStorage.setServerState(this.guildId, this.serverId, stateKey, value);
    }

    deleteRuntimeState(stateKey) {
        this.runtimeDataStorage.deleteServerState(this.guildId, this.serverId, stateKey);
    }

    dateToTimestamp(date) {
        return (date instanceof Date) ? date.getTime() : null;
    }

    timestampToDate(timestamp) {
        if (typeof (timestamp) !== 'number' || !Number.isFinite(timestamp) || timestamp <= 0) {
            return null;
        }
        return new Date(timestamp);
    }

    getTimerEndAtMs(timer) {
        if (!timer || !timer.getStateRunning()) return null;
        const remainingMs = timer.getTimeLeft();
        if (typeof (remainingMs) !== 'number' || remainingMs <= 0) return null;
        return Date.now() + remainingMs;
    }

    persistCustomTimersState() {
        const persistedTimers = [];
        for (const [id, content] of Object.entries(this.timers)) {
            if (!content || !content.timer || typeof (content.message) !== 'string') continue;

            const endAtMs = this.getTimerEndAtMs(content.timer);
            if (endAtMs === null) continue;

            persistedTimers.push({
                id: parseInt(id),
                message: content.message,
                endAtMs: endAtMs
            });
        }

        if (persistedTimers.length === 0) {
            this.deleteRuntimeState('customTimers');
            return;
        }

        persistedTimers.sort((a, b) => a.id - b.id);
        this.setRuntimeState('customTimers', { timers: persistedTimers });
    }

    restoreCustomTimersState() {
        const persisted = this.getRuntimeState('customTimers');
        if (!persisted || !Array.isArray(persisted.timers)) return;

        for (const timerData of persisted.timers) {
            const id = parseInt(timerData.id);
            if (!Number.isInteger(id) || id < 0) continue;
            if (this.timers.hasOwnProperty(id)) continue;
            if (typeof (timerData.message) !== 'string' || timerData.message === '') continue;

            const endAtMs = Number(timerData.endAtMs);
            if (!Number.isFinite(endAtMs)) continue;
            const remainingMs = Math.floor(endAtMs - Date.now());
            if (remainingMs <= 0) continue;

            this.timers[id] = {
                timer: new Timer.timer(
                    () => {
                        this.sendInGameMessage(Client.client.intlGet(this.guildId, 'timer', {
                            message: timerData.message
                        }), 'TIMER');
                        delete this.timers[id];
                        this.persistCustomTimersState();
                    },
                    remainingMs
                ),
                message: timerData.message
            };
            this.timers[id].timer.start();
        }

        this.persistCustomTimersState();
    }

    buildMapMarkersRuntimeState() {
        if (!this.mapMarkers) return null;

        const cargoShipEgressTimers = [];
        for (const [id, timer] of Object.entries(this.mapMarkers.cargoShipEgressTimers)) {
            const endAtMs = this.getTimerEndAtMs(timer);
            if (endAtMs === null) continue;

            const parsedId = parseInt(id);
            if (!Number.isInteger(parsedId)) continue;
            const cargoShip = this.mapMarkers.getMarkerByTypeId(this.mapMarkers.types.CargoShip, parsedId);

            cargoShipEgressTimers.push({
                id: parsedId,
                endAtMs: endAtMs,
                x: cargoShip ? cargoShip.x : null,
                y: cargoShip ? cargoShip.y : null
            });
        }

        const cargoShipsState = this.mapMarkers.cargoShips.map(cargoShip => ({
            id: cargoShip.id,
            x: cargoShip.x,
            y: cargoShip.y,
            onItsWayOut: cargoShip.onItsWayOut === true
        }));

        return {
            timeSinceCargoShipWasOutMs: this.dateToTimestamp(this.mapMarkers.timeSinceCargoShipWasOut),
            timeSinceCH47WasOutMs: this.dateToTimestamp(this.mapMarkers.timeSinceCH47WasOut),
            timeSinceSmallOilRigWasTriggeredMs: this.dateToTimestamp(this.mapMarkers.timeSinceSmallOilRigWasTriggered),
            timeSinceLargeOilRigWasTriggeredMs: this.dateToTimestamp(this.mapMarkers.timeSinceLargeOilRigWasTriggered),
            timeSincePatrolHelicopterWasOnMapMs: this.dateToTimestamp(this.mapMarkers.timeSincePatrolHelicopterWasOnMap),
            timeSincePatrolHelicopterWasDestroyedMs:
                this.dateToTimestamp(this.mapMarkers.timeSincePatrolHelicopterWasDestroyed),
            patrolHelicopterDestroyedLocation: this.mapMarkers.patrolHelicopterDestroyedLocation,
            timeSinceTravelingVendorWasOnMapMs: this.dateToTimestamp(this.mapMarkers.timeSinceTravelingVendorWasOnMap),
            timeSinceDeepSeaSpawnedMs: this.dateToTimestamp(this.mapMarkers.timeSinceDeepSeaSpawned),
            timeSinceDeepSeaWasOnMapMs: this.dateToTimestamp(this.mapMarkers.timeSinceDeepSeaWasOnMap),
            crateSmallOilRigLocation: this.mapMarkers.crateSmallOilRigLocation,
            crateLargeOilRigLocation: this.mapMarkers.crateLargeOilRigLocation,
            crateSmallOilRigUnlockAtMs: this.getTimerEndAtMs(this.mapMarkers.crateSmallOilRigTimer),
            crateLargeOilRigUnlockAtMs: this.getTimerEndAtMs(this.mapMarkers.crateLargeOilRigTimer),
            cargoShipEgressTimers: cargoShipEgressTimers,
            cargoShipsState: cargoShipsState
        };
    }

    persistMapMarkersRuntimeState() {
        const state = this.buildMapMarkersRuntimeState();
        if (state === null) return;
        this.setRuntimeState('mapMarkers', state);
    }

    restoreOilRigCrateTimerFromState(type, unlockAtMs, location) {
        if (!this.mapMarkers) return;

        const safeLocation = (typeof (location) === 'string' && location !== '') ? location : null;
        const safeUnlockAtMs = Number(unlockAtMs);
        const remainingMs = Number.isFinite(safeUnlockAtMs) ? Math.floor(safeUnlockAtMs - Date.now()) : null;

        if (type === 'small') {
            if (this.mapMarkers.crateSmallOilRigTimer) {
                this.mapMarkers.crateSmallOilRigTimer.stop();
                this.mapMarkers.crateSmallOilRigTimer = null;
            }

            this.mapMarkers.crateSmallOilRigLocation = safeLocation;

            if (safeLocation !== null && remainingMs !== null && remainingMs > 0) {
                this.mapMarkers.crateSmallOilRigTimer = new Timer.timer(
                    this.mapMarkers.notifyCrateSmallOilRigOpen.bind(this.mapMarkers),
                    remainingMs,
                    safeLocation
                );
                this.mapMarkers.crateSmallOilRigTimer.start();
            }
        }
        else if (type === 'large') {
            if (this.mapMarkers.crateLargeOilRigTimer) {
                this.mapMarkers.crateLargeOilRigTimer.stop();
                this.mapMarkers.crateLargeOilRigTimer = null;
            }

            this.mapMarkers.crateLargeOilRigLocation = safeLocation;

            if (safeLocation !== null && remainingMs !== null && remainingMs > 0) {
                this.mapMarkers.crateLargeOilRigTimer = new Timer.timer(
                    this.mapMarkers.notifyCrateLargeOilRigOpen.bind(this.mapMarkers),
                    remainingMs,
                    safeLocation
                );
                this.mapMarkers.crateLargeOilRigTimer.start();
            }
        }
    }

    findCargoShipForPersistedState(cargoData, reservedCargoShipIds = new Set()) {
        if (!this.mapMarkers) return null;

        const availableCargoShips = this.mapMarkers.cargoShips.filter(cargoShip => !reservedCargoShipIds.has(cargoShip.id));
        if (availableCargoShips.length === 0) return null;

        const persistedId = parseInt(cargoData.id);
        if (Number.isInteger(persistedId)) {
            const cargoShipById = availableCargoShips.find(cargoShip => cargoShip.id === persistedId);
            if (cargoShipById) return cargoShipById;
        }

        const persistedX = cargoData.x;
        const persistedY = cargoData.y;
        if (typeof (persistedX) === 'number' && Number.isFinite(persistedX) &&
            typeof (persistedY) === 'number' && Number.isFinite(persistedY)) {
            let closestCargoShip = null;
            let closestDistance = Number.POSITIVE_INFINITY;

            for (const cargoShip of availableCargoShips) {
                const distance = Map.getDistance(cargoShip.x, cargoShip.y, persistedX, persistedY);
                if (distance < closestDistance) {
                    closestDistance = distance;
                    closestCargoShip = cargoShip;
                }
            }

            if (closestCargoShip !== null) return closestCargoShip;
        }

        if (availableCargoShips.length === 1) {
            return availableCargoShips[0];
        }

        return null;
    }

    restoreMapMarkersRuntimeState() {
        if (!this.mapMarkers) return;

        const persisted = this.getRuntimeState('mapMarkers');
        if (!persisted || typeof (persisted) !== 'object') return;

        this.mapMarkers.timeSinceCargoShipWasOut = this.timestampToDate(persisted.timeSinceCargoShipWasOutMs);
        this.mapMarkers.timeSinceCH47WasOut = this.timestampToDate(persisted.timeSinceCH47WasOutMs);
        this.mapMarkers.timeSinceSmallOilRigWasTriggered =
            this.timestampToDate(persisted.timeSinceSmallOilRigWasTriggeredMs);
        this.mapMarkers.timeSinceLargeOilRigWasTriggered =
            this.timestampToDate(persisted.timeSinceLargeOilRigWasTriggeredMs);
        this.mapMarkers.timeSincePatrolHelicopterWasOnMap =
            this.timestampToDate(persisted.timeSincePatrolHelicopterWasOnMapMs);
        this.mapMarkers.timeSincePatrolHelicopterWasDestroyed =
            this.timestampToDate(persisted.timeSincePatrolHelicopterWasDestroyedMs);
        this.mapMarkers.timeSinceTravelingVendorWasOnMap =
            this.timestampToDate(persisted.timeSinceTravelingVendorWasOnMapMs);
        this.mapMarkers.timeSinceDeepSeaSpawned = this.timestampToDate(persisted.timeSinceDeepSeaSpawnedMs);
        this.mapMarkers.timeSinceDeepSeaWasOnMap = this.timestampToDate(persisted.timeSinceDeepSeaWasOnMapMs);
        this.mapMarkers.patrolHelicopterDestroyedLocation =
            typeof (persisted.patrolHelicopterDestroyedLocation) === 'string' ?
                persisted.patrolHelicopterDestroyedLocation : null;

        this.mapMarkers.isDeepSeaActive = this.mapMarkers.timeSinceDeepSeaSpawned !== null;

        this.restoreOilRigCrateTimerFromState(
            'small',
            persisted.crateSmallOilRigUnlockAtMs,
            persisted.crateSmallOilRigLocation
        );
        this.restoreOilRigCrateTimerFromState(
            'large',
            persisted.crateLargeOilRigUnlockAtMs,
            persisted.crateLargeOilRigLocation
        );

        for (const cargoShip of this.mapMarkers.cargoShips) {
            cargoShip.onItsWayOut = false;
        }

        if (Array.isArray(persisted.cargoShipEgressTimers)) {
            for (const [id, timer] of Object.entries(this.mapMarkers.cargoShipEgressTimers)) {
                if (timer) timer.stop();
                delete this.mapMarkers.cargoShipEgressTimers[id];
            }

            const reservedCargoShipIds = new Set();
            for (const timerData of persisted.cargoShipEgressTimers) {
                const cargoShip = this.findCargoShipForPersistedState(timerData, reservedCargoShipIds);
                if (!cargoShip) continue;

                const endAtMs = Number(timerData.endAtMs);
                if (!Number.isFinite(endAtMs)) continue;
                const remainingMs = Math.floor(endAtMs - Date.now());
                if (remainingMs <= 0) continue;

                const id = cargoShip.id;
                reservedCargoShipIds.add(id);
                cargoShip.onItsWayOut = false;

                this.mapMarkers.cargoShipEgressTimers[id] = new Timer.timer(
                    this.mapMarkers.notifyCargoShipEgress.bind(this.mapMarkers),
                    remainingMs,
                    id
                );
                this.mapMarkers.cargoShipEgressTimers[id].start();
            }
        }

        if (Array.isArray(persisted.cargoShipsState)) {
            const reservedCargoShipIds = new Set();
            for (const cargoData of persisted.cargoShipsState) {
                if (!cargoData || cargoData.onItsWayOut !== true) continue;

                const cargoShip = this.findCargoShipForPersistedState(cargoData, reservedCargoShipIds);
                if (!cargoShip) continue;
                if (this.mapMarkers.cargoShipEgressTimers[cargoShip.id]) continue;

                cargoShip.onItsWayOut = true;
                reservedCargoShipIds.add(cargoShip.id);
            }
        }
    }

    restorePersistentRuntimeState() {
        if (this.persistentRuntimeStateRestored) return;

        this.restoreMapMarkersRuntimeState();
        this.restoreCustomTimersState();
        this.persistentRuntimeStateRestored = true;
    }

    /*
        The Rust+ app talks to Facepunch's relay with one authenticated websocket per server, addressed by the
        server id (the pairing uuid) instead of ip:port. The account token comes from the Steam login of the Rust+
        web app ("/credentials login" in Discord or scripts/rustplusLogin.js), the server id is stored next to the
        other server data.
    */
    resolveAuthenticatedTransport() {
        const instance = Client.client.getInstance(this.guildId);
        const server = instance.serverList[this.serverId];
        const auth = RustPlusAuth.readAuth(this.playerId);

        this.authToken = auth ? auth.token : null;
        this.serverGuid = server ? (server.guid || null) : null;

        /* Remember the server id from the login file, so it only has to be resolved once. */
        if (server && this.serverGuid === null) {
            const guid = RustPlusAuth.resolveServerGuid(auth, server);
            if (guid !== null) {
                this.serverGuid = guid;
                server.guid = guid;
                Client.client.setInstance(this.guildId, instance);
            }
        }

        if (this.authToken === null) {
            this.log(Client.client.intlGet(null, 'warningCap'),
                'No Rust+ account token stored for this steam account, the bot falls back to the direct ' +
                'connection (removed by Facepunch). Use "/credentials login" in Discord to log in with Steam.', 'warn');
        }
        else if (RustPlusAuth.isTokenExpired(auth)) {
            this.log(Client.client.intlGet(null, auth && auth.steamRefreshToken ? 'infoCap' : 'warningCap'),
                (auth && auth.steamRefreshToken) ?
                    'The stored Rust+ account token has expired, it is renewed before connecting.' :
                    'The stored Rust+ account token has expired. Use "/credentials login" in Discord again.',
                (auth && auth.steamRefreshToken) ? 'info' : 'warn');
        }
        else if (this.serverGuid === null) {
            this.log(Client.client.intlGet(null, 'warningCap'),
                `The server id of "${server ? server.title : this.serverId}" is unknown, it is not listed in the ` +
                'login file. Use "/credentials login" in Discord again.', 'warn');
        }

        return this.serverGuid !== null && this.authToken !== null;
    }

    /*
        Connect through the authenticated websocket of the Rust+ app (util/rustplusSocket.js), or through the
        library transports when no login/token is available.
    */
    connect() {
        /* A retired instance stays retired: its reconnect is a new instance (rustplusEvents/disconnected.js). */
        if (this.isDeleted) return undefined;

        /* RPP_RUSTPLUS_ENABLED=false: nothing of this instance may talk to the Rust+ API. */
        if (this.rustplusEnabled === false) return undefined;

        /*
            Read the stored token on every attempt: the token is renewed in one place (util/tokenRecovery.js) and a
            renewal by another guild, the login or scripts/rustplusLogin.js must reach this socket as well.
        */
        if (this.authToken === null || this.serverGuid === null) {
            /* No login yet (or the server id is unknown): a login stored meanwhile is picked up by the retry. */
            try {
                this.resolveAuthenticatedTransport();
            }
            catch (e) {
                /* An instance without a guild entry (tests, a guild that is being removed) keeps what it has. */
            }
        }
        else {
            const stored = RustPlusAuth.readAuth(this.playerId);
            if (stored !== null) this.authToken = stored.token;
        }

        if (this.serverGuid === null || this.authToken === null) {
            /*
                A server entry that was paired without an address is keyed by its pairing id (`relay-<uuid>`) and is
                only reachable through the authenticated relay socket. The library transports would build
                `ws://relay:<uuid>`, which throws inside the WebSocket constructor and ends the process through an
                unhandled rejection. Refuse the connection and retry later instead.
            */
            if (RustPlusTransport.isRelayAddress(this.server)) {
                this.log(Client.client.intlGet(null, 'errorCap'),
                    `There is no usable Rust+ login for ${this.playerId}, so "${this.serverId}" cannot be connected: ` +
                    'the server is reached through the relay socket, which needs the account token. Use ' +
                    '"/credentials login" in Discord to sign in with Steam.', 'error');

                this.scheduleAuthRetry('The Rust+ login of this steam account is missing.');
                return undefined;
            }

            /*
                Without a login the library connects directly with `ws://<ip>:<port>/<token>`. A server that was
                never paired with an address (an entry of an older version, or a pairing that only carried the
                pairing id) has none, and the websocket constructor would throw `Invalid URL: ws://undefined:undefined`.
                Refuse the connection with a message the log can use instead.
            */
            if (!this.server || !this.port) {
                this.log(Client.client.intlGet(null, 'errorCap'),
                    `The address of the server "${this.serverId}" is unknown, it cannot be connected. ` +
                    'Use "/credentials login" in Discord: the login reads the servers, their address and the ' +
                    'pairing id from the Rust+ account.', 'error');

                this.scheduleAuthRetry('The address of the server is unknown.');
                return undefined;
            }

            return super.connect();
        }

        /* The transport is usable, a retry that was queued for a missing login is not needed anymore. */
        this.cancelAuthRetry();

        /*
            Only an expired token is renewed here, a token that merely expires soon is renewed by the hourly check of
            util/tokenRecovery.js - a connect must not mint a new token, that would invalidate the other sockets of the
            account.
        */
        const auth = RustPlusAuth.readAuth(this.playerId);
        if (auth !== null && auth.steamRefreshToken && RustPlusAuth.isTokenExpired(auth)) {
            return this.renewAuthTokenAndConnect();
        }

        return RustPlusSocket.connectAuthenticatedSocket(this, this.serverGuid, this.authToken);
    }

    /*
        A connection that could not be built (missing login, unusable token) is retried with the reconnect backoff, so
        the bot recovers on its own once the login is stored again (for example by scripts/rustplusLogin.js) - without
        a tight loop that would spam the log while the configuration is broken.
    */
    scheduleAuthRetry(reason) {
        if (this.isDeleted || this.authRetryTimer !== null) return;

        this.authRetryAttempt += 1;

        const delayMs = ReconnectBackoff(this.authRetryAttempt, Config.general.reconnectIntervalMs,
            Config.general.reconnectIntervalMaxMs);

        this.log(Client.client.intlGet(null, 'infoCap'),
            `${reason} New connection attempt in ${Math.round(delayMs / 1000)} s.`, 'info');

        this.authRetryTimer = setTimeout(() => {
            this.authRetryTimer = null;
            if (this.isCurrentInstance()) this.connect();
        }, delayMs);

        if (typeof this.authRetryTimer.unref === 'function') this.authRetryTimer.unref();
    }

    /* Stops the retry of a connection that cannot be built, called as soon as the transport is usable again. */
    cancelAuthRetry() {
        this.authRetryAttempt = 0;

        if (this.authRetryTimer !== null) {
            clearTimeout(this.authRetryTimer);
            this.authRetryTimer = null;
        }
    }

    /*
        The stored token has expired: renew it through util/tokenRecovery.js (single-flight, shared with every other
        caller of the account) and connect with the token that is stored afterwards.
    */
    async renewAuthTokenAndConnect() {
        if (this.awaitingTokenRenewal) return undefined;

        this.awaitingTokenRenewal = true;

        let result = 'failed';
        try {
            result = await TokenRecovery.renew(Client.client, this.playerId, 'the stored token has expired',
                { proactive: true, guildId: this.guildId });
        }
        catch (e) {
            result = 'failed';
        }
        finally {
            this.awaitingTokenRenewal = false;
        }

        if (!this.isCurrentInstance()) return undefined;

        const stored = RustPlusAuth.readAuth(this.playerId);

        if (stored !== null && !RustPlusAuth.isTokenExpired(stored)) {
            this.authToken = stored.token;
            this.cancelAuthRetry();

            return RustPlusSocket.connectAuthenticatedSocket(this, this.serverGuid, this.authToken);
        }

        this.log(Client.client.intlGet(null, 'errorCap'),
            `The Rust+ account token has expired and could not be renewed (${result}). Use "/credentials login" in ` +
            'Discord to sign in with Steam again.', 'error');

        this.scheduleAuthRetry('The Rust+ account token is not usable.');
        return undefined;
    }

    /*
        True when the stored token is not the one this socket was opened with: somebody renewed it (another guild, the
        login, scripts/rustplusLogin.js) and the relay answers this socket with not_found from now on. Such a socket
        only needs a rebuild, not another renewal.
    */
    hasStaleAuthToken() {
        if (this.authToken === null) return false;

        const auth = RustPlusAuth.readAuth(this.playerId);

        return auth !== null && auth.token !== this.authToken;
    }

    /*
        The relay socket can be gone while a request is in flight (relay restart, reconnect). Instead of failing
        deep inside the library with a TypeError on a null socket, ask for a reconnect and fail the request with a
        message the logs can use.
    */
    sendRequest(data, callback) {
        if (!this.websocket || this.websocket.readyState !== 1) {   /* 1 = OPEN */
            this.scheduleTransportReconnect();
            throw new Error('Not connected to the Rust+ relay');
        }

        return super.sendRequest(data, callback);
    }

    /* A timed-out request removes its callback, see util/rustplusSocket.js. */
    sendRequestAsync(data, timeoutMilliseconds = 10000) {
        return RustPlusSocket.sendRequestAsync(this, data, timeoutMilliseconds);
    }

    /*
        Reconnect once when a request had to be dropped, the polling loop keeps running meanwhile.

        Only the connection of the guild reconnects: a request that a broadcast had scheduled on an instance whose
        socket was closed meanwhile (removed by its 'disconnected' event, the reconnect is already a new instance)
        opened a second socket for the guild. That one became a connection nobody polled for two hours.
    */
    scheduleTransportReconnect() {
        if (!this.isCurrentInstance() || this.transportReconnectScheduled) return;

        /*
            A socket that is still connecting or already closing ends on its own: the handshake timeout or its 'close'
            runs the reconnect. Replacing it here ignored its late 'close', so the disconnect cleanup never ran and the
            connect flow ran twice on one instance.
        */
        if (this.isSocketBusy()) return;

        this.transportReconnectScheduled = true;

        const timer = setTimeout(() => {
            this.transportReconnectScheduled = false;

            /* A socket that was opened meanwhile (or is opening, closing) is not replaced either. */
            if (this.isSocketBusy() || this.isSocketOpen()) return;
            if (this.isCurrentInstance()) this.connect();
        }, 2000);

        if (typeof timer.unref === 'function') timer.unref();
    }

    /* 0 = CONNECTING, 2 = CLOSING (the ws readyState values). */
    isSocketBusy() {
        return Boolean(this.websocket) && (this.websocket.readyState === 0 || this.websocket.readyState === 2);
    }

    isSocketOpen() {
        return Boolean(this.websocket) && this.websocket.readyState === 1;
    }

    /*
        The relay authenticates a socket once, with the token of the handshake (see util/rustplusSocket.js). A renewed
        account token therefore never reaches a running socket, and the server answers every request of it with
        `not_found` - repeatedly, until the socket is built again. Closing it runs the normal reconnect, which reads
        the stored token.

        Returns false when the rebuild was throttled or the instance is gone, so a caller can tell whether the burst of
        answers already led to a reconnect.
    */
    rebuildConnection(reason, options = {}) {
        if (this.isDeleted) return false;

        /* A renewal (options.force) always rebuilds: the token of the running socket was just invalidated. */
        if (!options.force && (Date.now() - this.lastConnectionRebuildMs) < CONNECTION_REBUILD_MIN_MS) return false;

        /* connect() is waiting for exactly this renewal and uses the new token anyway. */
        if (this.awaitingTokenRenewal) return false;

        this.lastConnectionRebuildMs = Date.now();

        this.log(Client.client.intlGet(null, 'warningCap'),
            `The Rust+ connection is rebuilt, the stored account token is used again (${reason}).`);

        /* The next instance starts with a short delay instead of the expired backoff of this one. */
        if (Client.client.rustplusReconnectAttempts) Client.client.rustplusReconnectAttempts[this.guildId] = 0;

        const socket = this.websocket;

        if (!socket || (typeof socket.terminate !== 'function' && typeof socket.close !== 'function')) {
            this.connect();
            return true;
        }

        /*
            terminate() closes at once and always emits 'close'. A graceful close() waits for the close frame of the
            relay - a dead relay never sends it, and the socket hung in CLOSING without ever reconnecting.
        */
        try {
            if (typeof socket.terminate === 'function') socket.terminate();
            else socket.close();
        }
        catch (e) {
            this.log(Client.client.intlGet(null, 'warningCap'),
                `The Rust+ socket could not be closed: ${e && e.message ? e.message : e}`, 'debug');

            this.connect();
        }

        return true;
    }

    build() {
        if (this.rustplusEnabled === false) return;

        const instance = Client.client.getInstance(this.guildId);

        /* Setup the logger */
        this.logger = new Logger(Path.join(__dirname, '..', '..', `logs/${this.guildId}.log`), 'guild');
        this.logger.setGuildId(this.guildId);
        this.logger.serverName = instance.serverList[this.serverId].title;

        /* Setup settings */
        this.generalSettings = instance.generalSettings;
        this.notificationSettings = instance.notificationSettings;

        /* connect() resolves the pairing id and the account token. */
        this.connect();
    }

    /*
        The Rust+ app subscribes to its alarms, the server then pushes their changes (broadcast entityChanged)
        instead of waiting for the next poll, so a triggered alarm shows up immediately.

        Only alarms can be subscribed - the server answers a switch or a storage monitor with "wrong_type"
        (verified live). Those keep being polled by SmartSwitchHandler/SmartAlarmHandler.
    */
    async subscribeEntities(instance) {
        const server = instance.serverList[this.serverId];
        if (!server) return 0;

        let subscribed = 0;
        let changed = false;

        for (const id of Object.keys(server.alarms || {})) {
            const alarm = server.alarms[id];

            /* A device that the server does not know anymore is not asked again on every reconnect. */
            if (alarm && alarm.reachable === false) continue;

            const result = await subscribeAlarmEntity(this, id);

            if (!result.ok) {
                this.log(Client.client.intlGet(null, 'warningCap'),
                    `Could not subscribe to alarm ${id}: ${result.reason}`, 'debug');

                if (alarm && result.gone) {
                    alarm.reachable = false;
                    changed = true;
                }

                continue;
            }

            subscribed++;
        }

        if (changed) Client.client.setInstance(this.guildId, instance);

        return subscribed;
    }

    /*
        Subscribe one alarm, for an alarm that is paired while the bot is connected: subscribeEntities only runs when
        the socket connects, without a subscription the server never reports the triggers of the alarm.
    */
    async subscribeAlarm(entityId) {
        const result = await subscribeAlarmEntity(this, entityId);

        /* Like subscribeEntities: an entity the server does not know is not asked again on every reconnect. */
        const instance = typeof Client.client.getInstance === 'function' ? Client.client.getInstance(this.guildId) : null;
        const server = instance && instance.serverList ? instance.serverList[this.serverId] : null;
        const alarm = server && server.alarms ? server.alarms[`${entityId}`] : null;

        if (alarm && (result.gone || (result.ok && alarm.reachable === false))) {
            alarm.reachable = !result.gone;
            Client.client.setInstance(this.guildId, instance);
        }

        if (!result.ok) {
            this.log(Client.client.intlGet(null, 'warningCap'),
                `Could not subscribe to the alarm ${entityId}: ${result.reason}`, 'warn');
            return false;
        }

        this.log(Client.client.intlGet(null, 'infoCap'),
            `Subscribed to the alarm ${entityId}, its triggers are pushed by the server.`);
        return true;
    }

    updateLeaderRustPlusLiteInstance() {
        if (this.leaderRustPlusInstance !== null) {
            if (Client.client.rustplusLiteReconnectTimers[this.guildId]) {
                clearTimeout(Client.client.rustplusLiteReconnectTimers[this.guildId]);
                Client.client.rustplusLiteReconnectTimers[this.guildId] = null;
            }
            this.leaderRustPlusInstance.isActive = false;
            this.leaderRustPlusInstance.disconnect();
            this.leaderRustPlusInstance = null;
        }

        const instance = Client.client.getInstance(this.guildId);

        /* Without team data (not polled yet, or the request failed) there is no leader to connect to. */
        const leader = this.team === null || this.team === undefined ? null : this.team.leaderSteamId;
        if (leader === null) return;
        if (leader === this.playerId) return;

        const serverListLite = instance.serverListLite ? instance.serverListLite[this.serverId] : null;
        if (!serverListLite || !(leader in serverListLite)) return;

        const serverLite = serverListLite[leader];
        if (!serverLite) return;

        this.leaderRustPlusInstance = new RustPlusLite(
            this.guildId,
            this.logger,
            this,
            serverLite.serverIp,
            serverLite.appPort,
            serverLite.steamId,
            serverLite.playerToken,
            this.useFacepunchProxy,
            this.serverGuid
        );
        this.leaderRustPlusInstance.connect();
    }

    isServerAvailable() {
        const instance = Client.client.getInstance(this.guildId);
        return instance.serverList.hasOwnProperty(this.serverId);
    }

    updateConnections(steamId, str) {
        const time = Timer.getCurrentDateTime();
        const savedString = `${time} - ${str}`;

        if (this.allConnections.length === 10) {
            this.allConnections.pop();
        }
        this.allConnections.unshift(savedString)

        if (!this.playerConnections.hasOwnProperty(steamId)) {
            this.playerConnections[steamId] = [];
        }

        if (this.playerConnections[steamId].length === 10) {
            this.playerConnections[steamId].pop();
        }
        this.playerConnections[steamId].unshift(savedString);
    }

    updateDeaths(steamId, data) {
        const time = Timer.getCurrentDateTime();
        data['time'] = time;

        if (this.allDeaths.length === 10) {
            this.allDeaths.pop();
        }
        this.allDeaths.unshift(data)

        if (!this.playerDeaths.hasOwnProperty(steamId)) {
            this.playerDeaths[steamId] = [];
        }

        if (this.playerDeaths[steamId].length === 10) {
            this.playerDeaths[steamId].pop();
        }
        this.playerDeaths[steamId].unshift(data);
    }

    updateEvents(event, message) {
        const eventAliases = {
            vendor: 'travelingVendor'
        };
        const eventKey = eventAliases[event] || event;
        const supportedEvents = ['cargo', 'heli', 'small', 'large', 'chinook', 'travelingVendor', 'deepSea'];
        if (!supportedEvents.includes(eventKey)) return;

        const str = `${Timer.getCurrentDateTime()} - ${message}`;

        if (this.events['all'].length === 10) {
            this.events['all'].pop();
        }
        this.events['all'].unshift(str);

        if (this.events[eventKey].length === 10) {
            this.events[eventKey].pop();
        }
        this.events[eventKey].unshift(str);
    }

    updateBotMessages(message) {
        /* Compared the array with the number before, so the list never shrank. */
        while (this.messagesSentByBot.length >= Constants.BOT_MESSAGE_HISTORY_LIMIT) {
            this.messagesSentByBot.pop();
        }
        this.messagesSentByBot.unshift(message);
    }

    /* Is the paired steam account currently a member of a rust clan (only known after fetching the clan info)? */
    isInClan() {
        return (this.clanInfo !== null && this.clanInfo.clanId !== null);
    }

    /*
        True while this instance is the connection of its guild. Without a registry (tests, scripts) an instance that
        was not deleted counts as the current one.
    */
    isCurrentInstance() {
        if (this.isDeleted) return false;

        const instances = Client.client ? Client.client.rustplusInstances : undefined;
        if (!instances) return true;

        return instances[this.guildId] === this;
    }

    /*
        The instance was removed from the guild (its socket closed, or another instance replaced it): it must never
        connect again. Its retry timers stop, a pending reconnect of the guild is a new instance.
    */
    retire() {
        this.isDeleted = true;
        this.cancelAuthRetry();

        if (this.operationalWatchdog) {
            clearTimeout(this.operationalWatchdog);
            this.operationalWatchdog = null;
        }
    }

    deleteThisRustplusInstance() {
        this.retire();
        this.disconnect();

        /*
            Only this instance is removed from the guild. Compared by server before: deleting a replaced instance of the
            same server removed the entry of its successor, which then ran its connect flow without being registered.
        */
        if (Client.client.rustplusInstances[this.guildId] === this) {
            delete Client.client.rustplusInstances[this.guildId];
            return true;
        }
        return false;
    }

    log(title, text, level = 'info') {
        this.logger.log(title, text, level);
        /* The warnings of the connection belong into /status as well (DiscordBot.log records the rest). */
        BotStatus.record(level, title, text);
    }

    logInGameCommand(type = 'Default', chatMessage) {
        const args = new Object();
        args['type'] = type;
        args['command'] = chatMessage.message;
        args['user'] = `${chatMessage.name}`;
        args['user'] += ` (${chatMessage.steamId.toString()})`;

        this.log(Client.client.intlGet(null, 'infoCap'), Client.client.intlGet(null, `logInGameCommand`, args));
    }

    sendInGameMessage(message, chatChannel = null) {
        InGameChatHandler.inGameChatHandler(this, Client.client, message, chatChannel);
    }

    async sendEvent(setting, text, event, embed_color, firstPoll = false, image = null) {
        this.updateEvents(event, text);

        /* An event whose notification setting was removed (the API no longer reports it) is only logged. */
        if (!setting) {
            this.log(Client.client.intlGet(null, 'eventCap'), text, 'debug');
            return;
        }

        const img = (image !== null) ? image : setting.image;

        if (!firstPoll && setting.discord) {
            await DiscordMessages.sendDiscordEventMessage(this.guildId, this.serverId, text, img, embed_color);
        }
        if (!firstPoll && setting.inGame) {
            await this.sendInGameMessage(`${text}`);
        }
        if (!firstPoll && setting.voice) {
            await DiscordVoice.sendDiscordVoiceMessage(this.guildId, text);
        }
        this.log(Client.client.intlGet(null, 'eventCap'), text);
    }

    /*
        Refills the token bucket from the elapsed time: TOKENS_REPLENISH per second, at most TOKENS_LIMIT. Called by the
        replenish interval and by waitForAvailableTokens(), so the bucket recovers even when the interval is gone (a
        replaced socket, a reconnected instance).
    */
    replenishTokens() {
        const steps = Math.floor((Date.now() - this.tokensUpdatedMs) / TOKENS_REPLENISH_MS);
        if (steps <= 0) return;

        this.tokensUpdatedMs += steps * TOKENS_REPLENISH_MS;
        this.tokens = Math.min(TOKENS_LIMIT, this.tokens + (steps * TOKENS_REPLENISH));
    }

    /*
        A request that never left because no token was free. This is a local condition, not an answer of the game server,
        so a caller can tell it apart from an AppError (see isResponseValid).
    */
    tokenErrorResponse() {
        return {
            error: Client.client.intlGet(null, 'tokensDidNotReplenish'),
            localError: 'tokensDidNotReplenish'
        };
    }

    async waitForAvailableTokens(cost) {
        const deadline = Date.now() + TOKENS_WAIT_TIMEOUT_MS;

        while (true) {
            this.replenishTokens();

            if (this.tokens >= cost) {
                this.tokens -= cost;
                return true;
            }

            if (Date.now() >= deadline) {
                this.log(Client.client.intlGet(null, 'warningCap'),
                    `No Rust+ token free for ${cost} token(s) within ` +
                    `${Math.round(TOKENS_WAIT_TIMEOUT_MS / 1000)} s (${this.tokens} of ${TOKENS_LIMIT} left).`, 'warn');
                return false;
            }

            await Timer.sleep(TOKENS_REPLENISH_MS / 3);
        }
    }

    /*
        Any request of the Rust+ protocol, built from util/rustplusApi.js (RustPlusApi.listRequests()). The named methods
        below are the short cuts the bot uses, this is the escape hatch for everything else.
    */
    async apiRequestAsync(name, params = {}, timeout = 10000) {
        try {
            if (!(await this.waitForAvailableTokens(1))) {
                return this.tokenErrorResponse();
            }

            return await this.sendRequestAsync(RustPlusApi.buildRequest(name, params), timeout).catch((e) => {
                return e;
            });
        }
        catch (e) {
            return e;
        }
    }

    async turnSmartSwitchAsync(id, value, timeout = 10000) {
        if (value) {
            return await this.turnSmartSwitchOnAsync(id, timeout);
        }
        else {
            return await this.turnSmartSwitchOffAsync(id, timeout);
        }
    }

    async turnSmartSwitchOnAsync(id, timeout = 10000) {
        try {
            return await this.setEntityValueAsync(id, true, timeout);
        }
        catch (e) {
            return e;
        }
    }

    async turnSmartSwitchOffAsync(id, timeout = 10000) {
        try {
            return await this.setEntityValueAsync(id, false, timeout);
        }
        catch (e) {
            return e;
        }
    }

    async setEntityValueAsync(id, value, timeout = 10000) {
        try {
            if (!(await this.waitForAvailableTokens(1))) {
                return this.tokenErrorResponse();
            }

            return await this.sendRequestAsync({
                entityId: id,
                setEntityValue: {
                    value: value
                }
            }, timeout).catch((e) => {
                return e;
            });
        }
        catch (e) {
            return e;
        }
    }

    async sendTeamMessageAsync(message, timeout = 10000) {
        try {
            if (!(await this.waitForAvailableTokens(2))) {
                return this.tokenErrorResponse();
            }

            return await this.sendRequestAsync({
                sendTeamMessage: {
                    message: message
                }
            }, timeout).catch((e) => {
                return e;
            });
        }
        catch (e) {
            return e;
        }
    }

    async sendClanMessageAsync(message, timeout = 10000) {
        try {
            /* The clan chat request is not listed in the rate limit table of rustplus.js, 2 tokens like team chat. */
            if (!(await this.waitForAvailableTokens(2))) {
                return this.tokenErrorResponse();
            }

            return await this.sendRequestAsync({
                sendClanMessage: {
                    message: message
                }
            }, timeout).catch((e) => {
                return e;
            });
        }
        catch (e) {
            return e;
        }
    }

    async getEntityInfoAsync(id, timeout = 10000) {
        try {
            if (!(await this.waitForAvailableTokens(1))) {
                return this.tokenErrorResponse();
            }

            return await this.sendRequestAsync({
                entityId: id,
                getEntityInfo: {}
            }, timeout).catch((e) => {
                return e;
            });
        }
        catch (e) {
            return e;
        }
    }

    async getMapAsync(timeout = 30000) {
        try {
            if (!(await this.waitForAvailableTokens(5))) {
                return this.tokenErrorResponse();
            }

            return await this.sendRequestAsync({
                getMap: {}
            }, timeout).catch((e) => {
                return e;
            });
        }
        catch (e) {
            return e;
        }
    }

    async getTimeAsync(timeout = 10000) {
        try {
            if (!(await this.waitForAvailableTokens(1))) {
                return this.tokenErrorResponse();
            }

            return await this.sendRequestAsync({
                getTime: {}
            }, timeout).catch((e) => {
                return e;
            });
        }
        catch (e) {
            return e;
        }
    }

    async getMapMarkersAsync(timeout = 10000) {
        try {
            if (!(await this.waitForAvailableTokens(1))) {
                return this.tokenErrorResponse();
            }

            return await this.sendRequestAsync({
                getMapMarkers: {}
            }, timeout).catch((e) => {
                return e;
            });
        }
        catch (e) {
            return e;
        }
    }

    async getInfoAsync(timeout = 10000) {
        try {
            if (!(await this.waitForAvailableTokens(1))) {
                return this.tokenErrorResponse();
            }

            return await this.sendRequestAsync({
                getInfo: {}
            }, timeout).catch((e) => {
                return e;
            });
        }
        catch (e) {
            return e;
        }
    }

    async getTeamInfoAsync(timeout = 10000) {
        try {
            if (!(await this.waitForAvailableTokens(1))) {
                return this.tokenErrorResponse();
            }

            return await this.sendRequestAsync({
                getTeamInfo: {}
            }, timeout).catch((e) => {
                return e;
            });
        }
        catch (e) {
            return e;
        }
    }

    async subscribeToCameraAsync(identifier, timeout = 10000) {
        try {
            if (!(await this.waitForAvailableTokens(1))) {
                return this.tokenErrorResponse();
            }

            return await this.sendRequestAsync({
                cameraSubscribe: {
                    cameraId: identifier
                }
            }, timeout).catch((e) => {
                return e;
            });
        }
        catch (e) {
            return e;
        }
    }

    async unsubscribeFromCameraAsync(timeout = 10000) {
        try {
            if (!(await this.waitForAvailableTokens(1))) {
                return this.tokenErrorResponse();
            }

            return await this.sendRequestAsync({
                cameraUnsubscribe: {}
            }, timeout).catch((e) => {
                return e;
            });
        }
        catch (e) {
            return e;
        }
    }

    async sendCameraInputAsync(buttons, x, y, timeout = 1000) {
        try {
            if (!(await this.waitForAvailableTokens(0.01))) {
                return this.tokenErrorResponse();
            }

            return await this.sendRequestAsync({
                cameraInput: {
                    buttons: buttons,
                    mouseDelta: {
                        x: x,
                        y: y
                    }
                }
            }, timeout).catch((e) => {
                return e;
            });
        }
        catch (e) {
            return e;
        }
    }

    async promoteToLeaderAsync(steamId, timeout = 10000) {
        try {
            if (!(await this.waitForAvailableTokens(1))) {
                return this.tokenErrorResponse();
            }

            return await this.sendRequestAsync({
                promoteToLeader: {
                    steamId: steamId
                }
            }, timeout).catch((e) => {
                return e;
            });
        }
        catch (e) {
            return e;
        }
    }

    async getTeamChatAsync(timeout = 10000) {
        try {
            if (!(await this.waitForAvailableTokens(1))) {
                return this.tokenErrorResponse();
            }

            return await this.sendRequestAsync({
                getTeamChat: {}
            }, timeout).catch((e) => {
                return e;
            })
        }
        catch (e) {
            return e;
        }
    }

    async getClanInfoAsync(timeout = 10000) {
        try {
            if (!(await this.waitForAvailableTokens(1))) {
                return this.tokenErrorResponse();
            }

            return await this.sendRequestAsync({
                getClanInfo: {}
            }, timeout).catch((e) => {
                return e;
            })
        }
        catch (e) {
            return e;
        }
    }

    /*
        The clan chat history of the account (AppResponse.clanChat). An account that is in no clan, or a server that does
        not support the clan chat, answers with an empty response - classify it with util/responseUtils.js.
    */
    async getClanChatAsync(timeout = 10000) {
        try {
            if (!(await this.waitForAvailableTokens(1))) {
                return this.tokenErrorResponse();
            }

            return await this.sendRequestAsync(RustPlusApi.buildRequest('getClanChat'), timeout).catch((e) => {
                return e;
            })
        }
        catch (e) {
            return e;
        }
    }

    /*
        Sets the message of the day of the clan. The server checks the permission of the account's role (canSetMotd),
        a rejected change comes back as an AppError.
    */
    async setClanMotdAsync(message, timeout = 10000) {
        try {
            if (!(await this.waitForAvailableTokens(1))) {
                return this.tokenErrorResponse();
            }

            return await this.sendRequestAsync(RustPlusApi.buildRequest('setClanMotd', {
                message: `${message}`
            }), timeout).catch((e) => {
                return e;
            })
        }
        catch (e) {
            return e;
        }
    }

    /*
        The Nexus auth token of the server (AppResponse.nexusAuth). Servers that are not tracked by the Rust+ Nexus
        answer with an empty response.
    */
    async getNexusAuthAsync(appKey, timeout = 10000) {
        try {
            if (!(await this.waitForAvailableTokens(1))) {
                return this.tokenErrorResponse();
            }

            return await this.sendRequestAsync(RustPlusApi.buildRequest('getNexusAuth', {
                appKey: `${appKey}`
            }), timeout).catch((e) => {
                return e;
            })
        }
        catch (e) {
            return e;
        }
    }

    async checkSubscriptionAsync(id, timeout = 10000) {
        try {
            if (!(await this.waitForAvailableTokens(1))) {
                return this.tokenErrorResponse();
            }

            return await this.sendRequestAsync({
                entityId: id,
                checkSubscription: {}
            }, timeout).catch((e) => {
                return e;
            });
        }
        catch (e) {
            return e;
        }
    }

    async setSubscriptionAsync(id, value, timeout = 10000) {
        try {
            if (!(await this.waitForAvailableTokens(1))) {
                return this.tokenErrorResponse();
            }

            return await this.sendRequestAsync({
                entityId: id,
                setSubscription: {
                    value: value
                }
            }, timeout).catch((e) => {
                return e;
            });
        }
        catch (e) {
            return e;
        }
    }

    async getCameraFrameAsync(identifier, frame, timeout = 10000) {
        try {
            if (!(await this.waitForAvailableTokens(2))) {
                return this.tokenErrorResponse();
            }

            return await this.sendRequestAsync({
                getCameraFrame: {
                    identifier: identifier,
                    frame: frame
                }
            }, timeout).catch((e) => {
                return e;
            });
        }
        catch (e) {
            return e;
        }
    }

    /*
        `options.expectNotFound` marks the requests of a device round: a device that the server does not know anymore
        answers not_found, which is a normal answer for it (the caller remembers it and asks it again in an hour). Such
        a line is written to the debug log instead of the console, a timeout or another error stays an error.
    */
    async isResponseValid(response, options) {
        /*
            Every failing branch names the caller (file:line): the same not_found line comes from a dozen rounds and the
            console could not tell them apart (see util/callSite.js).
        */
        const callSite = CallSite.describe(['RustPlus.js']);
        const where = callSite === null ? '' : ` (${callSite})`;

        if (response === undefined) {
            this.log(Client.client.intlGet(null, 'errorCap'),
                Client.client.intlGet(null, 'responseIsUndefined') + where, 'error');
            return false;
        }
        else if (response instanceof Error) {
            /* A timeout, a closed relay socket or an AppError - log what actually happened. */
            const message = `${response.message}`;
            const isTimeout = message.includes('Timeout reached while waiting for response');

            /* The socket closed with the request open: the DISCONNECTED line already says so (util/rustplusSocket.js). */
            if (response.code === RustPlusSocket.RELAY_CLOSED_CODE) {
                this.log(Client.client.intlGet(null, 'infoCap'), message + where, 'debug');
                return false;
            }

            /*
                options.timeoutIsWarning: the poll asks again on its next tick and reconnects after several failed polls
                in a row (handlers/pollingHandler.js), so one unanswered poll request is a warning, not an error.
            */
            const isWarning = isTimeout && Boolean(options && options.timeoutIsWarning);

            this.log(Client.client.intlGet(null, isWarning ? 'warningCap' : 'errorCap'),
                (isTimeout ? Client.client.intlGet(null, 'responseTimeout') : message) + where,
                isWarning ? 'warn' : 'error');
            return false;
        }
        else if (response.hasOwnProperty('error')) {
            /*
                An empty token bucket is a local condition (the request never left), so it is a warning: the next poll
                simply retries. A real AppError of the server stays an error.
            */
            const isLocal = response.hasOwnProperty('localError');
            const isExpectedNotFound = Boolean(options && options.expectNotFound) &&
                `${response.error}` === 'not_found';

            this.log(Client.client.intlGet(null, isLocal ? 'warningCap' : 'errorCap'),
                Client.client.intlGet(null, 'responseContainError', {
                    error: response.error
                }) + where, isExpectedNotFound ? 'debug' : (isLocal ? 'warn' : 'error'));
            return false;
        }
        else if (Object.keys(response).length === 0) {
            /*
                An empty answer is not a normal answer of the game server (it sends that for a request it does not
                support). Polling on would hide the problem, and stopping the loop silently is worse - count it as a
                failed cycle so the watchdog rebuilds the connection (see handlers/pollingHandler.js).
            */
            this.log(Client.client.intlGet(null, 'errorCap'),
                Client.client.intlGet(null, 'responseIsEmpty') + where, 'error');
            return false;
        }
        return true;
    }

    /* Commands */

    getCommandAfk() {
        let string = '';
        for (const player of this.team.players) {
            if (player.isOnline) {
                if (player.getAfkSeconds() >= Constants.AFK_TIME_SECONDS) {
                    string += `${player.name} [${player.getAfkTime('dhs')}], `;
                }
            }
        }

        return string !== '' ? `${string.slice(0, -2)}.` : Client.client.intlGet(this.guildId, 'noOneIsAfk');
    }

    getCommandAlive(command) {
        const prefix = this.generalSettings.prefix;
        const commandAlive = `${prefix}${Client.client.intlGet(this.guildId, 'commandSyntaxAlive')}`;
        const commandAliveEn = `${prefix}${Client.client.intlGet('en', 'commandSyntaxAlive')}`;
        let name = null;

        if (command.toLowerCase() === `${commandAlive}` || command.toLowerCase() === `${commandAliveEn}`) {
            const player = this.team.getPlayerLongestAlive();
            return Client.client.intlGet(this.guildId, 'hasBeenAliveLongest', {
                name: player.name,
                time: player.getAliveTime()
            });
        }
        else if (command.toLowerCase().startsWith(`${commandAlive} `)) {
            name = command.slice(`${commandAlive} `.length).trim();
        }
        else if (command.toLowerCase().startsWith(`${commandAliveEn} `)) {
            name = command.slice(`${commandAliveEn} `.length).trim();
        }

        if (name === null) return null;

        for (const player of this.team.players) {
            if (player.name.includes(name)) {
                return Client.client.intlGet(this.guildId, 'playerHasBeenAliveFor', {
                    name: player.name,
                    time: player.getAliveTime()
                });
            }
        }

        return Client.client.intlGet(this.guildId, 'couldNotFindTeammate', {
            name: name
        });
    }

    getCommandCargo(isInfoChannel = false) {
        const strings = [];
        let unhandled = this.mapMarkers.cargoShips.map(e => e.id);
        for (const [id, timer] of Object.entries(this.mapMarkers.cargoShipEgressTimers)) {
            const cargoShip = this.mapMarkers.getMarkerByTypeId(this.mapMarkers.types.CargoShip, parseInt(id));
            const time = Timer.getTimeLeftOfTimer(timer);
            if (time) {
                if (isInfoChannel) {
                    return Client.client.intlGet(this.guildId, 'egressInTime', {
                        time: Timer.getTimeLeftOfTimer(timer, 's'),
                        location: cargoShip.location.string
                    });
                }
                else {
                    strings.push(Client.client.intlGet(this.guildId, 'timeBeforeCargoEntersEgress', {
                        time: time,
                        location: cargoShip.location.string
                    }));
                }
            }
            unhandled = unhandled.filter(e => e != parseInt(id));
        }

        if (unhandled.length > 0) {
            for (const id of unhandled) {
                const cargoShip = this.mapMarkers.getMarkerByTypeId(this.mapMarkers.types.CargoShip, id);
                if (cargoShip.onItsWayOut) {
                    if (isInfoChannel) {
                        return Client.client.intlGet(this.guildId, 'leavingMapAt', {
                            location: cargoShip.location.string
                        });
                    }
                    else {
                        strings.push(Client.client.intlGet(this.guildId, 'cargoLeavingMapAt', {
                            location: cargoShip.location.string
                        }));
                    }
                }
                else {
                    if (isInfoChannel) {
                        return Client.client.intlGet(this.guildId, 'cargoAt', {
                            location: cargoShip.location.string
                        });
                    }
                    else {
                        strings.push(Client.client.intlGet(this.guildId, 'cargoLocatedAt', {
                            location: cargoShip.location.string
                        }));
                    }
                }
            }
        }

        if (strings.length === 0) {
            if (this.mapMarkers.timeSinceCargoShipWasOut === null) {
                if (isInfoChannel) {
                    return Client.client.intlGet(this.guildId, 'notActive');
                }
                else {
                    return Client.client.intlGet(this.guildId, 'cargoNotCurrentlyOnMap');
                }
            }
            else {
                const secondsSince = (new Date() - this.mapMarkers.timeSinceCargoShipWasOut) / 1000;
                if (isInfoChannel) {
                    return Client.client.intlGet(this.guildId, 'timeSinceLast', {
                        time: Timer.secondsToFullScale(secondsSince)
                    });
                }
                else {
                    return Client.client.intlGet(this.guildId, 'timeSinceCargoLeft', {
                        time: Timer.secondsToFullScale(secondsSince)
                    });
                }
            }
        }

        return strings;
    }

    getCommandChinook(isInfoChannel = false) {
        const strings = [];
        for (const ch47 of this.mapMarkers.ch47s) {
            if (ch47.ch47Type === 'crate') {
                if (isInfoChannel) {
                    return Client.client.intlGet(this.guildId, 'atLocation', {
                        location: ch47.location.string
                    });
                }
                else {
                    strings.push(Client.client.intlGet(this.guildId, 'chinook47Located', {
                        location: ch47.location.string
                    }));
                }
            }
        }

        if (strings.length === 0) {
            if (this.mapMarkers.timeSinceCH47WasOut === null) {
                return isInfoChannel ? Client.client.intlGet(this.guildId, 'notActive') :
                    Client.client.intlGet(this.guildId, 'chinook47NotOnMap');
            }
            else {
                const secondsSince = (new Date() - this.mapMarkers.timeSinceCH47WasOut) / 1000;
                if (isInfoChannel) {
                    return Client.client.intlGet(this.guildId, 'timeSinceLast', {
                        time: Timer.secondsToFullScale(secondsSince, 's')
                    });
                }
                else {
                    strings.push(Client.client.intlGet(this.guildId, 'timeSinceChinook47OnMap', {
                        time: Timer.secondsToFullScale(secondsSince)
                    }));
                }
            }
        }

        return strings;
    }

    getCommandConnection(command) {
        const prefix = this.generalSettings.prefix;
        const commandConnection = `${prefix}${Client.client.intlGet(this.guildId, 'commandSyntaxConnection')}`;
        const commandConnectionEn = `${prefix}${Client.client.intlGet('en', 'commandSyntaxConnection')}`;
        const commandConnections = `${prefix}${Client.client.intlGet(this.guildId, 'commandSyntaxConnections')}`;
        const commandConnectionsEn = `${prefix}${Client.client.intlGet('en', 'commandSyntaxConnections')}`;

        if (command.toLowerCase().startsWith(`${commandConnections}`) ||
            command.toLowerCase().startsWith(`${commandConnectionsEn}`)) {
            let number = null;
            if (command.toLowerCase().startsWith(`${commandConnections}`)) {
                number = parseInt(command.slice(`${commandConnections}`.length).trim());
            }
            else {
                number = parseInt(command.slice(`${commandConnectionsEn}`.length).trim());
            }

            if (this.allConnections.length === 0) {
                return Client.client.intlGet(this.guildId, 'noRegisteredConnectionEvents');
            }

            const strings = [];
            let counter = 1;
            for (const event of this.allConnections) {
                if (counter === 6) break;
                if (number === counter) return event;

                strings.push(event);
                counter += 1;
            }

            return strings;
        }
        else if (command.toLowerCase().startsWith(`${commandConnection} `) ||
            command.toLowerCase().startsWith(`${commandConnectionEn} `)) {
            if (command.toLowerCase().startsWith(`${commandConnection} `)) {
                command = command.slice(`${commandConnection} `.length).trim();
            }
            else {
                command = command.slice(`${commandConnectionEn} `.length).trim();
            }
            const name = command.replace(/ .*/, '');
            const number = parseInt(command.slice(name.length + 1));

            for (const player of this.team.players) {
                if (player.name.includes(name)) {
                    if (!this.playerConnections.hasOwnProperty(player.steamId)) {
                        this.playerConnections[player.steamId] = [];
                    }

                    if (this.playerConnections[player.steamId].length === 0) {
                        return Client.client.intlGet(this.guildId, 'noRegisteredConnectionEventsUser', {
                            user: player.name
                        });
                    }

                    const strings = [];
                    let counter = 1;
                    for (const event of this.playerConnections[player.steamId]) {
                        if (counter === 6) break;
                        if (number === counter) return event;

                        strings.push(event);
                        counter += 1;
                    }

                    return strings;
                }
            }

            return Client.client.intlGet(this.guildId, 'couldNotFindTeammate', {
                name: name
            });
        }

        return null;
    }

    getCommandCraft(command) {
        const prefix = this.generalSettings.prefix;
        const commandCraft = `${prefix}${Client.client.intlGet(this.guildId, 'commandSyntaxCraft')}`;
        const commandCraftEn = `${prefix}${Client.client.intlGet('en', 'commandSyntaxCraft')}`;

        if (command.toLowerCase().startsWith(`${commandCraft} `)) {
            command = command.slice(`${commandCraft} `.length).trim();
        }
        else {
            command = command.slice(`${commandCraftEn} `.length).trim();
        }

        const words = command.split(' ');
        const lastWord = words[words.length - 1];
        const lastWordLength = lastWord.length;
        const restString = command.slice(0, -(lastWordLength)).trim();

        let itemSearchName = null, itemSearchQuantity = null;
        if (isNaN(lastWord)) {
            itemSearchName = command;
            itemSearchQuantity = 1;
        }
        else {
            itemSearchName = restString;
            itemSearchQuantity = parseInt(lastWord);
        }

        const item = Client.client.items.getClosestItemIdByName(itemSearchName)
        if (item === null || itemSearchName === '') {
            const str = Client.client.intlGet(this.guildId, 'noItemWithNameFound', {
                name: itemSearchName
            });
            return str;
        }

        const itemId = item;
        const itemName = Client.client.items.getName(itemId);
        const quantity = itemSearchQuantity;

        const craftDetails = Client.client.rustlabs.getCraftDetailsById(itemId);
        if (craftDetails === null) {
            const str = Client.client.intlGet(this.guildId, 'couldNotFindCraftDetails', {
                name: itemName
            });
            return str;
        }

        let str = `${itemName} `;
        if (quantity === 1) {
            str += `(${craftDetails[2].timeString}): `;
        }
        else {
            const time = Timer.secondsToFullScale(craftDetails[2].time * quantity, '', true);
            str += `x${quantity} (${time}): `;
        }

        for (const ingredient of craftDetails[2].ingredients) {
            const ingredientName = Client.client.items.getName(ingredient.id);
            str += `${ingredientName} x${ingredient.quantity * quantity}, `;
        }

        str = str.slice(0, -2);

        return str;
    }

    async getCommandDeath(command, callerSteamId) {
        const prefix = this.generalSettings.prefix;
        const commandDeath = `${prefix}${Client.client.intlGet(this.guildId, 'commandSyntaxDeath')}`;
        const commandDeathEn = `${prefix}${Client.client.intlGet('en', 'commandSyntaxDeath')}`;
        const commandDeaths = `${prefix}${Client.client.intlGet(this.guildId, 'commandSyntaxDeaths')}`;
        const commandDeathsEn = `${prefix}${Client.client.intlGet('en', 'commandSyntaxDeaths')}`;

        const teamInfo = await this.getTeamInfoAsync();
        if (!(await this.isResponseValid(teamInfo))) return null;
        TeamHandler.handler(this, Client.client, teamInfo.teamInfo);
        this.team.updateTeam(teamInfo.teamInfo);

        const caller = this.team.getPlayer(callerSteamId);

        if (command.toLowerCase().startsWith(`${commandDeaths}`) ||
            command.toLowerCase().startsWith(`${commandDeathsEn}`)) {
            let number = null;
            if (command.toLowerCase().startsWith(`${commandDeaths}`)) {
                number = parseInt(command.slice(`${commandDeaths}`.length).trim());
            }
            else {
                number = parseInt(command.slice(`${commandDeathsEn}`.length).trim());
            }

            if (this.allDeaths.length === 0) {
                return Client.client.intlGet(this.guildId, 'noRegisteredDeathEvents');
            }

            const strings = [];
            let counter = 1;
            for (const event of this.allDeaths) {
                if (counter === 6) break;
                const location = event.location;

                let str = `${event.time} - ${event.name}: `;
                if (event.location === null) {
                    if (counter === number) return `${str}${Client.client.intlGet(this.guildId, 'unknown')}`;
                    strings.push(`${str}${Client.client.intlGet(this.guildId, 'unknown')}`);
                }
                else {
                    const distance = Math.floor(Map.getDistance(caller.x, caller.y, location.x, location.y));
                    const direction = Map.getAngleBetweenPoints(caller.x, caller.y, location.x, location.y);
                    const grid = location.location;
                    str += Client.client.intlGet(this.guildId, 'distanceDirectionGrid', {
                        distance: distance, direction: direction, grid: grid
                    });
                    if (counter === number) return str;
                    strings.push(str);
                }

                counter += 1;
            }

            return strings;
        }

        if (command.toLowerCase().startsWith(`${commandDeath} `)) {
            command = command.slice(`${commandDeath} `.length).trim();
        }
        else {
            command = command.slice(`${commandDeathEn} `.length).trim();
        }
        const name = command.replace(/ .*/, '');
        const number = parseInt(command.slice(name.length + 1));

        for (const player of this.team.players) {
            if (player.name.includes(name)) {
                if (!this.playerDeaths.hasOwnProperty(player.steamId)) {
                    this.playerDeaths[player.steamId] = [];
                }

                if (this.playerDeaths[player.steamId].length === 0) {
                    return Client.client.intlGet(this.guildId, 'noRegisteredDeathEventsUser', {
                        user: player.name
                    });
                }

                const strings = [];
                let counter = 1;
                for (const event of this.playerDeaths[player.steamId]) {
                    if (counter === 6) break;
                    const location = event.location;

                    let str = `${event.time} - `;
                    if (event.location === null) {
                        if (counter === number) return `${str}${Client.client.intlGet(this.guildId, 'unknown')}`;
                        strings.push(`${str}${Client.client.intlGet(this.guildId, 'unknown')}`);
                    }
                    else {
                        const distance = Math.floor(Map.getDistance(caller.x, caller.y, location.x, location.y));
                        const direction = Map.getAngleBetweenPoints(caller.x, caller.y, location.x, location.y);
                        const grid = location.location;
                        str += Client.client.intlGet(this.guildId, 'distanceDirectionGrid', {
                            distance: distance, direction: direction, grid: grid
                        });
                        if (counter === number) return str;
                        strings.push(str);
                    }

                    counter += 1;
                }

                return strings;
            }
        }

        return Client.client.intlGet(this.guildId, 'couldNotIdentifyMember', {
            name: name
        });
    }

    getCommandDecay(command) {
        const prefix = this.generalSettings.prefix;
        const commandDecay = `${prefix}${Client.client.intlGet(this.guildId, 'commandSyntaxDecay')}`;
        const commandDecayEn = `${prefix}${Client.client.intlGet('en', 'commandSyntaxDecay')}`;

        if (command.toLowerCase().startsWith(`${commandDecay} `)) {
            command = command.slice(`${commandDecay} `.length).trim();
        }
        else {
            command = command.slice(`${commandDecayEn} `.length).trim();
        }

        const words = command.split(' ');
        const lastWord = words[words.length - 1];
        const lastWordLength = lastWord.length;
        const restString = command.slice(0, -(lastWordLength)).trim();

        let decayItemName = null, decayItemHp = null;
        if (isNaN(lastWord)) {
            decayItemName = command;
        }
        else {
            decayItemName = restString;
            decayItemHp = parseInt(lastWord);
        }

        let itemId = null;
        let type = 'items';

        let foundName = null;
        if (!foundName) {
            foundName = Client.client.rustlabs.getClosestOtherNameByName(decayItemName);
            if (foundName) {
                if (Client.client.rustlabs.decayData['other'].hasOwnProperty(foundName)) {
                    type = 'other';
                }
                else {
                    foundName = null;
                }
            }
        }

        if (!foundName) {
            foundName = Client.client.rustlabs.getClosestBuildingBlockNameByName(decayItemName);
            if (foundName) {
                if (Client.client.rustlabs.decayData['buildingBlocks'].hasOwnProperty(foundName)) {
                    type = 'buildingBlocks';
                }
                else {
                    foundName = null;
                }
            }
        }

        if (!foundName) {
            foundName = Client.client.items.getClosestItemIdByName(decayItemName);
            if (foundName) {
                if (!Client.client.rustlabs.decayData['items'].hasOwnProperty(foundName)) {
                    foundName = null;
                }
            }
        }

        if (!foundName) {
            const str = Client.client.intlGet(this.guildId, 'noItemWithNameFound', {
                name: decayItemName
            });
            return str;
        }
        itemId = foundName;

        let itemName = null;
        let decayDetails = null;
        if (type === 'items') {
            itemName = Client.client.items.getName(itemId);
            decayDetails = Client.client.rustlabs.getDecayDetailsById(itemId);
        }
        else {
            itemName = itemId;
            decayDetails = Client.client.rustlabs.getDecayDetailsByName(itemId);
        }

        if (decayDetails === null) {
            const str = Client.client.intlGet(this.guildId, 'couldNotFindDecayDetails', {
                name: itemName
            });
            return str;
        }

        const details = decayDetails[3];

        const hp = decayItemHp === null ? details.hp : decayItemHp;
        if (hp > details.hp) {
            const str = Client.client.intlGet(this.guildId, 'hpExceedMax', {
                hp: hp,
                max: details.hp
            });
            return str;
        }

        const decayMultiplier = hp / details.hp;

        let decayString = `${itemName} (${hp}/${details.hp}) `;
        const decayStrings = [];
        if (details.decayString !== null) {
            let str = `${Client.client.intlGet(this.guildId, 'decay')}: `;
            if (hp === details.hp) {
                decayStrings.push(`${str}${details.decayString}`);
            }
            else {
                const time = Timer.secondsToFullScale(Math.floor(details.decay * decayMultiplier));
                decayStrings.push(`${str}${time}`);
            }
        }

        if (details.decayOutsideString !== null) {
            let str = `${Client.client.intlGet(this.guildId, 'outside')}: `;
            if (hp === details.hp) {
                decayStrings.push(`${str}${details.decayOutsideString}`);
            }
            else {
                const time = Timer.secondsToFullScale(Math.floor(details.decayOutside * decayMultiplier));
                decayStrings.push(`${str}${time}`);
            }
        }

        if (details.decayInsideString !== null) {
            let str = `${Client.client.intlGet(this.guildId, 'inside')}: `;
            if (hp === details.hp) {
                decayStrings.push(`${str}${details.decayInsideString}`);
            }
            else {
                const time = Timer.secondsToFullScale(Math.floor(details.decayInside * decayMultiplier));
                decayStrings.push(`${str}${time}`);
            }
        }

        if (details.decayUnderwaterString !== null) {
            let str = `${Client.client.intlGet(this.guildId, 'underwater')}: `;
            if (hp === details.hp) {
                decayStrings.push(`${str}${details.decayUnderwaterString}`);
            }
            else {
                const time = Timer.secondsToFullScale(Math.floor(details.decayUnderwater * decayMultiplier));
                decayStrings.push(`${str}${time}`);
            }
        }
        decayString += `${decayStrings.join(', ')}.`;

        return decayString;
    }

    getCommandDespawn(command) {
        const prefix = this.generalSettings.prefix;
        const commandDespawn = `${prefix}${Client.client.intlGet(this.guildId, 'commandSyntaxDespawn')}`;
        const commandDespawnEn = `${prefix}${Client.client.intlGet('en', 'commandSyntaxDespawn')}`;

        if (command.toLowerCase().startsWith(`${commandDespawn} `)) {
            command = command.slice(`${commandDespawn} `.length).trim();
        }
        else {
            command = command.slice(`${commandDespawnEn} `.length).trim();
        }

        const itemId = Client.client.items.getClosestItemIdByName(command);
        if (itemId === null) {
            return Client.client.intlGet(this.guildId, 'noItemWithNameFound', {
                name: command
            });
        }

        const itemName = Client.client.items.getName(itemId);
        const despawnDetails = Client.client.rustlabs.getDespawnDetailsById(itemId);
        if (despawnDetails === null) {
            return Client.client.intlGet(this.guildId, 'couldNotFindDespawnDetails', {
                name: itemName
            });
        }

        const despawnTime = despawnDetails[2].timeString;

        return Client.client.intlGet(this.guildId, 'despawnTimeOfItem', {
            item: itemName,
            time: despawnTime
        });
    }

    getCommandEvents(command) {
        const prefix = this.generalSettings.prefix;
        const commandEvents = `${prefix}${Client.client.intlGet(this.guildId, 'commandSyntaxEvents')}`;
        const commandEventsEn = `${prefix}${Client.client.intlGet('en', 'commandSyntaxEvents')}`;
        const commandCargo = `${Client.client.intlGet(this.guildId, 'commandSyntaxCargo')}`;
        const commandCargoEn = `${Client.client.intlGet('en', 'commandSyntaxCargo')}`;
        const commandHeli = `${Client.client.intlGet(this.guildId, 'commandSyntaxHeli')}`;
        const commandHeliEn = `${Client.client.intlGet('en', 'commandSyntaxHeli')}`;
        const commandSmall = `${Client.client.intlGet(this.guildId, 'commandSyntaxSmall')}`;
        const commandSmallEn = `${Client.client.intlGet('en', 'commandSyntaxSmall')}`;
        const commandLarge = `${Client.client.intlGet(this.guildId, 'commandSyntaxLarge')}`;
        const commandLargeEn = `${Client.client.intlGet('en', 'commandSyntaxLarge')}`;
        const commandChinook = `${Client.client.intlGet(this.guildId, 'commandSyntaxChinook')}`;
        const commandChinookEn = `${Client.client.intlGet('en', 'commandSyntaxChinook')}`;
        const commandTravelingVendor = `${Client.client.intlGet(this.guildId, 'commandSyntaxTravelingVendor')}`;
        const commandTravelingVendorEn = `${Client.client.intlGet('en', 'commandSyntaxTravelingVendor')}`;
        const commandDeepSea = `${Client.client.intlGet(this.guildId, 'commandSyntaxDeepSea')}`;
        const commandDeepSeaEn = `${Client.client.intlGet('en', 'commandSyntaxDeepSea')}`;

        const EVENTS = [commandCargo, commandCargoEn, commandHeli, commandHeliEn, commandSmall,
            commandSmallEn, commandLarge, commandLargeEn, commandChinook, commandChinookEn, 
            commandTravelingVendor, commandTravelingVendorEn, commandDeepSea, commandDeepSeaEn];

        if (command.toLowerCase().startsWith(`${commandEvents}`)) {
            command = command.slice(`${commandEvents}`.length).trim();
        }
        else {
            command = command.slice(`${commandEventsEn}`.length).trim();
        }

        let event = command.replace(/ .*/, '').toLowerCase();
        let number = command.slice(event.length + 1);

        if (event === '') {
            event = 'all';
            number = 5;
        }
        else if (event !== '' && EVENTS.includes(event)) {
            if (number === '') {
                number = 5;
            }
            else {
                number = parseInt(number);
                if (isNaN(number)) {
                    number = 5;
                }
            }
        }
        else if (event !== '' && !EVENTS.includes(event)) {
            number = parseInt(event);
            event = 'all';
            if (isNaN(number)) {
                number = 5;
            }
        }
        else {
            event = 'all';
            number = 5;
        }

        switch (event) {
            case commandCargoEn:
            case commandCargo: {
                event = 'cargo';
            } break;

            case commandHeliEn:
            case commandHeli: {
                event = 'heli';
            } break;

            case commandSmallEn:
            case commandSmall: {
                event = 'small';
            } break;

            case commandLargeEn:
            case commandLarge: {
                event = 'large';
            } break;

            case commandChinookEn:
            case commandChinook: {
                event = 'chinook';
            } break;

            case commandTravelingVendorEn:
            case commandTravelingVendor: {
                event = 'travelingVendor';
            } break;

            case commandDeepSeaEn:
            case commandDeepSea: {
                event = 'deepSea';
            } break;

            default: {
                event = 'all';
            } break;
        }

        const strings = [];
        let counter = 0;
        for (const e of this.events[event]) {
            if (counter === 5 || counter === number) break;
            strings.push(e);
            counter += 1;
        }

        if (strings.length === 0) {
            return Client.client.intlGet(this.guildId, 'noRegisteredEvents');
        }

        return strings;
    }

    getCommandHeli(isInfoChannel = false) {
        const strings = [];
        for (const patrolHelicopter of this.mapMarkers.patrolHelicopters) {
            if (isInfoChannel) {
                return Client.client.intlGet(this.guildId, 'atLocation', {
                    location: patrolHelicopter.location.string
                });
            }
            else {
                strings.push(Client.client.intlGet(this.guildId, 'patrolHelicopterLocatedAt', {
                    location: patrolHelicopter.location.string
                }));
            }
        }

        if (strings.length === 0) {
            const wasOnMap = this.mapMarkers.timeSincePatrolHelicopterWasOnMap;
            const wasDestroyed = this.mapMarkers.timeSincePatrolHelicopterWasDestroyed;

            if (wasOnMap == null && wasDestroyed === null) {
                return isInfoChannel ? Client.client.intlGet(this.guildId, 'notActive') :
                    Client.client.intlGet(this.guildId, 'patrolHelicopterNotCurrentlyOnMap');
            }
            else if (wasOnMap !== null && wasDestroyed === null) {
                const secondsSince = (new Date() - wasOnMap) / 1000;
                if (isInfoChannel) {
                    const timeSince = Timer.secondsToFullScale(secondsSince, 's');
                    return Client.client.intlGet(this.guildId, 'timeSinceLast', {
                        time: timeSince
                    });
                }
                else {
                    const timeSince = Timer.secondsToFullScale(secondsSince);
                    return Client.client.intlGet(this.guildId, 'timeSincePatrolHelicopterWasOnMap', {
                        time: timeSince
                    });
                }
            }
            else if (wasOnMap !== null && wasDestroyed !== null) {
                if (isInfoChannel) {
                    const timeSinceOnMap = Timer.secondsToFullScale((new Date() - wasOnMap) / 1000, 's');
                    const timeSinceDestroyed = Timer.secondsToFullScale((new Date() - wasDestroyed) / 1000, 's');
                    return Client.client.intlGet(this.guildId, 'timeSinceLastSinceDestroyedShort', {
                        time1: timeSinceOnMap,
                        time2: timeSinceDestroyed,
                        location: this.mapMarkers.patrolHelicopterDestroyedLocation === null ? '' :
                            ` [${this.mapMarkers.patrolHelicopterDestroyedLocation}]`
                    });
                }
                else {
                    const timeSinceOnMap = Timer.secondsToFullScale((new Date() - wasOnMap) / 1000);
                    const timeSinceDestroyed = Timer.secondsToFullScale((new Date() - wasDestroyed) / 1000);
                    return Client.client.intlGet(this.guildId, 'timeSinceLastSinceDestroyedLong', {
                        time1: timeSinceOnMap,
                        time2: timeSinceDestroyed,
                        location: this.mapMarkers.patrolHelicopterDestroyedLocation === null ? '' :
                            ` [${this.mapMarkers.patrolHelicopterDestroyedLocation}]`
                    });
                }
            }
        }

        return strings;
    }

    getCommandLarge(isInfoChannel = false) {
        const strings = [];
        if (this.mapMarkers.crateLargeOilRigTimer) {
            const time = Timer.getTimeLeftOfTimer(this.mapMarkers.crateLargeOilRigTimer);
            if (time) {
                if (isInfoChannel) {
                    return Client.client.intlGet(this.guildId, 'timeUntilUnlocksAt', {
                        time: Timer.getTimeLeftOfTimer(this.mapMarkers.crateLargeOilRigTimer, 's'),
                        location: this.mapMarkers.crateLargeOilRigLocation
                    });
                }
                else {
                    strings.push(Client.client.intlGet(this.guildId, 'timeBeforeCrateAtLargeOilRigUnlocks', {
                        time: time,
                        location: this.mapMarkers.crateLargeOilRigLocation
                    }));
                }
            }
        }

        if (strings.length === 0) {
            if (this.mapMarkers.timeSinceLargeOilRigWasTriggered === null) {
                return isInfoChannel ? Client.client.intlGet(this.guildId, 'noData') :
                    Client.client.intlGet(this.guildId, 'noDataOnLargeOilRig');
            }
            else {
                const secondsSince = (new Date() - this.mapMarkers.timeSinceLargeOilRigWasTriggered) / 1000;
                if (isInfoChannel) {
                    return Client.client.intlGet(this.guildId, 'timeSinceLastEvent', {
                        time: Timer.secondsToFullScale(secondsSince, 's')
                    });
                }
                else {
                    return Client.client.intlGet(this.guildId, 'timeSinceHeavyScientistsOnLarge', {
                        time: Timer.secondsToFullScale(secondsSince)
                    });
                }
            }
        }

        return strings;
    }

    async getCommandLeader(command, callerSteamId) {
        const prefix = this.generalSettings.prefix;
        const commandLeader = `${prefix}${Client.client.intlGet(this.guildId, 'commandSyntaxLeader')}`;
        const commandLeaderEn = `${prefix}${Client.client.intlGet('en', 'commandSyntaxLeader')}`;

        if (!this.generalSettings.leaderCommandEnabled) {
            return Client.client.intlGet(this.guildId, 'leaderCommandIsDisabled');
        }

        const instance = Client.client.getInstance(this.guildId);
        /* Empty when the server has no lite mirror, Object.keys() is used on it below. */
        const serverListLite = RustPlusSync.getServerListLiteEntry(instance, this.serverId);

        if (!Object.keys(serverListLite).includes(this.team.leaderSteamId)) {
            let names = '';
            for (const player of this.team.players) {
                if (Object.keys(serverListLite).includes(player.steamId)) {
                    names += `${player.name}, `
                }
            }
            names = names.slice(0, -2);

            return Client.client.intlGet(this.guildId, 'leaderCommandOnlyWorks', {
                name: names
            });
        }

        if (command.toLowerCase() === `${commandLeader}` || command.toLowerCase() === `${commandLeaderEn}`) {
            if (callerSteamId === null) return null;

            if (this.team.leaderSteamId !== callerSteamId) {
                if (this.generalSettings.leaderCommandOnlyForPaired) {
                    if (!Object.keys(serverListLite).includes(callerSteamId)) {
                        return Client.client.intlGet(this.guildId, 'youAreNotPairedWithServer');
                    }
                }

                if (this.team.leaderSteamId === this.playerId) {
                    await this.team.changeLeadership(callerSteamId);
                }
                else {
                    this.leaderRustPlusInstance.promoteToLeaderAsync(callerSteamId);
                }

                const player = this.team.getPlayer(callerSteamId);
                return Client.client.intlGet(this.guildId, 'leaderTransferred', {
                    name: player.name
                });
            }
            else {
                return Client.client.intlGet(this.guildId, 'youAreAlreadyLeader');
            }
        }
        else if (command.toLowerCase().startsWith(`${commandLeader} `) ||
            command.toLowerCase().startsWith(`${commandLeaderEn} `)) {
            let name = null;
            if (command.toLowerCase().startsWith(`${commandLeader} `)) {
                name = command.slice(`${commandLeader} `.length).trim();
            }
            else {
                name = command.slice(`${commandLeaderEn} `.length).trim();
            }

            /*
                The whole name (case ignored) of exactly one teammate: a part of a name ("a") or a name two players
                share must not hand the leadership to whoever comes first.
            */
            const nameLowerCase = name.toLowerCase();
            const matches = name === '' ? [] :
                this.team.players.filter(e => typeof e.name === 'string' && e.name.toLowerCase() === nameLowerCase);

            if (matches.length === 1) {
                const player = matches[0];
                if (this.team.leaderSteamId === player.steamId) {
                    return Client.client.intlGet(this.guildId, 'leaderAlreadyLeader', {
                        name: player.name
                    });
                }

                if (this.generalSettings.leaderCommandOnlyForPaired) {
                    if (!Object.keys(serverListLite).includes(player.steamId)) {
                        return Client.client.intlGet(this.guildId, 'playerNotPairedWithServer', {
                            name: player.name
                        });
                    }
                }

                if (this.team.leaderSteamId === this.playerId) {
                    await this.team.changeLeadership(player.steamId);
                }
                else {
                    this.leaderRustPlusInstance.promoteToLeaderAsync(player.steamId);
                }

                return Client.client.intlGet(this.guildId, 'leaderTransferred', {
                    name: player.name
                });
            }

            return Client.client.intlGet(this.guildId, 'couldNotIdentifyMember', {
                name: name
            });
        }

        return null;
    }

    async getCommandMarker(command, callerSteamId) {
        const prefix = this.generalSettings.prefix;
        const commandMarker = `${prefix}${Client.client.intlGet(this.guildId, 'commandSyntaxMarker')}`;
        const commandMarkerEn = `${prefix}${Client.client.intlGet('en', 'commandSyntaxMarker')}`;
        const commandMarkers = `${prefix}${Client.client.intlGet(this.guildId, 'commandSyntaxMarkers')}`;
        const commandMarkersEn = `${prefix}${Client.client.intlGet('en', 'commandSyntaxMarkers')}`;
        const commandAdd = `${Client.client.intlGet(this.guildId, 'commandSyntaxAdd')}`;
        const commandAddEn = `${Client.client.intlGet('en', 'commandSyntaxAdd')}`;
        const commandRemove = `${Client.client.intlGet(this.guildId, 'commandSyntaxRemove')}`;
        const commandRemoveEn = `${Client.client.intlGet('en', 'commandSyntaxRemove')}`;

        if (command.toLowerCase() === `${commandMarkers}` || command.toLowerCase() === `${commandMarkersEn}`) {
            let str = '';
            for (const name in this.markers) str += `${name} [${this.markers[name].location}], `;

            return str !== '' ? str.slice(0, -2) : Client.client.intlGet(this.guildId, 'noRegisteredMarkers');
        }

        if (command.toLowerCase().startsWith(`${commandMarker} `)) {
            command = command.slice(`${commandMarker} `.length).trim();
        }
        else {
            command = command.slice(`${commandMarkerEn} `.length).trim();
        }
        const subcommand = command.replace(/ .*/, '');
        const name = command.slice(subcommand.length + 1);

        switch (subcommand.toLowerCase()) {
            case commandAddEn:
            case commandAdd: {
                if (name.startsWith(commandAdd) || name.startsWith(commandRemove)) return null;
                if (name.startsWith(commandAddEn) || name.startsWith(commandRemoveEn)) return null;
                if (name === '') return null;

                const teamInfo = await this.getTeamInfoAsync();
                if (!(await this.isResponseValid(teamInfo))) return null;

                for (const player of teamInfo.teamInfo.members) {
                    if (player.steamId.toString() === callerSteamId) {
                        const instance = Client.client.getInstance(this.guildId);
                        const location = Map.getPos(player.x, player.y, this.info.correctedMapSize, this);
                        instance.serverList[this.serverId].markers[name] =
                            { x: player.x, y: player.y, location: location.location };
                        Client.client.setInstance(this.guildId, instance);
                        this.markers[name] = { x: player.x, y: player.y, location: location.location };

                        return Client.client.intlGet(this.guildId, 'markerAdded', {
                            name: name,
                            location: location.location
                        });
                    }
                }
            } break;

            case commandRemoveEn:
            case commandRemove: {
                const instance = Client.client.getInstance(this.guildId);

                if (name in this.markers) {
                    const location = this.markers[name].location;
                    delete this.markers[name];
                    delete instance.serverList[this.serverId].markers[name];
                    Client.client.setInstance(this.guildId, instance);

                    return Client.client.intlGet(this.guildId, 'markerRemoved', {
                        name: name,
                        location: location
                    });
                }
                return Client.client.intlGet(this.guildId, 'markerDoesNotExist', {
                    name: name
                });
            } break;

            default: {
                if (!(command in this.markers)) {
                    return Client.client.intlGet(this.guildId, 'markerDoesNotExist', {
                        name: command
                    });
                }

                const teamInfo = await this.getTeamInfoAsync();
                if (!(await this.isResponseValid(teamInfo))) return null;

                for (const player of teamInfo.teamInfo.members) {
                    if (player.steamId.toString() === callerSteamId) {
                        const direction = Map.getAngleBetweenPoints(player.x, player.y, this.markers[command].x,
                            this.markers[command].y);
                        const distance = Math.floor(Map.getDistance(player.x, player.y, this.markers[command].x,
                            this.markers[command].y));

                        return Client.client.intlGet(this.guildId, 'markerLocation', {
                            name: command,
                            location: this.markers[command].location,
                            distance: distance,
                            player: player.name,
                            direction: direction
                        });
                    }
                }
            } break;
        }

        return null;
    }

    getCommandMarket(command) {
        const instance = Client.client.getInstance(this.guildId);
        const prefix = this.generalSettings.prefix;
        const commandMarket = `${prefix}${Client.client.intlGet(this.guildId, 'commandSyntaxMarket')}`;
        const commandMarketEn = `${prefix}${Client.client.intlGet('en', 'commandSyntaxMarket')}`;
        const commandNext = `${Client.client.intlGet(this.guildId, 'commandSyntaxNext')}`;
        const commandNextEn = `${Client.client.intlGet('en', 'commandSyntaxNext')}`;
        const commandSearch = `${Client.client.intlGet(this.guildId, 'commandSyntaxSearch')}`;
        const commandSearchEn = `${Client.client.intlGet('en', 'commandSyntaxSearch')}`;
        const commandSub = `${Client.client.intlGet(this.guildId, 'commandSyntaxSubscribe')}`;
        const commandSubEn = `${Client.client.intlGet('en', 'commandSyntaxSubscribe')}`;
        const commandUnsub = `${Client.client.intlGet(this.guildId, 'commandSyntaxUnsubscribe')}`;
        const commandUnsubEn = `${Client.client.intlGet('en', 'commandSyntaxUnsubscribe')}`;
        const commandList = `${Client.client.intlGet(this.guildId, 'commandSyntaxList')}`;
        const commandListEn = `${Client.client.intlGet('en', 'commandSyntaxList')}`;

        //Remove market part of the command -> search sell itemname
        if (command.toLowerCase().startsWith(`${commandMarket} `)) {
            command = command.slice(`${commandMarket} `.length).trim();
        }
        else {
            command = command.slice(`${commandMarketEn} `.length).trim();
        }
        //Get subcommand and remove it from the command -> sell itemname
        const subcommand = command.replace(/ .*/, '');
        command = command.slice(subcommand.length + 1);

        //Get ordertype from the command -> ordertype
        const orderType = command.replace(/ .*/, '');
        let remainingCommand = command.slice(orderType.length + 1);
        
        let showImages = false;
        let name = '';

        //Check if images should be shown and get the item name -> itemname
        if (remainingCommand.toLowerCase().startsWith('image ')) {
            showImages = true;
            name = remainingCommand.slice('image '.length).trim();
            } 
        else {
            name = remainingCommand.trim();
            }

        const ORDERS_PER_PAGE = 10;
        const orders = [];
        let foundOrders = 0;
        switch (subcommand) {
            case commandSearchEn:
            case commandSearch: {
                if (!['all', 'buy', 'sell'].includes(orderType)) {
                    return Client.client.intlGet(this.guildId, 'notAValidOrderType', {
                        order: orderType
                    });
                }

                const itemId = Client.client.items.getClosestItemIdByName(name);
                if (itemId === null) {
                    return Client.client.intlGet(this.guildId, 'noItemWithNameFound', {
                        name: name
                    });
                }

                
                for (const vendingMachine of this.mapMarkers.vendingMachines) {
                    if (!vendingMachine.hasOwnProperty('sellOrders')) continue;

                    for (const order of vendingMachine.sellOrders) {
                        if (order.amountInStock === 0) continue;

                        const orderItemId =
                            (Object.keys(Client.client.items.items).includes(order.itemId.toString())) ?
                                order.itemId : null;
                        const orderCurrencyId =
                            (Object.keys(Client.client.items.items).includes(order.currencyId.toString())) ?
                                order.currencyId : null;

                        if ((orderType === 'all' &&
                            (orderItemId === parseInt(itemId) || orderCurrencyId === parseInt(itemId))) ||
                            (orderType === 'buy' && orderCurrencyId === parseInt(itemId)) ||
                            (orderType === 'sell' && orderItemId === parseInt(itemId))) {
                                orders.push({
                                    text: `${Client.client.intlGet(this.guildId, 'foundItemInVendingMachine', {
                                        item: (showImages) ? `:${Client.client.items.getShortName(order.itemId)}:` : ` ${Client.client.items.getName(order.itemId)}`,
                                        quantity: order.quantity,
                                        price: (showImages) ? `:${Client.client.items.getShortName(order.currencyId)}:` : ` ${Client.client.items.getName(order.currencyId)}`,
                                        priceAmount: order.costPerItem,
                                        stock: order.amountInStock,
                                        location: vendingMachine.location.string
                                    })}`
                                }
                            );
                            }
                    }
                }

                if (orders.length === 0) {
                    delete this.currentOrdersList;
                    delete this.currentOrderPage;
                    return Client.client.intlGet(this.guildId, 'noItemFound');
                }
                
                foundOrders = orders.length;
                const totalPages = Math.ceil(foundOrders / ORDERS_PER_PAGE);
                
                this.currentOrdersList = orders;
                this.currentOrderPage = 1;
                
                const firstPageOrders = orders.slice(0, ORDERS_PER_PAGE);
                
                if( totalPages > 1) {
                    this.sendInGameMessage(
                    Client.client.intlGet(this.guildId, 'foundOrdersSummary', {
                        foundOrders: foundOrders,
                        currentPage: 1,
                        totalPages: totalPages,
                        nextCommand: `${prefix}market next`
                    }));
                }
                if (totalPages === 1) {
                    this.sendInGameMessage(
                    Client.client.intlGet(this.guildId, 'foundOrdersSummaryNoNext', {
                        foundOrders: foundOrders
                    }));
                }
                
                for (let i = 0; i < firstPageOrders.length; i++) {
                    const order = firstPageOrders[i];
                    
                    const delay = i * 150; 

                    setTimeout(() => {
                        this.sendInGameMessage(order.text); 
                    }, delay);
                }

                return null;
            } break;

            case commandNextEn:
            case commandNext: {
                const orders = this.currentOrdersList;
                let currentPage = this.currentOrderPage || 0;

                if (!Array.isArray(orders) || orders.length === 0 || currentPage === 0) {
                    delete this.currentOrdersList;
                    delete this.currentOrderPage;
                    return Client.client.intlGet(this.guildId, 'noMorePages');
                }

                const totalPages = Math.ceil(orders.length / ORDERS_PER_PAGE);

                if (currentPage >= totalPages) {
                    delete this.currentOrdersList;
                    delete this.currentOrderPage;
                    return Client.client.intlGet(this.guildId, 'noMorePages');
                }

                currentPage += 1;
                this.currentOrderPage = currentPage;

                const startIndex = (currentPage - 1) * ORDERS_PER_PAGE;
                const endIndex = startIndex + ORDERS_PER_PAGE;
                const nextPageOrders = orders.slice(startIndex, endIndex);

                this.sendInGameMessage(
                    Client.client.intlGet(this.guildId, 'foundOrdersSummary', {
                        foundOrders: orders.length,
                        currentPage: currentPage,
                        totalPages: totalPages,
                        nextCommand: (currentPage < totalPages) ? 'market next' : ''
                    })
                );

                for (let i = 0; i < nextPageOrders.length; i++) {
                    const order = nextPageOrders[i];
                    
                    const delay = i * 150; 

                    setTimeout(() => {
                        this.sendInGameMessage(order.text); 
                    }, delay);
                }
                
                if (currentPage >= totalPages) {
                    delete this.currentOrdersList;
                    delete this.currentOrderPage;
                }

                return null; 
            } break;

            case commandSubEn:
            case commandSub: {
                if (!['all', 'buy', 'sell'].includes(orderType)) {
                    return Client.client.intlGet(this.guildId, 'notAValidOrderType', {
                        order: orderType
                    });
                }

                const itemId = Client.client.items.getClosestItemIdByName(name);
                if (itemId === null) {
                    return Client.client.intlGet(this.guildId, 'noItemWithNameFound', {
                        name: name
                    });
                }
                const itemName = Client.client.items.getName(itemId);


                if (instance.marketSubscriptionList[orderType].includes(itemId)) {
                    return Client.client.intlGet(this.guildId, 'alreadySubscribedToItem', {
                        name: itemName
                    });
                }
                else {
                    instance.marketSubscriptionList[orderType].push(itemId);
                    this.firstPollItems[orderType].push(itemId);
                    Client.client.setInstance(this.guildId, instance);

                    return Client.client.intlGet(this.guildId, 'justSubscribedToItem', {
                        name: itemName
                    });
                }
            } break;

            case commandUnsubEn:
            case commandUnsub: {
                if (!['all', 'buy', 'sell'].includes(orderType)) {
                    return Client.client.intlGet(this.guildId, 'notAValidOrderType', {
                        order: orderType
                    });
                }

                const itemId = Client.client.items.getClosestItemIdByName(name);
                if (itemId === null) {
                    return Client.client.intlGet(this.guildId, 'noItemWithNameFound', {
                        name: name
                    });
                }
                const itemName = Client.client.items.getName(itemId);

                if (instance.marketSubscriptionList[orderType].includes(itemId)) {
                    instance.marketSubscriptionList[orderType] =
                        instance.marketSubscriptionList[orderType].filter(e => e !== itemId);
                    Client.client.setInstance(this.guildId, instance);

                    return Client.client.intlGet(this.guildId, 'removedSubscribeItem', {
                        name: itemName
                    });
                }
                else {
                    return Client.client.intlGet(this.guildId, 'notExistInSubscription', {
                        name: itemName
                    });
                }
            } break;

            case commandListEn:
            case commandList: {
                const names = { all: '', buy: '', sell: '' };
                for (const [ot, itemIds] of Object.entries(instance.marketSubscriptionList)) {
                    let counter = 0;
                    for (const itemId of itemIds) {
                        if (counter === 0) names[ot] += `${Client.client.intlGet(this.guildId, ot)}: `;
                        names[ot] += `${Client.client.items.getName(itemId)} (${itemId}), `;
                        counter += 1;
                    }
                    if (counter !== 0) names[ot] = names[ot].slice(0, -2);
                }

                if (names.all === '' && names.buy === '' && names.sell === '') {
                    return Client.client.intlGet(this.guildId, 'subscriptionListEmpty');
                }

                let str = '';
                for (const [ot, otString] of Object.entries(names)) {
                    str += otString;
                }

                return str;
            } break;

            default: {
                return null;
            } break;
        }
    }

    getCommandMute() {
        const instance = Client.client.getInstance(this.guildId);
        instance.generalSettings.muteInGameBotMessages = true;
        this.generalSettings.muteInGameBotMessages = true;
        Client.client.setInstance(this.guildId, instance);

        return Client.client.intlGet(this.guildId, 'inGameBotMessagesMuted');
    }

    getCommandNote(command) {
        const instance = Client.client.getInstance(this.guildId);
        const prefix = this.generalSettings.prefix;
        const commandNote = `${prefix}${Client.client.intlGet(this.guildId, 'commandSyntaxNote')}`;
        const commandNoteEn = `${prefix}${Client.client.intlGet('en', 'commandSyntaxNote')}`;
        const commandNotes = `${prefix}${Client.client.intlGet(this.guildId, 'commandSyntaxNotes')}`;
        const commandNotesEn = `${prefix}${Client.client.intlGet('en', 'commandSyntaxNotes')}`;
        const commandAdd = `${Client.client.intlGet(this.guildId, 'commandSyntaxAdd')}`;
        const commandAddEn = `${Client.client.intlGet('en', 'commandSyntaxAdd')}`;
        const commandRemove = `${Client.client.intlGet(this.guildId, 'commandSyntaxRemove')}`;
        const commandRemoveEn = `${Client.client.intlGet('en', 'commandSyntaxRemove')}`;

        if (command.toLowerCase() === `${commandNotes}` || command.toLowerCase() === `${commandNotesEn}`) {
            if (Object.keys(instance.serverList[this.serverId].notes).length === 0) {
                return Client.client.intlGet(this.guildId, 'noSavedNotes');
            }

            const strings = [];
            for (const [id, note] of Object.entries(instance.serverList[this.serverId].notes)) {
                strings.push(`${id}: ${note}`);
            }
            return strings;
        }

        if (command.toLowerCase().startsWith(`${commandNote} `)) {
            command = command.slice(`${commandNote} `.length).trim();
        }
        else {
            command = command.slice(`${commandNoteEn} `.length).trim();
        }
        const subcommand = command.replace(/ .*/, '');
        const rest = command.slice(subcommand.length + 1);

        switch (subcommand.toLowerCase()) {
            case commandAddEn:
            case commandAdd: {
                let index = 0;
                while (Object.keys(instance.serverList[this.serverId].notes).map(Number).includes(index)) {
                    index += 1;
                }

                instance.serverList[this.serverId].notes[index] = `${rest}`;
                Client.client.setInstance(this.guildId, instance);
                return Client.client.intlGet(this.guildId, 'noteSaved');
            } break;

            case commandRemoveEn:
            case commandRemove: {
                const id = parseInt(rest.trim());

                if (!isNaN(id)) {
                    if (!Object.keys(instance.serverList[this.serverId].notes).map(Number).includes(id)) {
                        return Client.client.intlGet(this.guildId, 'noteIdDoesNotExist', { id: id });
                    }

                    delete instance.serverList[this.serverId].notes[id];
                    Client.client.setInstance(this.guildId, instance);
                    return Client.client.intlGet(this.guildId, 'noteIdWasRemoved', { id: id });
                }
                else {
                    return Client.client.intlGet(this.guildId, 'noteIdInvalid');
                }
            } break;

            default: {
                return null;
            } break;
        }
    }

    getCommandOffline() {
        let string = '';
        let counter = 0;
        for (const player of this.team.players) {
            if (!player.isOnline) {
                string += `${player.name}, `;
                counter += 1;
            }
        }
        const amount = `(${counter}/${this.team.players.length}) `;

        return string !== '' ? `${amount}${string.slice(0, -2)}.` :
            `${amount}${Client.client.intlGet(this.guildId, 'noOneIsOffline')}`;
    }

    getCommandOnline() {
        let string = '';
        let counter = 0;
        for (const player of this.team.players) {
            if (player.isOnline) {
                string += `${player.name}, `;
                counter += 1;
            }
        }
        const amount = `(${counter}/${this.team.players.length}) `;

        return string !== '' ? `${amount}${string.slice(0, -2)}.` :
            `${amount}${Client.client.intlGet(this.guildId, 'noOneIsOnline')}`;
    }

    getCommandPlayer(command) {
        const instance = Client.client.getInstance(this.guildId);
        const battlemetricsId = instance.serverList[this.serverId].battlemetricsId;
        const prefix = this.generalSettings.prefix;
        const commandPlayer = `${prefix}${Client.client.intlGet(this.guildId, 'commandSyntaxPlayer')}`;
        const commandPlayerEn = `${prefix}${Client.client.intlGet('en', 'commandSyntaxPlayer')}`;
        const commandPlayers = `${prefix}${Client.client.intlGet(this.guildId, 'commandSyntaxPlayers')}`;
        const commandPlayersEn = `${prefix}${Client.client.intlGet('en', 'commandSyntaxPlayers')}`;

        if (!Config.battlemetrics.enabled) {
            return Client.client.intlGet(this.guildId, 'battlemetricsDisabled');
        }

        const bmInstance = Client.client.battlemetricsInstances[battlemetricsId];

        if (!bmInstance || !bmInstance.lastUpdateSuccessful) {
            return Client.client.intlGet(this.guildId, 'battlemetricsInstanceCouldNotBeFound', {
                id: battlemetricsId
            });
        }

        let foundPlayers = [];
        if (command.toLowerCase() === `${commandPlayers}` || command.toLowerCase() === `${commandPlayersEn}`) {
            foundPlayers = bmInstance.getOnlinePlayerIdsOrderedByTime();
            if (foundPlayers.length === 0) {
                return Client.client.intlGet(this.guildId, 'couldNotFindAnyPlayers');
            }
        }
        else if (command.toLowerCase().startsWith(`${commandPlayer} `) ||
            command.toLowerCase().startsWith(`${commandPlayerEn} `)) {

            let name = null;
            if (command.toLowerCase().startsWith(`${commandPlayer}`)) {
                name = command.slice(`${commandPlayer} `.length).trim();
            }
            else {
                name = command.slice(`${commandPlayerEn} `.length).trim();
            }

            for (const playerId of bmInstance.getOnlinePlayerIdsOrderedByTime()) {
                if (bmInstance.players[playerId]['name'].includes(name)) foundPlayers.push(playerId);
            }

            if (foundPlayers.length === 0) {
                return Client.client.intlGet(this.guildId, 'couldNotFindPlayer', {
                    name: name
                });
            }
        }
        else {
            return null;
        }

        const trademark = this.generalSettings.trademark;
        const trademarkString = (trademark === 'NOT SHOWING') ? '' : `${trademark} | `;
        const messageMaxLength = Constants.MAX_LENGTH_TEAM_MESSAGE - trademarkString.length;
        const leftLength = `...xxx ${Client.client.intlGet(this.guildId, 'more')}.`.length;

        let string = '';
        let playerIndex = 0;
        for (const playerId of foundPlayers) {
            const time = bmInstance.getOnlineTime(playerId);
            const timeStr = (time !== null) ? time[1] : '--:--';
            const playerString = `${bmInstance.players[playerId]['name']} [${timeStr}], `;

            if ((string.length + playerString.length + leftLength) < messageMaxLength) {
                string += playerString;
            }
            else if ((string.length + playerString.length + leftLength) > messageMaxLength) {
                break;
            }

            playerIndex += 1;
        }

        if (string !== '') {
            string = string.slice(0, -2);

            if (playerIndex < foundPlayers.length) {
                return Client.client.intlGet(this.guildId, 'morePlayers', {
                    players: string,
                    number: foundPlayers.length - playerIndex
                });
            }
            else {
                return `${string}.`;
            }
        }

        return null;
    }

    getCommandPop(isInfoChannel = false) {
        if (isInfoChannel) {
            return `${this.info.players}${this.info.isQueue() ? `(${this.info.queuedPlayers})` : ''}` +
                `/${this.info.maxPlayers}`;
        }
        else {
            const string = Client.client.intlGet(this.guildId, 'populationPlayers', {
                current: this.info.players,
                max: this.info.maxPlayers
            });
            const queuedPlayers = this.info.isQueue() ?
                ` ${Client.client.intlGet(this.guildId, 'populationQueue', { number: this.info.queuedPlayers })}` : '';

            return `${string}${queuedPlayers}`;
        }
    }

    async getCommandProx(command, callerSteamId) {
        const caller = this.team.getPlayer(callerSteamId);
        const prefix = this.generalSettings.prefix;
        const commandProx = `${prefix}${Client.client.intlGet(this.guildId, 'commandSyntaxProx')}`;
        const commandProxEn = `${prefix}${Client.client.intlGet('en', 'commandSyntaxProx')}`;

        if ((command.toLowerCase() !== `${commandProx}` && !command.toLowerCase().startsWith(`${commandProx} `)) &&
            (command.toLowerCase() !== `${commandProxEn}` && !command.toLowerCase().startsWith(`${commandProxEn} `))) {
            return null;
        }

        const teamInfo = await this.getTeamInfoAsync();
        if (!(await this.isResponseValid(teamInfo))) return null;
        TeamHandler.handler(this, Client.client, teamInfo.teamInfo);
        this.team.updateTeam(teamInfo.teamInfo);

        if (command.toLowerCase() === `${commandProx}` || command.toLowerCase() === `${commandProxEn}`) {
            const closestPlayers = [];
            let players = [...this.team.players].filter(e => e.steamId !== callerSteamId && e.isAlive === true);
            if (players.length === 0) {
                return Client.client.intlGet(this.guildId, 'onlyOneInTeam');
            }

            for (let i = 0; i < 3; i++) {
                if (players.length > 0) {
                    const player = players.reduce(function (prev, curr) {
                        if (Map.getDistance(prev.x, prev.y, caller.x, caller.y) <
                            Map.getDistance(curr.x, curr.y, caller.x, caller.y)) {
                            return prev;
                        }
                        else {
                            return curr;
                        }
                    });
                    closestPlayers.push(player);
                    players = players.filter(e => e.steamId !== player.steamId);
                }
            }

            let string = '';
            for (const player of closestPlayers) {
                const distance = Math.floor(Map.getDistance(player.x, player.y, caller.x, caller.y));
                string += `${player.name} (${distance}m [${player.pos.location}]), `;
            }

            return string === '' ? Client.client.intlGet(this.guildId, 'allTeammatesAreDead') :
                `${string.slice(0, -2)}.`
        }

        let memberName = null;
        if (command.toLowerCase().startsWith(`${commandProx}`)) {
            memberName = command.slice(`${commandProx} `.length).trim();
        }
        else {
            memberName = command.slice(`${commandProxEn} `.length).trim();
        }

        for (const player of this.team.players) {
            if (player.name.includes(memberName)) {
                const distance = Math.floor(Map.getDistance(caller.x, caller.y, player.x, player.y));
                const direction = Map.getAngleBetweenPoints(caller.x, caller.y, player.x, player.y);
                return Client.client.intlGet(this.guildId, 'proxLocation', {
                    name: player.name,
                    distance: distance,
                    caller: caller.name,
                    direction: direction,
                    location: player.pos.location
                });
            }
        }

        return Client.client.intlGet(this.guildId, 'couldNotIdentifyMember', {
            name: memberName
        });
    }

    getCommandRecycle(command) {
        const prefix = this.generalSettings.prefix;
        const commandRecycle = `${prefix}${Client.client.intlGet(this.guildId, 'commandSyntaxRecycle')}`;
        const commandRecycleEn = `${prefix}${Client.client.intlGet('en', 'commandSyntaxRecycle')}`;

        if (command.toLowerCase().startsWith(`${commandRecycle} `)) {
            command = command.slice(`${commandRecycle} `.length).trim();
        }
        else {
            command = command.slice(`${commandRecycleEn} `.length).trim();
        }

        const words = command.split(' ');
        const lastWord = words[words.length - 1];
        const lastWordLength = lastWord.length;
        const restString = command.slice(0, -(lastWordLength)).trim();

        let itemSearchName = null, itemSearchQuantity = null;
        if (isNaN(lastWord)) {
            itemSearchName = command;
            itemSearchQuantity = 1;
        }
        else {
            itemSearchName = restString;
            itemSearchQuantity = parseInt(lastWord);
        }

        const item = Client.client.items.getClosestItemIdByName(itemSearchName)
        if (item === null || itemSearchName === '') {
            const str = Client.client.intlGet(this.guildId, 'noItemWithNameFound', {
                name: itemSearchName
            });
            return str;
        }

        const itemId = item;
        const itemName = Client.client.items.getName(itemId);
        const quantity = itemSearchQuantity;

        const recycleDetails = Client.client.rustlabs.getRecycleDetailsById(itemId);
        if (recycleDetails === null) {
            const str = Client.client.intlGet(this.guildId, 'couldNotFindRecycleDetails', {
                name: itemName
            });
            return str;
        }

        const recycleData = Client.client.rustlabs.getRecycleDataFromArray([
            { itemId: recycleDetails[0], quantity: quantity, itemIsBlueprint: false }
        ]);

        let str = `${itemName}: `;
        for (const item of recycleData['recycler']) {
            str += `${Client.client.items.getName(item.itemId)} x${item.quantity}, `;
        }
        str = str.slice(0, -2);

        return str;
    }

    getCommandResearch(command) {
        const prefix = this.generalSettings.prefix;
        const commandResearch = `${prefix}${Client.client.intlGet(this.guildId, 'commandSyntaxResearch')}`;
        const commandResearchEn = `${prefix}${Client.client.intlGet('en', 'commandSyntaxResearch')}`;

        if (command.toLowerCase().startsWith(`${commandResearch} `)) {
            command = command.slice(`${commandResearch} `.length).trim();
        }
        else {
            command = command.slice(`${commandResearchEn} `.length).trim();
        }
        const itemResearchName = command;

        const item = Client.client.items.getClosestItemIdByName(itemResearchName)
        if (item === null || itemResearchName === '') {
            const str = Client.client.intlGet(this.guildId, 'noItemWithNameFound', {
                name: itemResearchName
            });
            return str;
        }

        const itemId = item;
        const itemName = Client.client.items.getName(itemId);

        const researchDetails = Client.client.rustlabs.getResearchDetailsById(itemId);
        if (researchDetails === null) {
            const str = Client.client.intlGet(this.guildId, 'couldNotFindResearchDetails', {
                name: itemName
            });
            return str;
        }



        let str = `${itemName}: `;
        if (researchDetails[2].researchTable !== null) {
            const researchTable = `${Client.client.intlGet(this.guildId, 'researchTable')}`;
            const scrap = `${researchDetails[2].researchTable}`;
            str += `${researchTable} (${scrap})`
        }
        if (researchDetails[2].workbench !== null) {
            const type = `${Client.client.items.getName(researchDetails[2].workbench.type)}`;
            const scrap = researchDetails[2].workbench.scrap;
            const totalScrap = researchDetails[2].workbench.totalScrap;
            str += `, ${type} (${scrap} (${totalScrap}))`;
        }
        str += '.';

        return str;
    }

    async getCommandSend(command, callerName) {
        const credentials = InstanceUtils.readCredentialsFile(this.guildId);
        const prefix = this.generalSettings.prefix;
        const commandSend = `${prefix}${Client.client.intlGet(this.guildId, 'commandSyntaxSend')}`;
        const commandSendEn = `${prefix}${Client.client.intlGet('en', 'commandSyntaxSend')}`;

        if (command.toLowerCase().startsWith(`${commandSend} `)) {
            command = command.slice(`${commandSend} `.length).trim();
        }
        else {
            command = command.slice(`${commandSendEn} `.length).trim();
        }
        const name = command.replace(/ .*/, '');
        const message = command.slice(name.length + 1).trim();

        if (name === '' || message === '') {
            return Client.client.intlGet(this.guildId, 'missingArguments');
        }

        for (const player of this.team.players) {
            if (player.name.includes(name)) {
                if (!(player.steamId in credentials)) {
                    return Client.client.intlGet(this.guildId, 'userNotRegistered', {
                        user: player.name
                    });
                }

                const discordUserId = credentials[player.steamId].discord_user_id;
                const user = await DiscordTools.getUserById(this.guildId, discordUserId);

                const content = {
                    embeds: [DiscordEmbeds.getUserSendEmbed(this.guildId, this.serverId, callerName, message)]
                }

                if (user) {
                    await Client.client.messageSend(user, content);
                    return Client.client.intlGet(this.guildId, 'messageWasSent');
                }

                return Client.client.intlGet(this.guildId, 'couldNotFindUser', {
                    userId: discordUserId
                });
            }
        }

        return Client.client.intlGet(this.guildId, 'couldNotIdentifyMember', {
            name: name
        });
    }

    getCommandSmall(isInfoChannel = false) {
        const strings = [];
        if (this.mapMarkers.crateSmallOilRigTimer) {
            const time = Timer.getTimeLeftOfTimer(this.mapMarkers.crateSmallOilRigTimer);
            if (time) {
                if (isInfoChannel) {
                    return Client.client.intlGet(this.guildId, 'timeUntilUnlocksAt', {
                        time: Timer.getTimeLeftOfTimer(this.mapMarkers.crateSmallOilRigTimer, 's'),
                        location: this.mapMarkers.crateSmallOilRigLocation
                    });
                }
                else {
                    strings.push(Client.client.intlGet(this.guildId, 'timeBeforeCrateAtSmallOilRigUnlocks', {
                        time: time,
                        location: this.mapMarkers.crateSmallOilRigLocation
                    }));
                }
            }
        }

        if (strings.length === 0) {
            if (this.mapMarkers.timeSinceSmallOilRigWasTriggered === null) {
                return isInfoChannel ? Client.client.intlGet(this.guildId, 'noData') :
                    Client.client.intlGet(this.guildId, 'noDataOnSmallOilRig');
            }
            else {
                const secondsSince = (new Date() - this.mapMarkers.timeSinceSmallOilRigWasTriggered) / 1000;
                if (isInfoChannel) {
                    return Client.client.intlGet(this.guildId, 'timeSinceLastEvent', {
                        time: Timer.secondsToFullScale(secondsSince, 's')
                    });
                }
                else {
                    return Client.client.intlGet(this.guildId, 'timeSinceHeavyScientistsOnSmall', {
                        time: Timer.secondsToFullScale(secondsSince)
                    });
                }
            }
        }

        return strings;
    }

    getCommandStack(command) {
        const prefix = this.generalSettings.prefix;
        const commandStack = `${prefix}${Client.client.intlGet(this.guildId, 'commandSyntaxStack')}`;
        const commandStackEn = `${prefix}${Client.client.intlGet('en', 'commandSyntaxStack')}`;

        if (command.toLowerCase().startsWith(`${commandStack} `)) {
            command = command.slice(`${commandStack} `.length).trim();
        }
        else {
            command = command.slice(`${commandStackEn} `.length).trim();
        }

        const itemId = Client.client.items.getClosestItemIdByName(command);
        if (itemId === null) {
            return Client.client.intlGet(this.guildId, 'noItemWithNameFound', {
                name: command
            });
        }

        const itemName = Client.client.items.getName(itemId);
        const stackDetails = Client.client.rustlabs.getStackDetailsById(itemId);
        if (stackDetails === null) {
            return Client.client.intlGet(this.guildId, 'couldNotFindStackDetails', {
                name: itemName
            });
        }

        const quantity = stackDetails[2].quantity;

        return Client.client.intlGet(this.guildId, 'stackSizeOfItem', {
            item: itemName,
            quantity: quantity
        });
    }

    getCommandSteamId(command, callerSteamId, callerName) {
        const prefix = this.generalSettings.prefix;
        const commandSteamid = `${prefix}${Client.client.intlGet(this.guildId, 'commandSyntaxSteamid')}`;
        const commandSteamidEn = `${prefix}${Client.client.intlGet('en', 'commandSyntaxSteamid')}`;

        if (command.toLowerCase() === `${commandSteamid}` || command.toLowerCase() === `${commandSteamidEn}`) {
            if (callerSteamId === null || callerName === null) return null;

            return `${callerName}: ${callerSteamId}`;
        }
        else if (command.toLowerCase().startsWith(`${commandSteamid} `) ||
            command.toLowerCase().startsWith(`${commandSteamidEn} `)) {
            let name = null;
            if (command.toLowerCase().startsWith(`${commandSteamid} `)) {
                name = command.slice(`${commandSteamid} `.length).trim();
            }
            else {
                name = command.slice(`${commandSteamidEn} `.length).trim();
            }

            for (const player of this.team.players) {
                if (player.name.includes(name)) {
                    return `${player.name}: ${player.steamId}`;
                }
            }

            return Client.client.intlGet(this.guildId, 'couldNotIdentifyMember', {
                name: name
            });
        }

        return null;
    }

    getCommandTeam() {
        let string = '';
        for (const player of this.team.players) {
            string += `${player.name}, `;
        }

        return string !== '' ? `${string.slice(0, -2)}.` : null;
    }

    getCommandTime(isInfoChannel = false) {
        const time = Timer.convertDecimalToHoursMinutes(this.time.time);
        if (isInfoChannel) {
            return [time, this.time.getTimeTillDayOrNight('s')];
        }
        else {
            const currentTime = Client.client.intlGet(this.guildId, 'inGameTime', { time: time });
            const timeLeft = this.time.getTimeTillDayOrNight();

            if (timeLeft === null) return currentTime;

            const locString = this.time.isDay() ? 'timeTillNightfall' : 'timeTillDaylight';
            const timeTilltransition = Client.client.intlGet(this.guildId, locString, { time: timeLeft });

            return `${currentTime} ${timeTilltransition}`;
        }
    }

    getCommandTimer(command) {
        const prefix = this.generalSettings.prefix;
        const commandTimer = `${prefix}${Client.client.intlGet(this.guildId, 'commandSyntaxTimer')}`;
        const commandTimerEn = `${prefix}${Client.client.intlGet('en', 'commandSyntaxTimer')}`;
        const commandTimers = `${prefix}${Client.client.intlGet(this.guildId, 'commandSyntaxTimers')}`;
        const commandTimersEn = `${prefix}${Client.client.intlGet('en', 'commandSyntaxTimers')}`;
        const commandAdd = `${Client.client.intlGet(this.guildId, 'commandSyntaxAdd')}`;
        const commandAddEn = `${Client.client.intlGet('en', 'commandSyntaxAdd')}`;
        const commandRemove = `${Client.client.intlGet(this.guildId, 'commandSyntaxRemove')}`;
        const commandRemoveEn = `${Client.client.intlGet('en', 'commandSyntaxRemove')}`;

        if (command.toLowerCase() === `${commandTimers}` || command.toLowerCase() === `${commandTimersEn}`) {
            if (Object.keys(this.timers).length === 0) {
                return Client.client.intlGet(this.guildId, 'noActiveTimers');
            }

            const strings = [];
            for (const [id, content] of Object.entries(this.timers)) {
                const timeLeft = Timer.getTimeLeftOfTimer(content.timer);
                strings.push(Client.client.intlGet(this.guildId, 'timeLeftTimer', {
                    id: parseInt(id),
                    time: timeLeft,
                    message: content.message
                }));
            }
            return strings;
        }

        if (command.toLowerCase().startsWith(`${commandTimer} `)) {
            command = command.slice(`${commandTimer} `.length).trim();
        }
        else {
            command = command.slice(`${commandTimerEn} `.length).trim();
        }
        const subcommand = command.replace(/ .*/, '');
        const rest = command.slice(subcommand.length + 1);

        switch (subcommand.toLowerCase()) {
            case commandAddEn:
            case commandAdd: {
                const time = rest.replace(/ .*/, '');
                const message = rest.slice(time.length + 1);
                if (message === '') return Client.client.intlGet(this.guildId, 'missingTimerMessage');

                const timeSeconds = Timer.getSecondsFromStringTime(time);
                if (timeSeconds === null) return Client.client.intlGet(this.guildId, 'timeFormatInvalid');

                let id = 0;
                while (Object.keys(this.timers).map(Number).includes(id)) {
                    id += 1;
                }

                this.timers[id] = {
                    timer: new Timer.timer(
                        () => {
                            this.sendInGameMessage(Client.client.intlGet(this.guildId, 'timer',
                                { message: message }), 'TIMER');
                            delete this.timers[id];
                            this.persistCustomTimersState();
                        },
                        timeSeconds * 1000),
                    message: message
                };
                this.timers[id].timer.start();
                this.persistCustomTimersState();

                return Client.client.intlGet(this.guildId, 'timerSet', { time: time });
            } break;

            case commandRemoveEn:
            case commandRemove: {
                const id = parseInt(rest.replace(/ .*/, ''));
                if (isNaN(id)) return Client.client.intlGet(this.guildId, 'timerIdInvalid');

                if (!Object.keys(this.timers).map(Number).includes(id)) {
                    return Client.client.intlGet(this.guildId, 'timerIdDoesNotExist', { id: id });
                }

                this.timers[id].timer.stop();
                delete this.timers[id];
                this.persistCustomTimersState();

                return Client.client.intlGet(this.guildId, 'timerRemoved', { id: id });
            } break;

            default: {
                return null;
            } break;
        }
    }

    async getCommandTranslateTo(command) {
        const prefix = this.generalSettings.prefix;
        const commandTr = `${prefix}${Client.client.intlGet(this.guildId, 'commandSyntaxTranslateTo')}`;
        const commandTrEn = `${prefix}${Client.client.intlGet('en', 'commandSyntaxTranslateTo')}`;
        const commandLanguage = `${Client.client.intlGet(this.guildId, 'commandSyntaxLanguage')}`;
        const commandLanguageEn = `${Client.client.intlGet('en', 'commandSyntaxLanguage')}`;

        if (command.toLowerCase().startsWith(`${commandTr} ${commandLanguage} `) ||
            command.toLowerCase().startsWith(`${commandTrEn} ${commandLanguageEn} `)) {

            let language = null;
            if (command.toLowerCase().startsWith(`${commandTr} ${commandLanguage} `)) {
                language = command.slice(`${commandTr} ${commandLanguage} `.length).trim();
            }
            else {
                language = command.slice(`${commandTrEn} ${commandLanguageEn} `.length).trim();
            }

            if (language in Languages) {
                return Client.client.intlGet(this.guildId, 'languageCode', {
                    code: Languages[language]
                });
            }
            else {
                return Client.client.intlGet(this.guildId, 'couldNotFindLanguage', {
                    language: language
                });
            }
        }

        if (command.toLowerCase().startsWith(`${commandTr} `)) {
            command = command.slice(`${commandTr} `.length).trim();
        }
        else {
            command = command.slice(`${commandTrEn} `.length).trim();
        }
        const language = command.replace(/ .*/, '');
        const text = command.slice(language.length).trim();

        if (language === '' || text === '') {
            return Client.client.intlGet(this.guildId, 'missingArguments');
        }

        try {
            return await Translate(text, language);
        }
        catch (e) {
            return Client.client.intlGet(this.guildId, 'languageLangNotSupported', {
                language: language
            });
        }
    }

    async getCommandTranslateFromTo(command) {
        const prefix = this.generalSettings.prefix;
        const commandTrf = `${prefix}${Client.client.intlGet(this.guildId, 'commandSyntaxTranslateFromTo')}`;
        const commandTrfEn = `${prefix}${Client.client.intlGet('en', 'commandSyntaxTranslateFromTo')}`;

        if (command.toLowerCase().startsWith(`${commandTrf}`)) {
            command = command.slice(`${commandTrf} `.length).trim();
        }
        else {
            command = command.slice(`${commandTrfEn} `.length).trim();
        }

        const languageFrom = command.replace(/ .*/, '');
        command = command.slice(languageFrom.length).trim();
        const languageTo = command.replace(/ .*/, '');
        const text = command.slice(languageTo.length).trim();

        if (languageFrom === '' || languageTo === '' || text === '') {
            return Client.client.intlGet(this.guildId, 'missingArguments');
        }

        try {
            return await Translate(text, { from: languageFrom, to: languageTo });
        }
        catch (e) {
            const regex = new RegExp('The language "(.*?)"');
            const invalidLanguage = regex.exec(e.message);

            if (invalidLanguage && invalidLanguage.length === 2) {
                return Client.client.intlGet(this.guildId, 'languageLangNotSupported', {
                    language: invalidLanguage[1]
                });
            }

            return Client.client.intlGet(this.guildId, 'languageNotSupported');
        }
    }

    async getCommandTTS(command, callerName) {
        const prefix = this.generalSettings.prefix;
        const commandTTS = `${prefix}${Client.client.intlGet(this.guildId, 'commandSyntaxTTS')}`;
        const commandTTSEn = `${prefix}${Client.client.intlGet('en', 'commandSyntaxTTS')}`;

        let text = null;
        if (command.toLowerCase().startsWith(`${commandTTS}`)) {
            text = command.slice(`${commandTTS} `.length).trim();
        }
        else {
            text = command.slice(`${commandTTSEn} `.length).trim();
        }

        await DiscordMessages.sendTTSMessage(this.guildId, callerName, text);
        return Client.client.intlGet(this.guildId, 'sentTextToSpeech');
    }

    getCommandUnmute() {
        const instance = Client.client.getInstance(this.guildId);
        instance.generalSettings.muteInGameBotMessages = false;
        this.generalSettings.muteInGameBotMessages = false;
        Client.client.setInstance(this.guildId, instance);

        return Client.client.intlGet(this.guildId, 'inGameBotMessagesUnmuted');
    }

    getCommandUpkeep() {
        const instance = Client.client.getInstance(this.guildId);
        let cupboardFound = false;
        const strings = [];
        for (const [key, value] of Object.entries(instance.serverList[this.serverId].storageMonitors)) {
            if (value.type !== 'toolCupboard') continue;

            if (value.upkeep) {
                cupboardFound = true;
                const upkeepStr = Client.client.intlGet(this.guildId, 'upkeep').toLowerCase();
                strings.push(`${value.name} [${key}] ${upkeepStr}: ${value.upkeep}`);
            }
        }

        if (!cupboardFound) return Client.client.intlGet(this.guildId, 'noToolCupboardWereFound');

        return strings;
    }

    getCommandUptime() {
        let uptimeBot = Client.client.uptimeBot;
        let uptimeServer = this.uptimeServer;

        if (uptimeBot !== null) {
            const seconds = (new Date() - uptimeBot) / 1000;
            uptimeBot = Timer.secondsToFullScale(seconds);
        }
        else {
            uptimeBot = Client.client.intlGet(this.guildId, 'offline');
        }

        if (uptimeServer !== null) {
            const seconds = (new Date() - uptimeServer) / 1000;
            uptimeServer = Timer.secondsToFullScale(seconds);
        }
        else {
            uptimeServer = Client.client.intlGet(this.guildId, 'offline');
        }

        let string = `${Client.client.intlGet(this.guildId, 'bot')}: ${uptimeBot} `;
        string += `${Client.client.intlGet(this.guildId, 'server')}: ${uptimeServer}.`;

        return string.charAt(0).toUpperCase() + string.slice(1);
    }

    getCommandWipe(isInfoChannel = false) {
        if (isInfoChannel) {
            return Client.client.intlGet(this.guildId, 'dayOfWipe', {
                day: Math.ceil(this.info.getSecondsSinceWipe() / (60 * 60 * 24))
            });
        }
        else {
            return Client.client.intlGet(this.guildId, 'timeSinceWipe', {
                time: this.info.getTimeSinceWipe()
            });
        }
    }

    getCommandTravelingVendor(isInfoChannel = false) {
        const strings = [];
        for (const travelingVendor of this.mapMarkers.travelingVendors) {
            if (isInfoChannel) {
                return Client.client.intlGet(this.guildId, 'atLocation', {
                    location: travelingVendor.location.string
                });
            }
            else {
                strings.push(Client.client.intlGet(this.guildId, 'travelingVendorLocatedAt', {
                    location: travelingVendor.location.string
                }));
            }
        }

        if (strings.length === 0) {
            const wasOnMap = this.mapMarkers.timeSinceTravelingVendorWasOnMap;

            if (wasOnMap == null) {
                return isInfoChannel ? Client.client.intlGet(this.guildId, 'notActive') :
                    Client.client.intlGet(this.guildId, 'travelingVendorNotCurrentlyOnMap');
            }
            else if (wasOnMap !== null) {
                const secondsSince = (new Date() - wasOnMap) / 1000;
                if (isInfoChannel) {
                    const timeSince = Timer.secondsToFullScale(secondsSince, 's');
                    return Client.client.intlGet(this.guildId, 'timeSinceLast', {
                        time: timeSince
                    });
                }
                else {
                    const timeSince = Timer.secondsToFullScale(secondsSince);
                    return Client.client.intlGet(this.guildId, 'timeSinceTravelingVendorWasOnMap', {
                        time: timeSince
                    });
                }
            }
        }

        return strings;
    }

    getCommandDeepSea(isInfoChannel = false) {
        const instance = Client.client.getInstance(this.guildId);
        const deepSeaSettings = instance.serverList[this.serverId];
        const deepSeaMinWipeCooldown = deepSeaSettings.deepSeaMinWipeCooldownMs;
        const deepSeaMaxWipeCooldown = deepSeaSettings.deepSeaMaxWipeCooldownMs;
        const deepSeaWipeDuration = deepSeaSettings.deepSeaWipeDurationMs;
        const wasOnMap = this.mapMarkers.timeSinceDeepSeaWasOnMap;
        const isOnMap = this.mapMarkers.timeSinceDeepSeaSpawned;
        const now = new Date();

        if (isOnMap !== null) {
            const secondsLeft = Math.max(0, (deepSeaWipeDuration - (now - isOnMap)) / 1000);
            if (isInfoChannel) {
                return Client.client.intlGet(this.guildId, 'activeFor', {
                    time: Timer.secondsToFullScale(secondsLeft, 's')
                });
            }

            return Client.client.intlGet(this.guildId, 'timeDeepSeaIsActiveFor', {
                time: Timer.secondsToFullScale(secondsLeft)
            });
        }

        if (wasOnMap === null) {
            return isInfoChannel ? Client.client.intlGet(this.guildId, 'notActive') :
                Client.client.intlGet(this.guildId, 'deepSeaNotCurrentlyOnMap');
        }

        const secondsSince = (now - wasOnMap) / 1000;
        if (isInfoChannel) {
            return Client.client.intlGet(this.guildId, 'timeSinceLast', {
                time: Timer.secondsToFullScale(secondsSince, 's')
            });
        }

        const respawnMinSeconds = Math.max(0, (deepSeaMinWipeCooldown - (now - wasOnMap)) / 1000);
        const respawnMaxSeconds = Math.max(0, (deepSeaMaxWipeCooldown - (now - wasOnMap)) / 1000);
        if (respawnMinSeconds === 0) {
            return Client.client.intlGet(this.guildId, 'deepSeaCanRespawnNow', {
                time: Timer.secondsToFullScale(secondsSince),
                respawnMax: Timer.secondsToFullScale(respawnMaxSeconds, 's')
            });
        }

        return Client.client.intlGet(this.guildId, 'timeSinceDeepSeaWasOnMap', {
            time: Timer.secondsToFullScale(secondsSince),
            respawnMin: Timer.secondsToFullScale(respawnMinSeconds, 's'),
            respawnMax: Timer.secondsToFullScale(respawnMaxSeconds, 's')
        });
    }

    /* Returns the monuments of the map grouped by name, e.g. Oxum's Gas Station: 2x at G3, J17. */
    getMonumentInformation() {
        if (this.map === null || this.info === null || !this.map.monuments) return [];

        const mapSize = this.info.correctedMapSize;
        const monuments = new Object();

        for (const monument of this.map.monuments) {
            if (monument.token === 'DungeonBase') continue;

            /* Custom monument prefabs (assets/bundled/...) are not a monument with a name, same filter as the map. */
            if (typeof monument.token !== 'string' || monument.token === '') continue;
            if (monument.token.replace(/\\/g, '/').toLowerCase().includes('assets/bundled')) continue;

            /* A monument that is not in the table (a newer Rust version) gets its formatted token as name. */
            const name = Object.prototype.hasOwnProperty.call(this.map.monumentInfo, monument.token) ?
                this.map.monumentInfo[monument.token].clean : Monuments.formatToken(monument.token);
            if (name === '') continue;

            if (!monuments.hasOwnProperty(name)) {
                monuments[name] = { name: name, count: 0, grids: [] };
            }

            const grid = Map.getGridPos(monument.x, monument.y, mapSize);
            if (grid !== null && !monuments[name].grids.includes(grid)) {
                monuments[name].grids.push(grid);
            }

            monuments[name].count += 1;
        }

        return Object.values(monuments).sort((a, b) =>
            (b.count - a.count) || a.name.localeCompare(b.name));
    }
}

module.exports = RustPlus;
