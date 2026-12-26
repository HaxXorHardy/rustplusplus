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
    WebSocket transport of the Rust+ app: an authenticated wss connection per server, addressed by the server id
    (pairing uuid) with the account token sent as websocket subprotocol.

    The rustplus.js library can only build the direct and proxy endpoints Facepunch removed, so the connection is
    opened here and wired to the same events the library emits. Everything above the transport (sendRequestAsync,
    the protobuf messages, all handlers) therefore keeps working unchanged.
*/

const Path = require('path');
const Protobuf = require('protobufjs');
const WebSocket = require('ws');

const Config = require('../../config');
const RustPlusTransport = require('./rustplusTransport.js');

/* The protobuf description of the Rust+ protocol ships with the rustplus.js library. */
const PROTO_PATH = Path.join(Path.dirname(require.resolve('@liamcottle/rustplus.js')), 'rustplus.proto');

/* A socket that does not answer a ping within this interval is dropped and reconnected. */
const HEARTBEAT_INTERVAL_MS = 30000;

/* A handshake that the relay does not answer in this time is dropped and reconnected. */
const CONNECT_TIMEOUT_MS = 20000;

/* The answer to a request that was still open when its socket closed, see failPendingRequests. */
const RELAY_CLOSED_CODE = 'ERELAYCLOSED';
const RELAY_CLOSED_MESSAGE = 'The relay socket closed before the server answered.';

/* The proto file is parsed once instead of on every connect. */
let protoRootPromise = null;

function loadProtoRoot() {
    if (protoRootPromise === null) {
        protoRootPromise = Protobuf.load(PROTO_PATH).catch((e) => {
            protoRootPromise = null;
            throw e;
        });
    }

    return protoRootPromise;
}

/* The relay answers a rejection with a text frame, it never reaches the protobuf decoder. */
function logTextFrame(rustplus, data) {
    const text = `${data}`.slice(0, 300);

    if (rustplus && typeof rustplus.log === 'function') {
        rustplus.log('Relay', `The relay sent a text frame instead of a message: ${text}`, 'warn');
    }
}

/*
    The relay closes idle sockets without telling us. A missed pong means the connection is dead, so the reconnect runs
    right away instead of waiting for the next request to time out.
*/
function startHeartbeat(rustplus, websocket, WebSocketImpl = WebSocket) {
    let alive = true;

    websocket.on('pong', () => { alive = true; });

    const timer = setInterval(() => {
        if (websocket.readyState !== WebSocketImpl.OPEN) return;

        if (!alive) {
            /* terminate() fires close, which runs the reconnect of the instance. */
            rustplus.relayHeartbeatMissed = true;

            logSocket(rustplus, 'DISCONNECTED', 'The relay did not answer the heartbeat, the socket is closed.', 'warn');

            websocket.terminate();
            return;
        }

        alive = false;
        websocket.ping();
    }, HEARTBEAT_INTERVAL_MS);

    if (typeof timer.unref === 'function') timer.unref();

    rustplus.relayHeartbeatTimer = timer;
}

function stopHeartbeat(rustplus) {
    if (rustplus.relayHeartbeatTimer) {
        clearInterval(rustplus.relayHeartbeatTimer);
        rustplus.relayHeartbeatTimer = null;
    }
}

/*
    The close code of a socket is the only evidence of why it ended: 1000 normal, 1001 the endpoint goes away (server
    restart), 1006 without a close frame (the network dropped it, or this code terminated it after a missed heartbeat),
    1012 the service restarts. Without it every reconnect of the log looked the same.
*/
function describeClose(code, reason) {
    const text = `${reason === undefined || reason === null ? '' : reason}`.trim();

    return (text === '') ? `code ${code}` : `code ${code}: ${text.slice(0, 120)}`;
}

/* "2h 5m", "7m 30s", "42s" - how long a socket was up before it closed. */
function describeUptime(fromMs, toMs = Date.now()) {
    if (!Number.isFinite(fromMs)) return null;

    const seconds = Math.max(0, Math.round((toMs - fromMs) / 1000));
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);

    if (hours > 0) return `${hours}h ${minutes}m`;
    if (minutes > 0) return `${minutes}m ${seconds % 60}s`;

    return `${seconds}s`;
}

/* The instance writes into the guild log, a socket that a test builds has no logger. */
function logSocket(rustplus, cap, text, level) {
    if (rustplus && typeof rustplus.log === 'function') rustplus.log(cap, text, level);
}

/*
    A closed socket never answers the requests it still waits for: each of them used to wait for its full timeout and
    then logged "Timeout reached while waiting for response" as an ERROR, ten seconds after the DISCONNECTED line that
    already named the cause. They are answered now with an error the library rejects with (sendRequestAsync rejects
    with message.response.error), code ERELAYCLOSED, so the waiting poll ends at once and RustPlus.isResponseValid
    can tell it from a real timeout.
*/
function failPendingRequests(rustplus) {
    const callbacks = rustplus.seqCallbacks;
    if (!callbacks) return;

    for (const seq of Object.keys(callbacks)) {
        const callback = callbacks[seq];
        delete callbacks[seq];

        if (typeof callback !== 'function') continue;

        const error = new Error(RELAY_CLOSED_MESSAGE);
        error.code = RELAY_CLOSED_CODE;

        try {
            callback({ response: { seq: Number(seq), error: error } });
        }
        catch (e) {
            /* A callback of a request that is gone anyway. */
        }
    }
}

/*
    The request of the library (sendRequestAsync of rustplus.js) with one change: a request that times out removes its
    callback from seqCallbacks. The library left it there, so every request a server never answered stayed in the table
    for the lifetime of the socket.
*/
function sendRequestAsync(rustplus, data, timeoutMs = 10000) {
    return new Promise((resolve, reject) => {
        let seq = null;

        const callback = (message) => {
            clearTimeout(timer);

            if (message.response.error) reject(message.response.error);
            else resolve(message.response);
        };

        function forget() {
            const callbacks = rustplus.seqCallbacks;
            if (seq !== null && callbacks && callbacks[seq] === callback) delete callbacks[seq];
        }

        const timer = setTimeout(() => {
            forget();
            reject(new Error('Timeout reached while waiting for response'));
        }, timeoutMs);

        try {
            rustplus.sendRequest(data, callback);
            seq = rustplus.seq;
        }
        catch (e) {
            /* The library registers the callback before it sends: a failed send must not leave it behind. */
            seq = rustplus.seq;
            forget();
            clearTimeout(timer);
            reject(e);
        }
    });
}

function connectAuthenticatedSocket(rustplus, serverGuid, authToken, options) {
    /* RPP_RUSTPLUS_ENABLED=false: never open a relay websocket. */
    if (rustplus && rustplus.rustplusEnabled === false) return;

    const settings = Object.assign({
        WebSocketImpl: WebSocket,
        connectTimeoutMs: CONNECT_TIMEOUT_MS,
    }, options === undefined ? {} : options);

    const WebSocketImpl = settings.WebSocketImpl;

    /* Set when a running socket was replaced: its own 'close' reports the disconnect then, see the catch below. */
    let replacedSocket = false;

    loadProtoRoot().then((root) => {
        /*
            The proto file loads asynchronously: an instance that was retired meanwhile (its 'disconnected' event
            removed it, or it was replaced) must not open a socket. Such a socket ran the connect flow of a guild that
            already had another connection and stayed open for hours, out of reach of every reconnect and button.
        */
        if (rustplus.isDeleted) return;

        if (rustplus.websocket) {
            /*
                A connect over a running socket replaces it. Its 'close' comes after the new socket is set and is
                ignored then (see the 'close' handler), so everything that belongs to it ends here: its timers, and the
                requests it still waits for - they were sent on it and the new socket never answers them.
            */
            if (rustplus.relayConnectTimer) {
                clearTimeout(rustplus.relayConnectTimer);
                rustplus.relayConnectTimer = null;
            }
            stopHeartbeat(rustplus);
            failPendingRequests(rustplus);

            replacedSocket = true;
            rustplus.disconnect();
        }

        rustplus.AppRequest = root.lookupType('rustplus.AppRequest');
        rustplus.AppMessage = root.lookupType('rustplus.AppMessage');

        rustplus.emit('connecting');

        /* Same handshake as the Rust+ web app: subprotocols, origin and the build timestamp of the app. */
        const buildVersion = RustPlusTransport.resolveBuildVersion(Config.general.rustplusBuildVersion);
        const websocket = new WebSocketImpl(RustPlusTransport.buildSocketUrl(serverGuid, buildVersion),
            RustPlusTransport.buildSocketProtocols(authToken), { origin: RustPlusTransport.SOCKET_ORIGIN });

        rustplus.websocket = websocket;

        /*
            Set when this code closes the socket itself. The teardown of an unfinished handshake answers with its own
            error ('closed before the connection was established'), the cause was already reported instead.
        */
        let closedHere = false;

        /*
            Close the socket and report why. Only a closed socket emits 'close', and only 'close' starts the reconnect
            of the instance: a socket that stays in CONNECTING keeps the guild connected forever.
        */
        function closeSocket(message, code) {
            closedHere = true;

            const error = new Error(message);
            error.code = code;

            rustplus.emit('error', error);

            websocket.terminate();
        }

        /* The relay answers a handshake it rejects immediately, but it may also accept the socket and go silent. */
        const connectTimer = setTimeout(() => {
            if (websocket.readyState !== WebSocketImpl.CONNECTING) return;

            closeSocket('The relay did not answer the handshake in time.', 'ERELAYTIMEOUT');
        }, settings.connectTimeoutMs);

        if (typeof connectTimer.unref === 'function') connectTimer.unref();

        rustplus.relayConnectTimer = connectTimer;

        function stopConnectTimer() {
            if (rustplus.relayConnectTimer) {
                clearTimeout(rustplus.relayConnectTimer);
                rustplus.relayConnectTimer = null;
            }
        }

        websocket.on('open', () => {
            stopConnectTimer();
            startHeartbeat(rustplus, websocket, WebSocketImpl);

            rustplus.relayConnectedAtMs = Date.now();
            rustplus.relayHeartbeatMissed = false;

            rustplus.emit('connected');
        });

        websocket.on('error', (e) => {
            /* The teardown of a handshake closed by this code is not an error of the connection. */
            if (closedHere) return;

            rustplus.emit('error', e);
        });

        /*
            A handshake that is answered with an HTTP error instead of an upgrade (relay restart, rejected token,
            unknown server id). ws aborts such a handshake only when no listener is registered here, so the socket has
            to be closed explicitly: without terminate() it stays in CONNECTING, never emits 'close' and the instance
            never reconnects.
        */
        websocket.on('unexpected-response', (request, response) => {
            response.resume();

            const status = `${response.statusCode} ` +
                `${response.statusMessage === undefined ? '' : response.statusMessage}`.trim();

            closeSocket(`The relay rejected the handshake with HTTP ${status}.`, 'ERELAYREJECTED');
        });

        websocket.on('message', (data, isBinary) => {
            /* Only binary frames are protobuf, a text frame is a plain-text rejection of the relay. */
            if (!isBinary) {
                logTextFrame(rustplus, data);
                return;
            }

            let message = null;
            try {
                message = rustplus.AppMessage.decode(data);
            }
            catch (e) {
                rustplus.emit('error', e);
                return;
            }

            if (message.response && message.response.seq && rustplus.seqCallbacks[message.response.seq]) {
                const callback = rustplus.seqCallbacks[message.response.seq];
                const result = callback(message);

                delete rustplus.seqCallbacks[message.response.seq];

                /* A callback that returns true handled the message, do not emit it. */
                if (result) return;
            }

            rustplus.emit('message', message);
        });

        websocket.on('close', (code, reason) => {
            /*
                A socket that a newer one replaced (see above) closes late: the timers, the state and the requests on
                the instance belong to the new socket now, and 'disconnected' would stop the polling and reconnect of
                a connection that is just being built.
            */
            if (rustplus.websocket && rustplus.websocket !== websocket) {
                logSocket(rustplus, 'DISCONNECTED',
                    `A replaced relay socket was closed (${describeClose(code, reason)}).`, 'debug');
                return;
            }

            stopConnectTimer();
            stopHeartbeat(rustplus);

            /* The close code is the only evidence of why the relay socket ended, see describeClose above. */
            const uptime = describeUptime(rustplus.relayConnectedAtMs);

            logSocket(rustplus, 'DISCONNECTED',
                `The relay socket was closed (${describeClose(code, reason)})` +
                `${uptime === null ? '' : ` after ${uptime}`}` +
                `${rustplus.relayHeartbeatMissed ? ', the heartbeat was not answered' : ''}.`, 'warn');

            rustplus.relayConnectedAtMs = null;
            rustplus.relayHeartbeatMissed = false;

            failPendingRequests(rustplus);

            rustplus.emit('disconnected');
        });
    }).catch((e) => {
        rustplus.emit('error', e);

        /*
            The proto could not be loaded, or the socket could not be built (new WebSocket throws on a bad URL). Only
            'disconnected' starts the reconnect, and without a socket no 'close' ever emits it: the instance stayed
            connecting forever. A socket that is still running, or one that was just replaced (its 'close' reports
            the disconnect), needs nothing here.
        */
        if (!rustplus.isDeleted && !rustplus.websocket && !replacedSocket) rustplus.emit('disconnected');
    });
}

module.exports = {
    PROTO_PATH: PROTO_PATH,
    HEARTBEAT_INTERVAL_MS: HEARTBEAT_INTERVAL_MS,
    CONNECT_TIMEOUT_MS: CONNECT_TIMEOUT_MS,
    RELAY_CLOSED_CODE: RELAY_CLOSED_CODE,
    failPendingRequests: failPendingRequests,
    sendRequestAsync: sendRequestAsync,
    connectAuthenticatedSocket: connectAuthenticatedSocket,
    describeClose: describeClose,
    describeUptime: describeUptime,
};
