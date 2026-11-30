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
    The players of a Battlemetrics instance only lived in memory: after a restart (every deploy) the first name the
    bot saw was taken as it was, so a rename while the bot was down was never reported (global name changes fired
    once in two weeks). The last names are stored on disk now and are the baseline after a restart.
*/

const Assert = require('node:assert');
const Test = require('node:test');

const Battlemetrics = require('../src/structures/Battlemetrics.js');
const Config = require('../config');

const SERVER_ID = '10998255';

function serverResponse(included) {
    return { data: { id: SERVER_ID, attributes: { name: 'Test Server', players: included.length, details: {} } },
        included: included };
}

function player(id, name) {
    return { type: 'player', id: id, attributes: { name: name } };
}

/* A store like the runtime database, shared between "restarts". */
function fakeStore(initial = {}) {
    const rows = new Map(Object.entries(initial));
    const writes = [];
    return {
        rows: rows,
        writes: writes,
        load: () => new Map(rows),
        save: (bmId, playerId, name) => { rows.set(playerId, name); writes.push([playerId, name]); },
    };
}

function newInstance(store) {
    const bmInstance = new Battlemetrics(SERVER_ID, 'Test Server');
    bmInstance.request = async () => null;
    bmInstance.warmSessionStarts = async () => undefined;
    bmInstance.nameStore = store;
    bmInstance.loadKnownNames();
    return bmInstance;
}

Test.describe('Battlemetrics player names across a restart', () => {
    Test.beforeEach((t) => {
        const original = Config.battlemetrics.token;
        Config.battlemetrics.token = 'test-token';
        t.after(() => { Config.battlemetrics.token = original; });
    });

    Test.it('reports a rename that happened while the bot was down (player online at startup)', async () => {
        const store = fakeStore({ '978678083': 'Little Saint James' });
        const bm = newInstance(store);

        /* First evaluation after the restart: nothing is reported in this round... */
        await bm.evaluation(serverResponse([player('978678083', 'Gaymer')]), true);
        Assert.deepStrictEqual(bm.nameChangedPlayers, []);

        /* ...the rename comes with the next one. */
        await bm.evaluation(serverResponse([player('978678083', 'Gaymer')]));
        Assert.deepStrictEqual(bm.nameChangedPlayers, [{ id: '978678083', from: 'Little Saint James', to: 'Gaymer' }]);
        Assert.strictEqual(bm.players['978678083'].nameChangeHistory[0].to, 'Gaymer');
        Assert.strictEqual(store.rows.get('978678083'), 'Gaymer');

        /* And only once. */
        await bm.evaluation(serverResponse([player('978678083', 'Gaymer')]));
        Assert.deepStrictEqual(bm.nameChangedPlayers, []);
    });

    Test.it('reports a rename of a player who logs in after the restart', async () => {
        const store = fakeStore({ '1': 'Old' });
        const bm = newInstance(store);

        await bm.evaluation(serverResponse([]), true);
        await bm.evaluation(serverResponse([player('1', 'New')]));

        Assert.deepStrictEqual(bm.nameChangedPlayers, [{ id: '1', from: 'Old', to: 'New' }]);
        Assert.deepStrictEqual(bm.newPlayers, ['1']);
    });

    Test.it('survives the next restart with the new name as baseline', async () => {
        const store = fakeStore({ '1': 'Old' });
        const first = newInstance(store);
        await first.evaluation(serverResponse([]), true);
        await first.evaluation(serverResponse([player('1', 'New')]));

        const second = newInstance(store);
        await second.evaluation(serverResponse([player('1', 'New')]), true);
        await second.evaluation(serverResponse([player('1', 'New')]));
        Assert.deepStrictEqual(second.nameChangedPlayers, []);
    });

    Test.it('writes only new players at startup, a rename when it is reported, and every login later', async () => {
        const store = fakeStore({ '1': 'Same', '2': 'Old' });
        const bm = newInstance(store);

        await bm.evaluation(serverResponse([player('1', 'Same'), player('2', 'New'), player('3', 'Fresh')]), true);
        Assert.deepStrictEqual(store.writes, [['3', 'Fresh']]);

        store.writes.length = 0;
        await bm.evaluation(serverResponse([player('1', 'Same'), player('2', 'New'), player('3', 'Fresh')]));
        Assert.deepStrictEqual(store.writes, [['2', 'New']], 'the rename is stored when it is reported');

        store.writes.length = 0;
        await bm.evaluation(serverResponse([player('1', 'Same'), player('2', 'New'), player('3', 'Fresh')]));
        Assert.deepStrictEqual(store.writes, [], 'no writes while nothing changes');

        await bm.evaluation(serverResponse([player('2', 'New'), player('3', 'Fresh')]));  /* 1 logs out */
        await bm.evaluation(serverResponse([player('1', 'Same'), player('2', 'New'), player('3', 'Fresh')]));
        Assert.deepStrictEqual(store.writes, [['1', 'Same']], 'a login refreshes the row');
    });

    Test.it('finds a startup rename again when the bot restarts before reporting it', async () => {
        const store = fakeStore({ '1': 'Old' });
        const first = newInstance(store);
        await first.evaluation(serverResponse([player('1', 'New')]), true);
        /* Restart before the next evaluation (two deploys in a row). */

        const second = newInstance(store);
        await second.evaluation(serverResponse([player('1', 'New')]), true);
        await second.evaluation(serverResponse([player('1', 'New')]));
        Assert.deepStrictEqual(second.nameChangedPlayers, [{ id: '1', from: 'Old', to: 'New' }]);
    });

    Test.it('still reports a rename seen while the bot runs, and stores it', async () => {
        const store = fakeStore();
        const bm = newInstance(store);

        await bm.evaluation(serverResponse([player('1', 'A')]), true);
        await bm.evaluation(serverResponse([player('1', 'B')]));

        Assert.deepStrictEqual(bm.nameChangedPlayers, [{ id: '1', from: 'A', to: 'B' }]);
        Assert.strictEqual(store.rows.get('1'), 'B');
    });

    Test.it('keeps working in memory when the store could not be loaded', async () => {
        const bm = newInstance({ load: () => null, save: () => { throw new Error('must not be called'); } });

        await bm.evaluation(serverResponse([player('1', 'A')]), true);
        await bm.evaluation(serverResponse([player('1', 'B')]));

        Assert.deepStrictEqual(bm.nameChangedPlayers, [{ id: '1', from: 'A', to: 'B' }]);
    });
});
