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
    /team: configure the manual team of the active server (Battlemetrics-only mode). Members are added by their in-game
    name and/or their Battlemetrics player id and are shown with their Battlemetrics status in the information channel.
*/

const Builder = require('@discordjs/builders');

const BattlemetricsInformationHandler = require('../handlers/battlemetricsInformationHandler.js');
const Constants = require('../util/constants.js');
const DiscordEmbeds = require('../discordTools/discordEmbeds.js');
const ManualTeam = require('../util/manualTeam.js');
const RustPlusMode = require('../util/rustplusMode.js');
const Timer = require('../util/timer.js');

function activeTeamContext(client, guildId) {
    const instance = client.getInstance(guildId);
    const serverId = instance ? instance.activeServer : null;
    const server = (serverId !== null && serverId !== undefined) ? instance.serverList[serverId] : null;
    if (!server) return null;

    const bmId = (server.battlemetricsId !== null && server.battlemetricsId !== undefined) ?
        server.battlemetricsId : null;
    const bmInstance = (bmId !== null) ? client.battlemetricsInstances[bmId] : null;
    return { instance: instance, serverId: serverId, server: server, bmId: bmId, bmInstance: bmInstance };
}

async function resolvePlayerName(client, bmInstance, playerId) {
    if (bmInstance.players && bmInstance.players[playerId] && bmInstance.players[playerId].name) {
        return bmInstance.players[playerId].name;
    }

    const data = await bmInstance.request(bmInstance.GET_PLAYER_API_CALL(playerId));
    const name = data && data.data && data.data.attributes ? data.data.attributes.name : null;
    return typeof name === 'string' && name.trim() !== '' ? name : null;
}

async function addMember(client, interaction, guildId, verifyId) {
    const ctx = activeTeamContext(client, guildId);
    if (!ctx) {
        const str = client.intlGet(guildId, 'manualTeamNoActiveServer');
        await client.interactionEditReply(interaction, DiscordEmbeds.getActionInfoEmbed(1, str));
        return;
    }

    const name = (interaction.options.getString('name') || '').trim();
    const playerIdRaw = (interaction.options.getString('playerid') || '').trim();
    if (name === '' && playerIdRaw === '') {
        const str = client.intlGet(guildId, 'manualTeamNameOrPlayerIdMissing');
        await client.interactionEditReply(interaction, DiscordEmbeds.getActionInfoEmbed(1, str));
        return;
    }

    let playerId = null;
    if (playerIdRaw !== '') {
        playerId = ManualTeam.normalizePlayerId(playerIdRaw);
        if (playerId === null) {
            const str = client.intlGet(guildId, 'invalidBattlemetricsId');
            await client.interactionEditReply(interaction, DiscordEmbeds.getActionInfoEmbed(1, str));
            return;
        }
    }

    if (!ctx.bmInstance) {
        const str = client.intlGet(guildId, 'battlemetricsInstanceCouldNotBeFound', {
            id: ctx.bmId !== null ? ctx.bmId : ctx.server.title
        });
        await client.interactionEditReply(interaction, DiscordEmbeds.getActionInfoEmbed(1, str));
        return;
    }

    /* Only an id was given: resolve the current name from Battlemetrics. */
    let resolvedName = name;
    if (playerId !== null && resolvedName === '') {
        resolvedName = await resolvePlayerName(client, ctx.bmInstance, playerId) || '';
        if (resolvedName === '') {
            const str = client.intlGet(guildId, 'battlemetricsPlayerNotFound', { id: playerId });
            await client.interactionEditReply(interaction, DiscordEmbeds.getActionInfoEmbed(1, str));
            return;
        }
    }

    const result = ManualTeam.addMember(ctx.server, ctx.bmInstance, { name: resolvedName, playerId: playerId });
    if (!result.ok) {
        const key = result.reason === 'exists' ? 'manualTeamExists' : 'manualTeamNameOrPlayerIdMissing';
        const str = client.intlGet(guildId, key, { name: resolvedName, id: playerId });
        await client.interactionEditReply(interaction, DiscordEmbeds.getActionInfoEmbed(1, str));
        return;
    }

    client.setInstance(guildId, ctx.instance);
    if (RustPlusMode.isDisabled()) await BattlemetricsInformationHandler.refresh(client, guildId);

    const member = result.member;
    const playerIdPart = member.playerId ? ` (BM ${member.playerId})` : '';
    const str = client.intlGet(guildId, 'manualTeamAdded', { name: member.name, playerId: playerIdPart });
    await client.interactionEditReply(interaction, DiscordEmbeds.getActionInfoEmbed(0, str));
    client.log(client.intlGet(null, 'infoCap'), client.intlGet(null, 'slashCommandValueChange', {
        id: `${verifyId}`,
        value: `add, ${member.name}, ${member.playerId ?? '-'}`
    }));
}

async function removeMember(client, interaction, guildId, verifyId) {
    const ctx = activeTeamContext(client, guildId);
    if (!ctx) {
        const str = client.intlGet(guildId, 'manualTeamNoActiveServer');
        await client.interactionEditReply(interaction, DiscordEmbeds.getActionInfoEmbed(1, str));
        return;
    }

    const name = (interaction.options.getString('name') || '').trim();
    const playerIdRaw = (interaction.options.getString('playerid') || '').trim();
    if (name === '' && playerIdRaw === '') {
        const str = client.intlGet(guildId, 'manualTeamNameOrPlayerIdMissing');
        await client.interactionEditReply(interaction, DiscordEmbeds.getActionInfoEmbed(1, str));
        return;
    }

    let playerId = null;
    if (playerIdRaw !== '') {
        playerId = ManualTeam.normalizePlayerId(playerIdRaw);
        if (playerId === null) {
            const str = client.intlGet(guildId, 'invalidBattlemetricsId');
            await client.interactionEditReply(interaction, DiscordEmbeds.getActionInfoEmbed(1, str));
            return;
        }
    }

    const removed = ManualTeam.removeMember(ctx.server, { name: name, playerId: playerId });
    if (!removed) {
        const str = client.intlGet(guildId, 'manualTeamMemberNotFound');
        await client.interactionEditReply(interaction, DiscordEmbeds.getActionInfoEmbed(1, str));
        return;
    }

    client.setInstance(guildId, ctx.instance);
    if (RustPlusMode.isDisabled()) await BattlemetricsInformationHandler.refresh(client, guildId);

    const str = client.intlGet(guildId, 'manualTeamRemoved', { name: removed.name });
    await client.interactionEditReply(interaction, DiscordEmbeds.getActionInfoEmbed(0, str));
    client.log(client.intlGet(null, 'infoCap'), client.intlGet(null, 'slashCommandValueChange', {
        id: `${verifyId}`,
        value: `remove, ${removed.name}, ${removed.playerId ?? '-'}`
    }));
}

async function listTeam(client, interaction, guildId, verifyId) {
    const ctx = activeTeamContext(client, guildId);
    if (!ctx) {
        const str = client.intlGet(guildId, 'manualTeamNoActiveServer');
        await client.interactionEditReply(interaction, DiscordEmbeds.getActionInfoEmbed(1, str));
        return;
    }

    const members = ManualTeam.getMembers(ctx.server);
    const lines = members.map((member) => {
        const resolved = ManualTeam.resolveMember(ctx.bmInstance, member);
        const idPart = resolved && resolved.playerId !== null ? ` (BM ${resolved.playerId})` : '';
        let status = client.intlGet(guildId, 'manualTeamMemberNotFound');
        if (resolved && resolved.found && ctx.bmInstance) {
            const online = resolved.player.status === true;
            const time = online ? ctx.bmInstance.getOnlineTime(resolved.playerId) :
                ctx.bmInstance.getOfflineTime(resolved.playerId);
            let playtime = ctx.bmInstance.getCachedRustTimePlayed(resolved.playerId);
            if (typeof playtime !== 'number') playtime = ctx.bmInstance.getCachedTimePlayed(resolved.playerId);
            const playtimePart = typeof playtime === 'number' ? `, ${Timer.secondsToCompactHours(playtime)}` : '';
            status = `${online ? 'online' : 'offline'}${time !== null ? ` [${time[1]}]` : ''}${playtimePart}`;
        }
        return `- **${resolved ? resolved.name : member.name}**${idPart}: ${status}`;
    });

    const description = lines.length !== 0 ? lines.join('\n') : client.intlGet(guildId, 'manualTeamEmpty');
    await client.interactionEditReply(interaction, {
        embeds: [DiscordEmbeds.getEmbed({
            title: client.intlGet(guildId, 'manualTeamListTitle'),
            color: Constants.COLOR_DEFAULT,
            description: description.slice(0, 4000),
            footer: { text: ctx.bmInstance && ctx.bmInstance.server_name ? ctx.bmInstance.server_name : ctx.server.title }
        })],
        ephemeral: true
    });

    client.log(client.intlGet(null, 'infoCap'), client.intlGet(null, 'slashCommandValueChange', {
        id: `${verifyId}`,
        value: 'list'
    }));
}

module.exports = {
    name: 'team',

    getSlashCommandDefinition(client, guildId) {
        return new Builder.SlashCommandBuilder()
            .setName('team')
            .setDescription(client.intlGet(guildId, 'commandsTeamDesc'))
            .addSubcommand(subcommand => subcommand
                .setName('add')
                .setDescription(client.intlGet(guildId, 'commandsTeamAddDesc'))
                .addStringOption(option => option
                    .setName('name')
                    .setDescription(client.intlGet(guildId, 'commandsTeamAddNameDesc'))
                    .setRequired(false))
                .addStringOption(option => option
                    .setName('playerid')
                    .setDescription(client.intlGet(guildId, 'commandsTeamAddPlayerIdDesc'))
                    .setRequired(false)))
            .addSubcommand(subcommand => subcommand
                .setName('remove')
                .setDescription(client.intlGet(guildId, 'commandsTeamRemoveDesc'))
                .addStringOption(option => option
                    .setName('name')
                    .setDescription(client.intlGet(guildId, 'commandsTeamRemoveNameDesc'))
                    .setRequired(false))
                .addStringOption(option => option
                    .setName('playerid')
                    .setDescription(client.intlGet(guildId, 'commandsTeamRemovePlayerIdDesc'))
                    .setRequired(false)))
            .addSubcommand(subcommand => subcommand
                .setName('list')
                .setDescription(client.intlGet(guildId, 'commandsTeamListDesc')));
    },

    async execute(client, interaction) {
        const verifyId = Math.floor(100000 + Math.random() * 900000);
        client.logInteraction(interaction, verifyId, 'slashCommand');

        if (!await client.validatePermissions(interaction)) return;
        if (interaction.options.getSubcommand() !== 'list' &&
            !await client.requireAdminPrivileges(interaction)) return;
        await interaction.deferReply({ ephemeral: true });

        const guildId = interaction.guildId;
        switch (interaction.options.getSubcommand()) {
            case 'add': {
                await addMember(client, interaction, guildId, verifyId);
            } break;
            case 'remove': {
                await removeMember(client, interaction, guildId, verifyId);
            } break;
            case 'list': {
                await listTeam(client, interaction, guildId, verifyId);
            } break;
            default: break;
        }
    },
};
