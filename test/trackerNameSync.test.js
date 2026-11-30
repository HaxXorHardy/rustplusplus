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
    A tracked player renamed while the bot was restarted: the players of the Battlemetrics instance only live in
    memory, so after the restart the new name was the first one the bot saw. No rename was reported and the tracker
    kept the old name. The name stored in the tracker is the baseline now.
*/

const Assert = require('node:assert');
const Test = require('node:test');

const BattlemetricsHandler = require('../src/handlers/battlemetricsHandler.js');

const GUILD_ID = '100000000000000004';
const TRACKER_ID = '739';

function setup({ players, bmPlayers = {}, sinceWipe = null, sinceWipeFetchedAt = null, clanTag = '',
    streamerMode = false, setting = true, inGame = false, rustplusServerId = null }) {
    const tracker = { name: 'Tracker', battlemetricsId: '10998255', serverId: 'server-1', clanTag: clanTag,
        everyone: false, inGame: inGame, players: players };
    const instance = { trackers: { [TRACKER_ID]: tracker },
        generalSettings: { battlemetricsTrackerNameChanges: setting } };
    const saved = [];
    const inGameMessages = [];
    const rustplusInstances = rustplusServerId === null ? {} : {
        [GUILD_ID]: { serverId: rustplusServerId, sendInGameMessage: (text) => inGameMessages.push(text) }
    };
    const client = {
        getInstance: () => instance,
        setInstance: (g, i) => saved.push(i),
        rustplusInstances: rustplusInstances,
        intlGet: (g, key, vars) => `${key} ${JSON.stringify(vars)}`,
    };
    const bmInstance = { streamerMode: streamerMode, players: bmPlayers, getCachedPlayersSinceWipe: () => sinceWipe,
        playersSinceWipeFetchedAt: sinceWipeFetchedAt };
    return { tracker, instance, client, bmInstance, saved, inGameMessages };
}

Test.describe('BattlemetricsHandler.syncTrackerPlayerNames', () => {
    let reported;
    let original;

    Test.beforeEach(() => {
        reported = [];
        original = BattlemetricsHandler.trackerNewNameDetected;
        BattlemetricsHandler.trackerNewNameDetected = async (client, guildId, trackerId, bmId, oldName, newName) => {
            reported.push({ trackerId, bmId, oldName, newName });
        };
    });

    Test.afterEach(() => {
        BattlemetricsHandler.trackerNewNameDetected = original;
    });

    Test.it('reports and stores a rename the in-memory players never saw (restart)', async () => {
        /* After a restart the player is first seen with the new name, so nameChangedPlayers stays empty. */
        const s = setup({
            players: [{ name: 'Old Name', steamId: null, playerId: '978678083' }],
            bmPlayers: { '978678083': { name: 'New Name', status: true } },
        });

        const changed = await BattlemetricsHandler.syncTrackerPlayerNames(s.client, GUILD_ID, TRACKER_ID, s.tracker,
            s.bmInstance);

        Assert.strictEqual(changed, 1);
        Assert.strictEqual(s.tracker.players[0].name, 'New Name');
        Assert.deepStrictEqual(reported, [{ trackerId: TRACKER_ID, bmId: '10998255', oldName: 'Old Name',
            newName: 'New Name' }]);
        Assert.strictEqual(s.saved.length, 1);
    });

    Test.it('sends the rename in game when the tracker sends in game and the bot is on its server', async () => {
        const s = setup({
            inGame: true,
            rustplusServerId: 'server-1',
            players: [{ name: 'Old Name', steamId: null, playerId: '20' }],
            bmPlayers: { '20': { name: 'New Name', status: true } },
        });

        await BattlemetricsHandler.syncTrackerPlayerNames(s.client, GUILD_ID, TRACKER_ID, s.tracker, s.bmInstance);

        Assert.deepStrictEqual(s.inGameMessages, ['playerChangedNameTracker ' +
            JSON.stringify({ oldName: 'Old Name', newName: 'New Name', tracker: 'Tracker' })]);
    });

    Test.it('does not send in game with the in-game setting off, on another server or with reports off', async () => {
        const cases = [
            { inGame: false, rustplusServerId: 'server-1', setting: true },
            { inGame: true, rustplusServerId: 'server-2', setting: true },
            { inGame: true, rustplusServerId: null, setting: true },
            { inGame: true, rustplusServerId: 'server-1', setting: false },
        ];
        for (const c of cases) {
            const s = setup({ ...c, players: [{ name: 'Old', steamId: null, playerId: '21' }],
                bmPlayers: { '21': { name: 'New', status: true } } });

            await BattlemetricsHandler.syncTrackerPlayerNames(s.client, GUILD_ID, TRACKER_ID, s.tracker,
                s.bmInstance);

            Assert.deepStrictEqual(s.inGameMessages, [], JSON.stringify(c));
            Assert.strictEqual(s.tracker.players[0].name, 'New');
        }
    });

    Test.it('reports a rename only once', async () => {
        const s = setup({
            players: [{ name: 'Old Name', steamId: null, playerId: '1' }],
            bmPlayers: { '1': { name: 'New Name', status: true } },
        });

        await BattlemetricsHandler.syncTrackerPlayerNames(s.client, GUILD_ID, TRACKER_ID, s.tracker, s.bmInstance);
        await BattlemetricsHandler.syncTrackerPlayerNames(s.client, GUILD_ID, TRACKER_ID, s.tracker, s.bmInstance);

        Assert.strictEqual(reported.length, 1);
    });

    Test.it('catches a rename of an offline player from the players since the wipe', async () => {
        const s = setup({
            players: [{ name: 'Old Name', steamId: null, playerId: '2' }],
            bmPlayers: { '2': { name: 'Old Name', status: false } },
            sinceWipe: [{ id: '2', name: 'New Name', time: 100 }],
        });

        await BattlemetricsHandler.syncTrackerPlayerNames(s.client, GUILD_ID, TRACKER_ID, s.tracker, s.bmInstance);

        Assert.strictEqual(s.tracker.players[0].name, 'New Name');
        Assert.strictEqual(reported.length, 1);
    });

    Test.it('does not undo a rename with players since the wipe fetched before the logout', async () => {
        const fetchedAt = Date.parse('2026-11-30T10:00:00Z');
        const s = setup({
            players: [{ name: 'New', steamId: null, playerId: '10' }],
            bmPlayers: { '10': { name: 'New', status: false, logoutDate: '2026-11-30T10:05:00.000Z' } },
            sinceWipe: [{ id: '10', name: 'Old', time: 100 }],
            sinceWipeFetchedAt: fetchedAt,
        });

        const changed = await BattlemetricsHandler.syncTrackerPlayerNames(s.client, GUILD_ID, TRACKER_ID, s.tracker,
            s.bmInstance);

        Assert.strictEqual(changed, 0);
        Assert.strictEqual(s.tracker.players[0].name, 'New');
        Assert.strictEqual(reported.length, 0);
    });

    Test.it('takes players since the wipe fetched after the logout', async () => {
        const s = setup({
            players: [{ name: 'Old', steamId: null, playerId: '11' }],
            bmPlayers: { '11': { name: 'Old', status: false, logoutDate: '2026-11-30T09:00:00.000Z' } },
            sinceWipe: [{ id: '11', name: 'New', time: 100 }],
            sinceWipeFetchedAt: Date.parse('2026-11-30T10:00:00Z'),
        });

        await BattlemetricsHandler.syncTrackerPlayerNames(s.client, GUILD_ID, TRACKER_ID, s.tracker, s.bmInstance);

        Assert.strictEqual(s.tracker.players[0].name, 'New');
        Assert.strictEqual(reported.length, 1);
    });

    Test.it('prefers the online name over the players since the wipe', async () => {
        const s = setup({
            players: [{ name: 'Old Name', steamId: null, playerId: '3' }],
            bmPlayers: { '3': { name: 'Newest', status: true } },
            sinceWipe: [{ id: '3', name: 'Old Name', time: 100 }],
        });

        await BattlemetricsHandler.syncTrackerPlayerNames(s.client, GUILD_ID, TRACKER_ID, s.tracker, s.bmInstance);

        Assert.strictEqual(s.tracker.players[0].name, 'Newest');
    });

    Test.it('keeps the clan tag and does not treat it as a rename', async () => {
        const s = setup({
            clanTag: '[ABC]',
            players: [
                { name: '[ABC] Same', steamId: null, playerId: '4' },
                { name: '[ABC] Old', steamId: null, playerId: '5' },
            ],
            bmPlayers: { '4': { name: 'Same', status: true }, '5': { name: 'New', status: true } },
        });

        await BattlemetricsHandler.syncTrackerPlayerNames(s.client, GUILD_ID, TRACKER_ID, s.tracker, s.bmInstance);

        Assert.strictEqual(s.tracker.players[0].name, '[ABC] Same');
        Assert.strictEqual(s.tracker.players[1].name, '[ABC] New');
        Assert.deepStrictEqual(reported.map(e => e.newName), ['[ABC] New']);
    });

    Test.it('leaves players with a Steam id to the Steam profile check', async () => {
        const s = setup({
            players: [{ name: 'Steam Name', steamId: '76561190000000000', playerId: '6' }],
            bmPlayers: { '6': { name: 'Other', status: true } },
        });

        const changed = await BattlemetricsHandler.syncTrackerPlayerNames(s.client, GUILD_ID, TRACKER_ID, s.tracker,
            s.bmInstance);

        Assert.strictEqual(changed, 0);
        Assert.strictEqual(s.tracker.players[0].name, 'Steam Name');
    });

    Test.it('fills in an unknown name without reporting a rename', async () => {
        const s = setup({
            players: [{ name: '-', steamId: null, playerId: '7' }],
            bmPlayers: { '7': { name: 'Known', status: true } },
        });

        await BattlemetricsHandler.syncTrackerPlayerNames(s.client, GUILD_ID, TRACKER_ID, s.tracker, s.bmInstance);

        Assert.strictEqual(s.tracker.players[0].name, 'Known');
        Assert.strictEqual(reported.length, 0);
    });

    Test.it('stores the new name but does not report it when tracker name changes are off', async () => {
        const s = setup({
            setting: false,
            players: [{ name: 'Old', steamId: null, playerId: '8' }],
            bmPlayers: { '8': { name: 'New', status: true } },
        });

        await BattlemetricsHandler.syncTrackerPlayerNames(s.client, GUILD_ID, TRACKER_ID, s.tracker, s.bmInstance);

        Assert.strictEqual(s.tracker.players[0].name, 'New');
        Assert.strictEqual(reported.length, 0);
    });

    Test.it('does nothing on a streamer mode server or for players without a Battlemetrics id', async () => {
        const streamer = setup({
            streamerMode: true,
            players: [{ name: 'Old', steamId: null, playerId: '9' }],
            bmPlayers: { '9': { name: 'Random', status: true } },
        });
        const noId = setup({ players: [{ name: 'Old', steamId: null, playerId: null }] });

        Assert.strictEqual(await BattlemetricsHandler.syncTrackerPlayerNames(streamer.client, GUILD_ID, TRACKER_ID,
            streamer.tracker, streamer.bmInstance), 0);
        Assert.strictEqual(await BattlemetricsHandler.syncTrackerPlayerNames(noId.client, GUILD_ID, TRACKER_ID,
            noId.tracker, noId.bmInstance), 0);
        Assert.strictEqual(reported.length, 0);
        Assert.strictEqual(streamer.saved.length + noId.saved.length, 0);
    });
});
