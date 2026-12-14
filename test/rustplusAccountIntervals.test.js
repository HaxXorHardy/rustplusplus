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

const Assert = require('node:assert');
const Test = require('node:test');

/* Every test file runs in its own process, so the config is read with exactly this environment. */
process.env.RPP_RUSTPLUS_HISTORY_INTERVAL = '30000';
delete process.env.RPP_RUSTPLUS_SYNCDATA_INTERVAL;

const originalWarn = console.warn;
const warnings = [];
console.warn = (text) => warnings.push(text);
const Config = require('../config');
console.warn = originalWarn;

Test.describe('Rust+ account read intervals', () => {
    /* Reading the history every 30 s was followed by a Facepunch restriction of the account (2026-12-14). */
    Test.it('refuses a history interval below one minute and uses the 2 minute default of the official app', () => {
        Assert.strictEqual(Config.general.rustplusHistoryIntervalMs, 2 * 60 * 1000);
        Assert.ok(warnings.some((text) => /RPP_RUSTPLUS_HISTORY_INTERVAL="30000" is not an integer >= 60000/.test(text)));
    });

    Test.it('reads the account state every 30 minutes by default', () => {
        Assert.strictEqual(Config.general.rustplusSyncDataIntervalMs, 30 * 60 * 1000);
    });
});
