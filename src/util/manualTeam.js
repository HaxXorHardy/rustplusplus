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
    Manual team of a server for the Battlemetrics-only mode (RPP_RUSTPLUS_ENABLED=false).

    Without the Rust+ API there is no team info of the game, so the members are configured in Discord, by their
    in-game name and/or their Battlemetrics player id. The ids/names are matched against the Battlemetrics players of
    the server for status, session time and playtime.
*/

function normalizeName(name) {
    return `${name === undefined || name === null ? '' : name}`.trim().toLowerCase();
}

function normalizePlayerId(playerId) {
    const value = `${playerId === undefined || playerId === null ? '' : playerId}`.trim();
    return /^\d+$/.test(value) ? value : null;
}

function getMembers(server) {
    if (!server) return [];
    if (!Array.isArray(server.manualTeam)) server.manualTeam = [];
    return server.manualTeam;
}

function findPlayerIdByName(bmInstance, name) {
    if (!bmInstance || !bmInstance.players || typeof bmInstance.getPlayerIdByName !== 'function') return null;

    const exact = bmInstance.getPlayerIdByName(`${name}`);
    if (exact !== null) return `${exact}`;

    const wanted = normalizeName(name);
    if (wanted === '') return null;

    for (const [playerId, player] of Object.entries(bmInstance.players)) {
        if (player && normalizeName(player.name) === wanted) return `${playerId}`;
    }

    return null;
}

function resolveMember(bmInstance, member) {
    if (!member) return null;

    let playerId = normalizePlayerId(member.playerId);
    if (playerId === null && bmInstance) playerId = findPlayerIdByName(bmInstance, member.name);

    const player = (playerId !== null && bmInstance && bmInstance.players) ?
        bmInstance.players[playerId] || null : null;

    return {
        playerId: playerId,
        name: (player && player.name) ? player.name : (member.name || '-'),
        player: player,
        found: player !== null,
    };
}

function addMember(server, bmInstance, input) {
    const members = getMembers(server);
    const name = `${input && input.name !== undefined && input.name !== null ? input.name : ''}`.trim();
    let playerId = normalizePlayerId(input ? input.playerId : null);

    let resolvedName = name;
    if (playerId === null && resolvedName !== '' && bmInstance) {
        playerId = findPlayerIdByName(bmInstance, resolvedName);
    }

    if (playerId !== null && resolvedName === '' && bmInstance && bmInstance.players[playerId]) {
        resolvedName = bmInstance.players[playerId].name;
    }

    if (resolvedName === '' && playerId !== null) {
        resolvedName = `BM ${playerId}`;
    }

    if (resolvedName === '') return { ok: false, reason: 'nameOrPlayerIdMissing' };

    const duplicate = members.some((member) => {
        if (playerId !== null && member.playerId && `${member.playerId}` === `${playerId}`) return true;
        return normalizeName(member.name) === normalizeName(resolvedName);
    });

    if (duplicate) return { ok: false, reason: 'exists' };

    const member = { name: resolvedName, playerId: playerId };
    members.push(member);

    return { ok: true, member: member };
}

function removeMember(server, input) {
    const members = getMembers(server);
    const name = `${input && input.name !== undefined && input.name !== null ? input.name : ''}`.trim();
    const playerId = normalizePlayerId(input ? input.playerId : null);
    if (name === '' && playerId === null) return null;

    const index = members.findIndex((member) => {
        if (playerId !== null && member.playerId && `${member.playerId}` === `${playerId}`) return true;
        return name !== '' && normalizeName(member.name) === normalizeName(name);
    });

    if (index === -1) return null;

    return members.splice(index, 1)[0];
}

module.exports = {
    normalizeName: normalizeName,
    normalizePlayerId: normalizePlayerId,
    getMembers: getMembers,
    findPlayerIdByName: findPlayerIdByName,
    resolveMember: resolveMember,
    addMember: addMember,
    removeMember: removeMember,
};
