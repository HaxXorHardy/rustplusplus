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

const Battlemetrics = require('../src/structures/Battlemetrics.js');
const BattlemetricsInformationHandler = require('../src/handlers/battlemetricsInformationHandler.js');
const BattlemetricsServer = require('../src/util/battlemetricsServer.js');
const Client = require('../src/structures/clientRegistry.js');
const Config = require('../config');
const CredentialsCommand = require('../src/commands/credentials.js');
const DiscordEmbeds = require('../src/discordTools/discordEmbeds.js');
const DiscordMessages = require('../src/discordTools/discordMessages.js');
const ManualTeam = require('../src/util/manualTeam.js');
const RustPlus = require('../src/structures/RustPlus.js');
const RustPlusMode = require('../src/util/rustplusMode.js');
const ServerCommand = require('../src/commands/server.js');
const TeamCommand = require('../src/commands/team.js');
const TokenRecovery = require('../src/util/tokenRecovery.js');
const en = require('../src/languages/en.json');

const GUILD_ID = '100000000000000099';
const BM_ID = '31619741';
const SERVER_ID = `battlemetrics-${BM_ID}`;

function patch(t, object, key, value) {
    const original = object[key];
    object[key] = value;
    t.after(() => { object[key] = original; });
}

function setRustPlusEnabled(t, enabled) {
    const original = Config.rustplus.enabled;
    Config.rustplus.enabled = enabled;
    t.after(() => { Config.rustplus.enabled = original; });
}

function fakeBmInstance(overrides = {}) {
    const bm = {
        id: BM_ID,
        server_name: 'Battlemetrics Server',
        server_ip: '1.2.3.4',
        server_port: 28015,
        server_address: '1.2.3.4:28015',
        server_players: 12,
        server_maxPlayers: 100,
        server_status: true,
        server_map: 'Procedural Map',
        server_rust_world_size: 3000,
        server_rust_world_seed: 12345,
        server_rust_queued_players: 2,
        server_rust_last_wipe: '2026-12-03T19:00:00.000Z',
        server_rust_description: 'A test server',
        server_rust_headerimage: 'https://example.test/header.png',
        server_rust_url: 'https://example.test',
        streamerMode: false,
        lastUpdateSuccessful: true,
        players: {
            '111': { id: '111', name: 'Alice', status: true, logoutDate: null, onlineSince: null },
            '222': { id: '222', name: 'Bob', status: false, logoutDate: new Date().toISOString() },
        },
        onlinePlayers: ['111'],
        offlinePlayers: ['222'],
        getOnlinePlayerIdsOrderedByTime: () => ['111'],
        getOnlineTime: () => [60, '00:01'],
        getOfflineTime: () => [120, '00:02'],
        getCachedRustTimePlayed: () => 7200,
        getCachedTimePlayed: () => 7200,
        getPlayerIdByName: function (name) {
            for (const [id, player] of Object.entries(this.players)) {
                if (player.name === name) return id;
            }
            return null;
        },
        request: async () => ({ data: { attributes: { name: 'Carol' } } }),
        ...overrides,
    };
    return bm;
}

function fakeClient(instance, bms = {}) {
    return {
        logs: [],
        instances: { [GUILD_ID]: instance },
        battlemetricsInstances: bms,
        getInstance: () => instance,
        setInstance: () => undefined,
        intlGet: (guildId, key, variables) => {
            let text = en[key] || key;
            if (variables) {
                for (const [name, value] of Object.entries(variables)) {
                    text = text.replace(new RegExp(`\\{${name}\\}`, 'g'), `${value}`);
                }
            }
            return text;
        },
        log: function (cap, text) { this.logs.push(text); },
    };
}

Test.describe('Rust+ API setting (RPP_RUSTPLUS_ENABLED)', () => {
    Test.it('is a boolean configuration value and drives RustPlusMode', (t) => {
        Assert.strictEqual(typeof Config.rustplus.enabled, 'boolean');
        setRustPlusEnabled(t, false);
        Assert.strictEqual(RustPlusMode.isDisabled(), true);
        Config.rustplus.enabled = true;
        Assert.strictEqual(RustPlusMode.isEnabled(), true);
    });

    Test.it('blocks the Rust+ connection and build entry points while disabled', (t) => {
        setRustPlusEnabled(t, false);
        const fake = { rustplusEnabled: false, isDeleted: false };
        Assert.strictEqual(RustPlus.prototype.connect.call(fake), undefined);
        Assert.strictEqual(RustPlus.prototype.build.call(fake), undefined);
    });

    Test.it('does not start token recovery while disabled', async (t) => {
        setRustPlusEnabled(t, false);
        await Assert.doesNotReject(TokenRecovery.start({}));
        TokenRecovery.stop();
    });

    Test.it('refuses /credentials login while disabled without starting a login flow', async (t) => {
        setRustPlusEnabled(t, false);
        const replies = [];
        const client = {
            validatePermissions: async () => true,
            logInteraction: () => undefined,
            log: () => undefined,
            intlGet: (guildId, key) => en[key] || key,
            interactionReply: async (interaction, content) => replies.push(content),
        };
        const interaction = {
            guildId: GUILD_ID,
            options: { getSubcommand: () => 'login' },
            reply: async (content) => replies.push(content),
        };

        await CredentialsCommand.execute(client, interaction);

        Assert.strictEqual(replies.length, 1);
        Assert.ok(replies[0].embeds[0].toJSON().description.includes('RPP_RUSTPLUS_ENABLED=false'));
    });
});

Test.describe('manual team and Battlemetrics-only servers', () => {
    Test.it('adds a member by name, resolves the Battlemetrics id and removes by id', () => {
        const bm = fakeBmInstance();
        const server = { manualTeam: [] };

        const byName = ManualTeam.addMember(server, bm, { name: 'Alice' });
        Assert.strictEqual(byName.ok, true);
        Assert.strictEqual(byName.member.playerId, '111');

        const byId = ManualTeam.addMember(server, bm, { playerId: '222' });
        Assert.strictEqual(byId.ok, true);
        Assert.strictEqual(byId.member.name, 'Bob');

        const duplicate = ManualTeam.addMember(server, bm, { name: 'alice' });
        Assert.strictEqual(duplicate.ok, false);
        Assert.strictEqual(duplicate.reason, 'exists');

        const removed = ManualTeam.removeMember(server, { playerId: '111' });
        Assert.strictEqual(removed.name, 'Alice');
        Assert.strictEqual(server.manualTeam.length, 1);
    });

    Test.it('creates a server entry from Battlemetrics data', () => {
        const bm = fakeBmInstance();
        const entry = BattlemetricsServer.createEntry(bm);

        Assert.strictEqual(entry.title, 'Battlemetrics Server');
        Assert.strictEqual(entry.battlemetricsId, BM_ID);
        Assert.strictEqual(entry.connect, 'connect 1.2.3.4:28015');
        Assert.strictEqual(entry.guid, null);
        Assert.deepStrictEqual(entry.manualTeam, []);
    });

    Test.it('builds the connect command from ip and game port when Battlemetrics has no address', () => {
        const bm = fakeBmInstance({ server_address: null, server_port: 28015, server_portQuery: 28016 });
        const entry = BattlemetricsServer.createEntry(bm);

        Assert.strictEqual(entry.connect, 'connect 1.2.3.4:28015');
    });

    Test.it('normalizes the string server status of the Battlemetrics API', () => {
        const bm = new Battlemetrics(BM_ID);
        bm.update({
            data: { id: BM_ID, attributes: { name: 'Server', status: 'online', details: {} } },
            included: [],
        });
        Assert.strictEqual(bm.server_status, true);

        bm.update({
            data: { id: BM_ID, attributes: { name: 'Server', status: 'offline', details: {} } },
            included: [],
        });
        Assert.strictEqual(bm.server_status, false);

        Assert.strictEqual(Battlemetrics.normalizeServerStatus(true), true);
        Assert.strictEqual(Battlemetrics.normalizeServerStatus('ONLINE'), true);
        Assert.strictEqual(Battlemetrics.normalizeServerStatus('offline'), false);
    });

    Test.it('shows online status and connect of a server without a Battlemetrics address', (t) => {
        const bm = fakeBmInstance({ server_address: null });
        const entry = BattlemetricsServer.createEntry(bm);
        const instance = { activeServer: SERVER_ID, serverList: { [SERVER_ID]: entry } };
        const client = fakeClient(instance, { [BM_ID]: bm });
        Client.client = client;
        t.after(() => { Client.client = null; });

        const overview = DiscordEmbeds.getUpdateServerInformationEmbed({
            guildId: GUILD_ID, serverId: SERVER_ID
        }).toJSON();
        const connectField = overview.fields.find((field) => field.name === en.connect);
        const statusField = overview.fields.find((field) => field.name === en.serverStatus);
        Assert.ok(connectField, 'the connect field is present');
        Assert.ok(connectField.value.includes('connect 1.2.3.4:28015'));
        Assert.ok(statusField.value.includes(en.online));
    });

    Test.it('builds an overview from Battlemetrics data only', (t) => {
        const bm = fakeBmInstance();
        const server = BattlemetricsServer.createEntry(bm);
        const instance = { activeServer: SERVER_ID, serverList: { [SERVER_ID]: server } };
        const client = fakeClient(instance, { [BM_ID]: bm });
        Client.client = client;
        t.after(() => { Client.client = null; });

        const embed = DiscordEmbeds.getUpdateServerInformationEmbed({ guildId: GUILD_ID, serverId: SERVER_ID })
            .toJSON();
        const fieldNames = embed.fields.map((field) => field.name);

        Assert.strictEqual(embed.title, en.serverInfo);
        Assert.ok(fieldNames.includes(en.name));
        Assert.ok(fieldNames.includes(en.players));
        Assert.ok(fieldNames.includes(en.serverStatus));
        Assert.ok(fieldNames.includes(en.wipe));
        Assert.ok(!fieldNames.includes(en.time));
        Assert.ok(!fieldNames.includes(en.forcedWipe));
        Assert.ok(embed.fields.find((field) => field.name === en.players).value.includes('12/100'));
    });

    Test.it('shows manual team members with Battlemetrics status and link', (t) => {
        const bm = fakeBmInstance();
        bm.players['111'].positiveMatch = false;
        const server = BattlemetricsServer.createEntry(bm);
        server.manualTeam = [{ name: 'Alice', playerId: '111' }, { name: 'Ghost', playerId: null }];
        const instance = { activeServer: SERVER_ID, serverList: { [SERVER_ID]: server } };
        const client = fakeClient(instance, { [BM_ID]: bm });
        Client.client = client;
        t.after(() => { Client.client = null; });

        const embed = DiscordEmbeds.getUpdateTeamInformationEmbed({ guildId: GUILD_ID, serverId: SERVER_ID })
            .toJSON();
        const values = embed.fields.map((field) => field.value).join('\n');

        Assert.strictEqual(embed.title, en.teamMemberInfo);
        Assert.ok(values.includes('Alice~'));
        Assert.ok(values.includes('https://www.battlemetrics.com/players/111'));
        Assert.ok(values.includes('Ghost'));
        Assert.strictEqual(embed.description, en.battlemetricsNameMatchedLegend);
    });

    Test.it('shortens long Battlemetrics server descriptions for Discord', (t) => {
        const longDescription = `${'A very long server description line. '.repeat(30)}End.`;
        const bm = fakeBmInstance({ server_rust_description: longDescription });
        const entry = BattlemetricsServer.createEntry(bm);
        const instance = { activeServer: SERVER_ID, serverList: { [SERVER_ID]: entry } };
        const client = fakeClient(instance, { [BM_ID]: bm });
        Client.client = client;
        t.after(() => { Client.client = null; });

        const overview = DiscordEmbeds.getUpdateServerInformationEmbed({
            guildId: GUILD_ID, serverId: SERVER_ID
        }).toJSON();
        Assert.ok(overview.description.length <= 301);
        Assert.ok(overview.description.endsWith('…'));
    });

    Test.it('marks name-matched players in the Battlemetrics online players message', (t) => {
        const bm = fakeBmInstance();
        bm.players['111'].positiveMatch = false;
        const instance = {
            activeServer: SERVER_ID,
            serverList: { [SERVER_ID]: BattlemetricsServer.createEntry(bm) },
            generalSettings: { displayInformationBattlemetricsAllOnlinePlayers: true },
        };
        const client = fakeClient(instance, { [BM_ID]: bm });
        Client.client = client;
        t.after(() => { Client.client = null; });

        const embed = DiscordEmbeds.getUpdateBattlemetricsOnlinePlayersInformationEmbed(
            { guildId: GUILD_ID, serverId: SERVER_ID }, BM_ID).toJSON();
        const values = embed.fields.map((field) => field.value).join('\n');

        Assert.ok(values.includes('Alice~'));
        Assert.ok(embed.footer.text.includes(en.battlemetricsNameMatchedLegend));
    });

    Test.it('updates only Battlemetrics sections and removes Rust+ only information messages', async (t) => {
        setRustPlusEnabled(t, false);
        const bm = fakeBmInstance();
        const server = BattlemetricsServer.createEntry(bm);
        server.manualTeam = [{ name: 'Alice', playerId: '111' }];
        const instance = {
            activeServer: SERVER_ID,
            serverList: { [SERVER_ID]: server },
            trackers: {},
            generalSettings: { displayInformationBattlemetricsAllOnlinePlayers: false },
        };
        const client = fakeClient(instance, { [BM_ID]: bm });

        const calls = [];
        patch(t, DiscordMessages, 'deleteInformationMessage', async (guildId, type) => calls.push(`delete:${type}`));
        patch(t, DiscordMessages, 'sendUpdateServerInformationMessage', async () => calls.push('server'));
        patch(t, DiscordMessages, 'sendUpdateTeamInformationMessage', async () => calls.push('team'));
        patch(t, DiscordMessages, 'sendUpdateBattlemetricsOnlinePlayersInformationMessage',
            async () => calls.push('players'));
        patch(t, DiscordMessages, 'sendServerMessage', async () => calls.push('serverMessage'));
        patch(t, DiscordMessages, 'ensureInformationMessageOrder', async () => calls.push('order'));

        await BattlemetricsInformationHandler.updateGuild(client, GUILD_ID);

        Assert.ok(calls.includes('delete:map'));
        Assert.ok(calls.includes('delete:monument'));
        Assert.ok(calls.includes('delete:event'));
        Assert.ok(calls.includes('server'));
        Assert.ok(calls.includes('team'));
        Assert.ok(!calls.includes('players'));
        Assert.ok(calls.includes('order'));
    });

    Test.it('defines the /server and /team slash commands', () => {
        const client = { intlGet: (guildId, key) => en[key] || key };
        const serverDef = ServerCommand.getSlashCommandDefinition(client, GUILD_ID).toJSON();
        const teamDef = TeamCommand.getSlashCommandDefinition(client, GUILD_ID).toJSON();

        Assert.strictEqual(serverDef.name, 'server');
        Assert.deepStrictEqual(serverDef.options.map((option) => option.name), ['add', 'remove', 'list']);
        Assert.strictEqual(teamDef.name, 'team');
        Assert.deepStrictEqual(teamDef.options.map((option) => option.name), ['add', 'remove', 'list']);
        const addOptions = teamDef.options[0].options.map((option) => option.name);
        Assert.deepStrictEqual(addOptions, ['name', 'playerid']);
    });
});
