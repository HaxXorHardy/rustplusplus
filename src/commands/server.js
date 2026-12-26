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
    /server: manage the servers of the Battlemetrics-only mode (RPP_RUSTPLUS_ENABLED=false). Without the Rust+ pairing
    a server is added by its Battlemetrics ID; the entry and its Discord message are created from Battlemetrics data.
*/

const Builder = require('@discordjs/builders');

const Battlemetrics = require('../structures/Battlemetrics.js');
const BattlemetricsInformationHandler = require('../handlers/battlemetricsInformationHandler.js');
const BattlemetricsServer = require('../util/battlemetricsServer.js');
const Config = require('../../config');
const Constants = require('../util/constants.js');
const DiscordEmbeds = require('../discordTools/discordEmbeds.js');
const DiscordMessages = require('../discordTools/discordMessages.js');
const DiscordTools = require('../discordTools/discordTools.js');
const RustPlusMode = require('../util/rustplusMode.js');
const RustPlusSync = require('../util/rustplusSync.js');

async function getBattlemetricsInstance(client, battlemetricsId) {
    if (client.battlemetricsInstances[battlemetricsId] &&
        client.battlemetricsInstances[battlemetricsId].lastUpdateSuccessful) {
        return client.battlemetricsInstances[battlemetricsId];
    }

    const bmInstance = new Battlemetrics(battlemetricsId);
    await bmInstance.setup();
    if (!bmInstance.lastUpdateSuccessful) return null;

    client.battlemetricsInstances[battlemetricsId] = bmInstance;
    return bmInstance;
}

async function addServer(client, interaction, guildId, verifyId) {
    const battlemetricsId = (interaction.options.getString('battlemetricsid') || '').trim();

    if (!Config.battlemetrics.enabled) {
        const str = client.intlGet(guildId, 'battlemetricsDisabled');
        await client.interactionEditReply(interaction, DiscordEmbeds.getActionInfoEmbed(1, str));
        return;
    }

    if (!/^\d+$/.test(battlemetricsId)) {
        const str = client.intlGet(guildId, 'invalidBattlemetricsId');
        await client.interactionEditReply(interaction, DiscordEmbeds.getActionInfoEmbed(1, str));
        return;
    }

    const instance = client.getInstance(guildId);
    const existing = BattlemetricsServer.findByBattlemetricsId(instance, battlemetricsId);
    if (existing !== null) {
        const str = client.intlGet(guildId, 'serverAlreadyExists', { battlemetricsId: battlemetricsId });
        await client.interactionEditReply(interaction, DiscordEmbeds.getActionInfoEmbed(1, str));
        return;
    }

    const bmInstance = await getBattlemetricsInstance(client, battlemetricsId);
    if (!bmInstance) {
        const str = client.intlGet(guildId, 'battlemetricsInstanceCouldNotBeFound', { id: battlemetricsId });
        await client.interactionEditReply(interaction, DiscordEmbeds.getActionInfoEmbed(1, str));
        return;
    }

    const serverId = BattlemetricsServer.serverIdFor(battlemetricsId);
    const entry = BattlemetricsServer.createEntry(bmInstance);
    instance.serverList[serverId] = entry;
    RustPlusSync.ensureServerListLiteEntry(instance, serverId, entry);

    let activated = false;
    if (instance.activeServer === null || !instance.serverList[instance.activeServer]) {
        instance.activeServer = serverId;
        activated = true;
    }
    client.setInstance(guildId, instance);

    await DiscordMessages.sendServerMessage(guildId, serverId);
    if (RustPlusMode.isDisabled()) {
        await BattlemetricsInformationHandler.refresh(client, guildId);
    }

    const str = client.intlGet(guildId, 'serverAdded', {
        server: entry.title,
        battlemetricsId: battlemetricsId,
        state: activated ? client.intlGet(guildId, 'serverActivated') : ''
    });
    await client.interactionEditReply(interaction, DiscordEmbeds.getActionInfoEmbed(0, str));
    client.log(client.intlGet(null, 'infoCap'), `Server ${entry.title} was added from Battlemetrics ${battlemetricsId}.`);
    client.log(client.intlGet(null, 'infoCap'), client.intlGet(null, 'slashCommandValueChange', {
        id: `${verifyId}`,
        value: `add, ${battlemetricsId}`
    }));
}

async function removeServer(client, interaction, guildId, verifyId) {
    const battlemetricsId = (interaction.options.getString('battlemetricsid') || '').trim();
    const instance = client.getInstance(guildId);
    const existing = BattlemetricsServer.findByBattlemetricsId(instance, battlemetricsId);

    if (existing === null) {
        const str = client.intlGet(guildId, 'battlemetricsInstanceCouldNotBeFound', { id: battlemetricsId });
        await client.interactionEditReply(interaction, DiscordEmbeds.getActionInfoEmbed(1, str));
        return;
    }

    const { serverId, server } = existing;
    if (server.messageId) {
        await DiscordTools.deleteMessageById(guildId, instance.channelId.servers, server.messageId);
    }

    delete instance.serverList[serverId];
    if (instance.serverListLite) delete instance.serverListLite[serverId];
    if (instance.activeServer === serverId) {
        const remaining = Object.keys(instance.serverList);
        instance.activeServer = remaining.length !== 0 ? remaining[0] : null;
    }
    client.setInstance(guildId, instance);

    if (RustPlusMode.isDisabled()) {
        await BattlemetricsInformationHandler.refresh(client, guildId);
    }

    const str = client.intlGet(guildId, 'serverRemoved', { server: server.title });
    await client.interactionEditReply(interaction, DiscordEmbeds.getActionInfoEmbed(0, str));
    client.log(client.intlGet(null, 'infoCap'), client.intlGet(null, 'slashCommandValueChange', {
        id: `${verifyId}`,
        value: `remove, ${battlemetricsId}`
    }));
}

async function listServers(client, interaction, guildId, verifyId) {
    const instance = client.getInstance(guildId);
    const lines = [];
    for (const [serverId, server] of Object.entries(instance.serverList || {})) {
        if (!server) continue;
        const active = instance.activeServer === serverId ? ' (active)' : '';
        lines.push(`- **${server.title}**${active} - Battlemetrics: \`${server.battlemetricsId ?? '-'}\``);
    }

    const description = lines.length !== 0 ? lines.join('\n') : client.intlGet(guildId, 'serverListEmpty');
    await client.interactionEditReply(interaction, {
        embeds: [DiscordEmbeds.getEmbed({
            title: client.intlGet(guildId, 'commandsServerListDesc'),
            color: Constants.COLOR_DEFAULT,
            description: description.slice(0, 4000)
        })],
        ephemeral: true
    });

    client.log(client.intlGet(null, 'infoCap'), client.intlGet(null, 'slashCommandValueChange', {
        id: `${verifyId}`,
        value: 'list'
    }));
}

module.exports = {
    name: 'server',

    getSlashCommandDefinition(client, guildId) {
        return new Builder.SlashCommandBuilder()
            .setName('server')
            .setDescription(client.intlGet(guildId, 'commandsServerDesc'))
            .addSubcommand(subcommand => subcommand
                .setName('add')
                .setDescription(client.intlGet(guildId, 'commandsServerAddDesc'))
                .addStringOption(option => option
                    .setName('battlemetricsid')
                    .setDescription(client.intlGet(guildId, 'commandsServerAddIdDesc'))
                    .setRequired(true)))
            .addSubcommand(subcommand => subcommand
                .setName('remove')
                .setDescription(client.intlGet(guildId, 'commandsServerRemovedDesc'))
                .addStringOption(option => option
                    .setName('battlemetricsid')
                    .setDescription(client.intlGet(guildId, 'commandsServerRemoveIdDesc'))
                    .setRequired(true)))
            .addSubcommand(subcommand => subcommand
                .setName('list')
                .setDescription(client.intlGet(guildId, 'commandsServerListDesc')));
    },

    async execute(client, interaction) {
        const verifyId = Math.floor(100000 + Math.random() * 900000);
        client.logInteraction(interaction, verifyId, 'slashCommand');

        if (!await client.validatePermissions(interaction)) return;
        if (!await client.requireAdminPrivileges(interaction)) return;
        await interaction.deferReply({ ephemeral: true });

        const guildId = interaction.guildId;
        switch (interaction.options.getSubcommand()) {
            case 'add': {
                await addServer(client, interaction, guildId, verifyId);
            } break;
            case 'remove': {
                await removeServer(client, interaction, guildId, verifyId);
            } break;
            case 'list': {
                await listServers(client, interaction, guildId, verifyId);
            } break;
            default: break;
        }
    },
};
