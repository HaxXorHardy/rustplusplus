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
    The poll sends each request only when it is due, with the intervals of the official Rust+ app. Polling all four
    requests every 10 s around the clock was followed by a Facepunch restriction of the account (2026-12-14).
*/

const Assert = require('node:assert');
const Test = require('node:test');

const PollingHandler = require('../src/handlers/pollingHandler.js');

function fakeRustplus() {
    const calls = { info: 0, mapMarkers: 0, teamInfo: 0, time: 0 };
    const rustplus = {
        guildId: 'testguild',
        isDeleted: false,
        isFirstPoll: false,
        pollCycleId: 1,
        calls: calls,
        log: () => undefined,
        getInfoAsync: async () => { calls.info += 1; return { info: {} }; },
        getMapMarkersAsync: async () => { calls.mapMarkers += 1; return { mapMarkers: {} }; },
        getTeamInfoAsync: async () => { calls.teamInfo += 1; return { teamInfo: {} }; },
        getTimeAsync: async () => { calls.time += 1; return { time: {} }; },
        isResponseValid: async (response) => !Object.prototype.hasOwnProperty.call(response, 'error'),
    };

    return rustplus;
}

Test.describe('poll request intervals', () => {
    Test.it('uses the intervals of the official app', () => {
        Assert.deepStrictEqual(PollingHandler.POLL_REQUEST_INTERVALS_MS,
            { info: 30000, mapMarkers: 30000, teamInfo: 30000, time: 67000 });
    });

    Test.it('asks only for the requests that are due and passes which answers are new', async (t) => {
        t.mock.timers.enable({ apis: ['Date'] });
        const rustplus = fakeRustplus();
        const seen = [];
        const original = PollingHandler.handlers;
        PollingHandler.handlers = async (r, c, info, markers, team, time, fresh) => { seen.push([...fresh].sort()); };

        try {
            Assert.strictEqual(await PollingHandler.poll(rustplus, {}), true);
            Assert.deepStrictEqual(rustplus.calls, { info: 1, mapMarkers: 1, teamInfo: 1, time: 1 });

            /* 10 s later nothing is due: no request, the handlers still run (raids, alarms, switch timers). */
            t.mock.timers.tick(10000);
            Assert.strictEqual(await PollingHandler.poll(rustplus, {}), null);
            Assert.deepStrictEqual(rustplus.calls, { info: 1, mapMarkers: 1, teamInfo: 1, time: 1 });
            Assert.deepStrictEqual(seen[1], []);

            /* After 30 s info, markers and team are due, the time after 67 s. */
            t.mock.timers.tick(20000);
            Assert.strictEqual(await PollingHandler.poll(rustplus, {}), true);
            Assert.deepStrictEqual(rustplus.calls, { info: 2, mapMarkers: 2, teamInfo: 2, time: 1 });
            Assert.deepStrictEqual(seen[2], ['info', 'mapMarkers', 'teamInfo']);

            t.mock.timers.tick(40000);
            await PollingHandler.poll(rustplus, {});
            Assert.deepStrictEqual(rustplus.calls, { info: 3, mapMarkers: 3, teamInfo: 3, time: 2 });
        }
        finally {
            PollingHandler.handlers = original;
        }
    });

    /* A request that got no answer is asked again in the next cycle, not after its interval. */
    Test.it('asks again for a request that failed', async () => {
        const rustplus = fakeRustplus();
        let fail = true;
        rustplus.getTeamInfoAsync = async () => { rustplus.calls.teamInfo += 1; return fail ? { error: 'x' } : { teamInfo: {} }; };
        const original = PollingHandler.handlers;
        PollingHandler.handlers = async () => undefined;

        try {
            Assert.strictEqual(await PollingHandler.poll(rustplus, {}), false);
            fail = false;
            Assert.strictEqual(await PollingHandler.poll(rustplus, {}), true);
            Assert.deepStrictEqual(rustplus.calls, { info: 1, mapMarkers: 1, teamInfo: 2, time: 1 });
        }
        finally {
            PollingHandler.handlers = original;
        }
    });

    /* A team change from a broadcast must not be undone (and announced again) by an old answer. */
    Test.it('runs the team handlers only on a new team answer', async () => {
        let teamUpdates = 0;
        const rustplus = { isDeleted: false, pollCycleId: 1, guildId: 'g', serverId: 's', log: () => undefined,
            team: { updateTeam: () => { teamUpdates += 1; } },
            time: { updateTime: () => undefined }, info: { updateInfo: () => undefined },
            mapMarkers: { updateMapMarkers: () => undefined } };
        const client = { intlGet: (g, k) => k, getInstance: () => ({ serverList: {} }) };

        await PollingHandler.handlers(rustplus, client, { info: {} }, { mapMarkers: {} }, { teamInfo: { members: [] } },
            { time: {} }, new Set(['info']));

        Assert.strictEqual(teamUpdates, 0);
    });
});
