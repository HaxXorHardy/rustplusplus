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

const RustPlusLib = require('@liamcottle/rustplus.js');

const Client = require('./clientRegistry.js');
const Config = require('../../config');
const RustPlusApi = require('../util/rustplusApi.js');
const ReconnectBackoff = require('../util/reconnectBackoff.js');
const RustPlusAuth = require('../util/rustplusAuth.js');
const RustPlusMode = require('../util/rustplusMode.js');
const RustPlusSocket = require('../util/rustplusSocket.js');
const RustPlusTransport = require('../util/rustplusTransport.js');

class RustPlusLite extends RustPlusLib {
    constructor(guildId, logger, rustplus, serverIp, appPort, steamId, playerToken, useFacepunchProxy = false,
        serverGuid = null) {
        super(serverIp, appPort, steamId, playerToken, useFacepunchProxy);

        this.serverId = `${this.server}-${this.port}`;
        this.guildId = guildId;
        this.useFacepunchProxy = useFacepunchProxy;   /* Websocket transport, see util/rustplusTransport.js */
        this.rustplusEnabled = RustPlusMode.isEnabled(); /* False: every Rust+ API communication is disabled. */
        this.serverGuid = serverGuid;                 /* Pairing id (uuid) of the server. */
        this.authToken = null;                        /* Account token of the Rust+ web login. */
        this.logger = logger;
        this.rustplus = rustplus;

        this.isActive = true;

        this.loadRustPlusLiteEvents();
    }

    loadRustPlusLiteEvents() {
        this.on('connected', (...args) => rustPlusLiteConnectedEvent(this, ...args));
        this.on('connecting', (...args) => rustPlusLiteConnectingEvent(this, ...args));
        this.on('disconnected', (...args) => rustPlusLiteDisconnectedEvent(this, ...args));
        this.on('error', (...args) => rustPlusLiteErrorEvent(this, ...args));
    }

    /* The leader account needs its own Rust+ login token, and the same server id as the main instance. */
    resolveAuthenticatedTransport() {
        const auth = RustPlusAuth.readAuth(this.playerId);
        this.authToken = auth ? auth.token : null;
        return this.serverGuid !== null && this.authToken !== null;
    }

    connect() {
        if (this.rustplusEnabled === false) return undefined;

        if (!this.resolveAuthenticatedTransport()) {
            /*
                The leader has no Rust+ login of their own, so the relay socket cannot be authenticated. An entry that
                is keyed by its pairing id (`relay-<uuid>`) has no address either, and the library transport would
                throw on `ws://relay:<uuid>` (see util/rustplusTransport.js). Refuse the connection instead of
                ending the process with an unhandled rejection.
            */
            if (RustPlusTransport.isRelayAddress(this.server) || !this.server || !this.port) {
                this.log(Client.client.intlGet(null, 'warningCap'),
                    `There is no Rust+ login stored for the leader ${this.playerId}, the connection of the team ` +
                    'leader is not tracked. Use "/credentials login" in Discord with that Steam account.', 'warn');

                return undefined;
            }

            return super.connect();
        }

        return RustPlusSocket.connectAuthenticatedSocket(this, this.serverGuid, this.authToken);
    }

    /* A timed-out request removes its callback, see util/rustplusSocket.js. */
    sendRequestAsync(data, timeoutMilliseconds = 10000) {
        return RustPlusSocket.sendRequestAsync(this, data, timeoutMilliseconds);
    }

    log(title, text, level = 'info') {
        this.logger.log(`${title} LITE`, text, level);
    }

    async getInfoAsync(timeout = 10000) {
        try {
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

    /*
        Any request of the Rust+ protocol, built from util/rustplusApi.js (RustPlusApi.listRequests()). The named methods
        below are the short cuts the bot uses, this is the escape hatch for everything else.
    */
    async apiRequestAsync(name, params = {}, timeout = 10000) {
        try {
            return await this.sendRequestAsync(RustPlusApi.buildRequest(name, params), timeout).catch((e) => {
                return e;
            });
        }
        catch (e) {
            return e;
        }
    }

    async getTimeAsync(timeout = 10000) { return await this.apiRequestAsync('getTime', {}, timeout); }
    async getMapAsync(timeout = 30000) { return await this.apiRequestAsync('getMap', {}, timeout); }
    async getMapMarkersAsync(timeout = 10000) { return await this.apiRequestAsync('getMapMarkers', {}, timeout); }
    async getTeamInfoAsync(timeout = 10000) { return await this.apiRequestAsync('getTeamInfo', {}, timeout); }
    async getTeamChatAsync(timeout = 10000) { return await this.apiRequestAsync('getTeamChat', {}, timeout); }
    async getClanInfoAsync(timeout = 10000) { return await this.apiRequestAsync('getClanInfo', {}, timeout); }
    async getClanChatAsync(timeout = 10000) { return await this.apiRequestAsync('getClanChat', {}, timeout); }
    async getEntityInfoAsync(id, timeout = 10000) { return await this.entityRequestAsync('getEntityInfo', id, {}, timeout); }
    async checkSubscriptionAsync(id, timeout = 10000) { return await this.entityRequestAsync('checkSubscription', id, {}, timeout); }
    async setEntityValueAsync(id, value, timeout = 10000) { return await this.entityRequestAsync('setEntityValue', id, { value: value }, timeout); }

    /*
        The entity id is a field of AppRequest itself, not of the payload message (see RustPlus.getEntityInfoAsync):
        nested in the payload it was dropped by the encoder and the server got a request for entity 0.
    */
    async entityRequestAsync(name, entityId, params = {}, timeout = 10000) {
        try {
            const request = Object.assign({ entityId: entityId }, RustPlusApi.buildRequest(name, params));

            return await this.sendRequestAsync(request, timeout).catch((e) => {
                return e;
            });
        }
        catch (e) {
            return e;
        }
    }
    async sendTeamMessageAsync(message, timeout = 10000) { return await this.apiRequestAsync('sendTeamMessage', { message: `${message}` }, timeout); }
    async sendClanMessageAsync(message, timeout = 10000) { return await this.apiRequestAsync('sendClanMessage', { message: `${message}` }, timeout); }

    async promoteToLeaderAsync(steamId, timeout = 10000) {
        return await this.apiRequestAsync('promoteToLeader', { steamId: steamId }, timeout);
    }

    isResponseValid(response) {
        if (response === undefined) {
            this.log(Client.client.intlGet(null, 'errorCap'),
                Client.client.intlGet(null, 'responseIsUndefined'), 'error');
            return false;
        }
        else if (response instanceof Error) {
            const message = `${response.message}`;

            /* The socket closed with the request open: the disconnect is logged already (util/rustplusSocket.js). */
            if (response.code === RustPlusSocket.RELAY_CLOSED_CODE) {
                this.log(Client.client.intlGet(null, 'infoCap'), message, 'debug');
                return false;
            }

            this.log(Client.client.intlGet(null, 'errorCap'),
                (message.includes('Timeout reached while waiting for response')) ?
                    Client.client.intlGet(null, 'responseTimeout') :
                    message, 'error');
            return false;
        }
        else if (response.hasOwnProperty('error')) {
            this.log(Client.client.intlGet(null, 'errorCap'), Client.client.intlGet(null, 'responseContainError', {
                error: response.error
            }), 'error');
            return false;
        }
        else if (Object.keys(response).length === 0) {
            this.log(Client.client.intlGet(null, 'errorCap'),
                Client.client.intlGet(null, 'responseIsEmpty'), 'error');
            return false;
        }
        return true;
    }
}

async function rustPlusLiteConnectedEvent(rustplusLite) {
    rustplusLite.log(Client.client.intlGet(null, 'connectedCap'),
        Client.client.intlGet(null, 'connectedToServer'));

    const info = await rustplusLite.getInfoAsync();
    if (!rustplusLite.isResponseValid(info)) {
        rustplusLite.log(Client.client.intlGet(null, 'errorCap'),
            Client.client.intlGet(null, 'somethingWrongWithConnection'), 'error');
        rustplusLite.disconnect();
        return;
    }
    rustplusLite.log(Client.client.intlGet(null, 'connectedCap'),
        Client.client.intlGet(null, 'rustplusOperational'));

    /* The leader connection works: its own reconnect timer is done, the next disconnect starts with the shortest delay. */
    if (Client.client.rustplusLiteReconnectTimers[rustplusLite.guildId]) {
        clearTimeout(Client.client.rustplusLiteReconnectTimers[rustplusLite.guildId]);
        Client.client.rustplusLiteReconnectTimers[rustplusLite.guildId] = null;
    }

    if (rustplusLite.rustplus) rustplusLite.rustplus.leaderReconnectAttempts = 0;
}

async function rustPlusLiteConnectingEvent(rustplusLite) {
    rustplusLite.log(Client.client.intlGet(null, 'connectingCap'),
        Client.client.intlGet(null, 'connectingToServer'));
}

async function rustPlusLiteDisconnectedEvent(rustplusLite) {
    rustplusLite.log(Client.client.intlGet(null, 'disconnectedCap'),
        Client.client.intlGet(null, 'disconnectedFromServer'));

    /* Was the disconnection unexpected? */
    if (rustplusLite.isActive && Client.client.activeRustplusInstances[rustplusLite.guildId]) {
        rustplusLite.log(Client.client.intlGet(null, 'reconnectingCap'),
            Client.client.intlGet(null, 'reconnectingToServer'));

        if (Client.client.rustplusLiteReconnectTimers[rustplusLite.guildId]) {
            clearTimeout(Client.client.rustplusLiteReconnectTimers[rustplusLite.guildId]);
            Client.client.rustplusLiteReconnectTimers[rustplusLite.guildId] = null;
        }

        /*
            A leader whose socket keeps failing must not be asked every few seconds: the delay grows with each try. The
            count lives on the main instance of the guild, which builds every leader connection.
        */
        const rustplus = rustplusLite.rustplus;
        const attempt = (rustplus.leaderReconnectAttempts || 0) + 1;
        rustplus.leaderReconnectAttempts = attempt;

        Client.client.rustplusLiteReconnectTimers[rustplusLite.guildId] = setTimeout(
            rustplus.updateLeaderRustPlusLiteInstance.bind(rustplus),
            ReconnectBackoff(attempt, Config.general.reconnectIntervalMs, Config.general.reconnectIntervalMaxMs));
    }
}

async function rustPlusLiteErrorEvent(rustplusLite, error) {
    rustplusLite.log(Client.client.intlGet(null, 'errorCap'), error, 'error');
}

module.exports = RustPlusLite;
/* exported for tests */
module.exports.rustPlusLiteConnectedEvent = rustPlusLiteConnectedEvent;
module.exports.rustPlusLiteDisconnectedEvent = rustPlusLiteDisconnectedEvent;
