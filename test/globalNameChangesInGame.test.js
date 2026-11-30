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

/* Global renames of the server the bot is connected to are sent in game as well, not only to Discord. */

const Assert = require('node:assert');
const Test = require('node:test');

const BattlemetricsHandler = require('../src/handlers/battlemetricsHandler.js');

const GUILD_ID = '100000000000000005';
const BM_ID = '10998255';

function setup({ changes, setting = true, trackerSetting = true, operational = true, rustplusServerId = 'server-1',
    serverBmId = BM_ID, trackers = {} }) {
    const instance = {
        generalSettings: { battlemetricsGlobalNameChanges: setting, battlemetricsTrackerNameChanges: trackerSetting },
        serverList: { 'server-1': { battlemetricsId: serverBmId } },
        trackers: trackers,
    };
    const messages = [];
    const client = {
        getInstance: () => instance,
        rustplusInstances: rustplusServerId === null ? {} : {
            [GUILD_ID]: { serverId: rustplusServerId, isOperational: operational,
                sendInGameMessage: (text) => messages.push(text) }
        },
        intlGet: (g, key, vars) => `${key}:${vars.oldName}>${vars.newName}`,
    };
    const bmInstance = { nameChangedPlayers: changes };
    return { client, bmInstance, messages };
}

function send(s) {
    return BattlemetricsHandler.sendGlobalNameChangesInGame(s.client, GUILD_ID, BM_ID, s.bmInstance);
}

Test.describe('BattlemetricsHandler.sendGlobalNameChangesInGame', () => {
    Test.it('sends every rename of the connected server in game', () => {
        const s = setup({ changes: [{ id: '1', from: 'A', to: 'B' }, { id: '2', from: 'C', to: 'D' }] });

        Assert.strictEqual(send(s), 2);
        Assert.deepStrictEqual(s.messages, ['playerChangedNameGlobal:A>B', 'playerChangedNameGlobal:C>D']);
    });

    Test.it('sends nothing with the setting off, without a connection or for another server', () => {
        const changes = [{ id: '1', from: 'A', to: 'B' }];
        for (const options of [
            { setting: false },
            { operational: false },
            { rustplusServerId: null },
            { rustplusServerId: 'server-2' },
            { serverBmId: '999' },
        ]) {
            const s = setup({ changes: changes, ...options });
            Assert.strictEqual(send(s), 0, JSON.stringify(options));
            Assert.deepStrictEqual(s.messages, []);
        }
    });

    Test.it('leaves players of a tracker that sends in game to the tracker message', () => {
        const trackers = {
            '1': { inGame: true, serverId: 'server-1', battlemetricsId: BM_ID, players: [{ playerId: '1' }] },
            '2': { inGame: false, serverId: 'server-1', battlemetricsId: BM_ID, players: [{ playerId: '2' }] },
        };
        const s = setup({ trackers: trackers,
            changes: [{ id: '1', from: 'A', to: 'B' }, { id: '2', from: 'C', to: 'D' }] });

        send(s);
        Assert.deepStrictEqual(s.messages, ['playerChangedNameGlobal:C>D']);
    });

    Test.it('sends tracked players itself when the tracker does not (setting off, name from Steam)', () => {
        const trackers = {
            '1': { inGame: true, serverId: 'server-1', battlemetricsId: BM_ID,
                players: [{ playerId: '1', steamId: null }, { playerId: '2', steamId: '76561190000000000' }] },
        };
        const changes = [{ id: '1', from: 'A', to: 'B' }, { id: '2', from: 'C', to: 'D' }];

        const steam = setup({ trackers: trackers, changes: changes });
        send(steam);
        Assert.deepStrictEqual(steam.messages, ['playerChangedNameGlobal:C>D']);

        const off = setup({ trackers: trackers, changes: changes, trackerSetting: false });
        send(off);
        Assert.deepStrictEqual(off.messages, ['playerChangedNameGlobal:A>B', 'playerChangedNameGlobal:C>D']);
    });

    Test.it('sends at most five per round', () => {
        const changes = [];
        for (let i = 0; i < 8; i++) changes.push({ id: `${i}`, from: `old${i}`, to: `new${i}` });
        const s = setup({ changes: changes });

        Assert.strictEqual(send(s), 5);
        Assert.strictEqual(s.messages.length, 5);
    });
});
