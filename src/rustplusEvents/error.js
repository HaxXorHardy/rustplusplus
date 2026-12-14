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

const DiscordMessages = require('../discordTools/discordMessages.js');
const RustPlusTransport = require('../util/rustplusTransport.js');
const TokenRecovery = require('../util/tokenRecovery.js');

module.exports = {
    name: 'error',
    async execute(rustplus, client, err) {
        if (!rustplus.isServerAvailable()) return rustplus.deleteThisRustplusInstance();

        /*
            A replaced instance (renewed pairing, login) is torn down on purpose: the socket errors of that teardown
            are no errors of the connection.
        */
        if (rustplus.isDeleted) return;

        /*
            A handshake the relay rejects is part of a normal server restart (HTTP 502 while the server boots). The
            message names the reason already, dumping the stack trace of it would fill the log with noise.
        */
        const handshakeFailure = err !== null && err !== undefined &&
            (err.code === 'ERELAYREJECTED' || err.code === 'ERELAYTIMEOUT');

        rustplus.log(client.intlGet(null, 'errorCap'), handshakeFailure ? `${err.message}` : err, 'error');

        /*
            Network failures are counted per guild: after a few failed direct attempts the bot switches to the
            Facepunch proxy transport, see util/rustplusTransport.js.
        */
        if (RustPlusTransport.isConnectionFailure(err)) {
            client.rustplusConnectFailures = client.rustplusConnectFailures || new Object();
            client.rustplusConnectFailures[rustplus.guildId] =
                (client.rustplusConnectFailures[rustplus.guildId] || 0) + 1;
        }

        switch (err.code) {
            case 'ETIMEDOUT': {
                errorTimedOut(rustplus, client, err);
            } break;

            case 'ENOTFOUND': {
                errorNotFound(rustplus, client, err);
            } break;

            case 'ECONNREFUSED': {
                await errorConnRefused(rustplus, client, err);
            } break;

            case 'ECONNRESET': {
                errorConnReset(rustplus, client, err);
            } break;

            /*
                Reported as a single line above. The reconnect is not scheduled here: closing the rejected socket
                emits 'disconnected', which runs the reconnect of the instance.
            */
            case 'ERELAYREJECTED': {
                /*
                    A 403 at the handshake is usually the relay refusing the account token: it is renewed on the second
                    refusal (throttled in the recovery). The token of the handshake goes along - when the Facepunch API
                    accepted that very token a moment ago, the relay refuses the socket for another reason and a
                    renewal would not help (see util/tokenRecovery.js).
                */
                const status = /HTTP (401|403)\b/.exec(`${err.message}`);

                if (rustplus.playerId && status !== null) {
                    TokenRecovery.reportRejected(client, rustplus.guildId, rustplus.playerId,
                        `the handshake was refused with ${status[1]}`,
                        { handshakeToken: rustplus.authToken, serverGuid: rustplus.serverGuid })
                        .catch(() => undefined);
                }
            } break;

            case 'ERELAYTIMEOUT': break;

            default: {
                errorOther(rustplus, client, err);
            } break;
        }
    },
};

function errorTimedOut(rustplus, client, err) {
    if (err.syscall === 'connect') {
        rustplus.log(client.intlGet(null, 'errorCap'), client.intlGet(null, 'couldNotConnectTo', {
            id: rustplus.serverId
        }), 'error');
    }
}

function errorNotFound(rustplus, client, err) {
    if (err.syscall === 'getaddrinfo') {
        rustplus.log(client.intlGet(null, 'errorCap'), client.intlGet(null, 'couldNotConnectTo', {
            id: rustplus.serverId
        }), 'error');
    }
}

async function errorConnRefused(rustplus, client, err) {
    rustplus.log(client.intlGet(null, 'errorCap'), client.intlGet(null, 'connectionRefusedTo', {
        id: rustplus.serverId
    }), 'error');
}

/*
    The socket was accepted and dropped again ('socket hang up'), which happens while the server is offline or
    restarting, and when the configured Rust+ app port no longer belongs to the server.
*/
function errorConnReset(rustplus, client, err) {
    rustplus.log(client.intlGet(null, 'errorCap'), client.intlGet(null, 'connectionResetTo', {
        id: rustplus.serverId
    }), 'error');
}

function errorOther(rustplus, client, err) {
    if (err.toString() === 'Error: WebSocket was closed before the connection was established') {
        rustplus.log(client.intlGet(null, 'errorCap'),
            client.intlGet(null, 'websocketClosedBeforeConnection'), 'error');
    }
}