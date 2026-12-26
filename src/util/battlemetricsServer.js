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
    Server entries that exist only in Battlemetrics (RPP_RUSTPLUS_ENABLED=false).

    A normal server entry comes from a Rust+ pairing and carries an address, a pairing id and credentials. In the
    Battlemetrics-only mode there is no pairing: the user adds a server by its Battlemetrics ID and the entry only
    mirrors the Battlemetrics server data. The fields the rest of the bot expects are still filled so server messages,
    trackers, /players and the information channel work the same way.
*/

const Constants = require('./constants.js');
const RustPlusSync = require('./rustplusSync.js');

const SERVER_KEY_PREFIX = 'battlemetrics-';

function serverIdFor(battlemetricsId) {
    return `${SERVER_KEY_PREFIX}${battlemetricsId}`;
}

function isBattlemetricsServerId(serverId) {
    return typeof serverId === 'string' && serverId.startsWith(SERVER_KEY_PREFIX);
}

function findByBattlemetricsId(instance, battlemetricsId) {
    if (!instance || !instance.serverList || battlemetricsId === null || battlemetricsId === undefined) return null;

    for (const [serverId, server] of Object.entries(instance.serverList)) {
        if (server && `${server.battlemetricsId}` === `${battlemetricsId}`) return { serverId: serverId, server: server };
    }

    return null;
}

/*
    Battlemetrics reports no `address` for some servers (address is null), only `ip`, the game port (`port`) and the
    query port (`portQuery`). The connect command needs the game port, so build it from ip:port when address is empty.
*/
function getConnectAddress(bmInstance) {
    if (!bmInstance) return null;
    if (typeof bmInstance.server_address === 'string' && bmInstance.server_address.trim() !== '') {
        return bmInstance.server_address.trim();
    }
    if (bmInstance.server_ip && bmInstance.server_port !== null && bmInstance.server_port !== undefined &&
        `${bmInstance.server_port}` !== '') {
        return `${bmInstance.server_ip}:${bmInstance.server_port}`;
    }
    return null;
}

function updateFromBattlemetrics(server, bmInstance) {
    if (!server || !bmInstance) return server;

    if (bmInstance.server_name) server.title = bmInstance.server_name;
    if (bmInstance.server_rust_description) server.description = bmInstance.server_rust_description;
    if (bmInstance.server_rust_headerimage) server.img = bmInstance.server_rust_headerimage;
    if (bmInstance.server_rust_url) server.url = bmInstance.server_rust_url;
    const address = getConnectAddress(bmInstance);
    if (address !== null) server.connect = `connect ${address}`;
    server.battlemetricsId = `${bmInstance.id}`;
    if (!Array.isArray(server.manualTeam)) server.manualTeam = [];

    return server;
}

function createEntry(bmInstance) {
    const id = `${bmInstance.id}`;
    const entry = RustPlusSync.createServerEntry({
        name: bmInstance.server_name || `Battlemetrics ${id}`,
        ip: bmInstance.server_ip || 'battlemetrics',
        port: bmInstance.server_port ? `${bmInstance.server_port}` : `${id}`,
        id: null,
        playerToken: null,
        desc: bmInstance.server_rust_description || '',
        headerImage: bmInstance.server_rust_headerimage || Constants.DEFAULT_SERVER_IMG,
        url: bmInstance.server_rust_url || Constants.DEFAULT_SERVER_URL,
    }, null, null);

    entry.battlemetricsId = id;
    entry.manualTeam = [];

    return updateFromBattlemetrics(entry, bmInstance);
}

module.exports = {
    SERVER_KEY_PREFIX: SERVER_KEY_PREFIX,
    serverIdFor: serverIdFor,
    isBattlemetricsServerId: isBattlemetricsServerId,
    findByBattlemetricsId: findByBattlemetricsId,
    getConnectAddress: getConnectAddress,
    updateFromBattlemetrics: updateFromBattlemetrics,
    createEntry: createEntry,
};
