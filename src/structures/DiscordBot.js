/*
    Copyright (C) 2022 Alexander Emanuelsson (alexemanuelol)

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

const FormatJS = require('@formatjs/intl');
const Discord = require('discord.js');
const Fs = require('fs');
const Path = require('path');

const Battlemetrics = require('../structures/Battlemetrics');
const Cctv = require('./Cctv');
const Config = require('../../config');
const DiscordEmbeds = require('../discordTools/discordEmbeds.js');
const DiscordTools = require('../discordTools/discordTools');
const LoadCommandModules = require('../discordTools/loadCommandModules.js');
const RegisterSlashCommands = require('../discordTools/RegisterSlashCommands.js');
const SetupGuildCategory = require('../discordTools/SetupGuildCategory.js');
const SetupGuildChannels = require('../discordTools/SetupGuildChannels.js');
const SetupSettingsMenu = require('../discordTools/SetupSettingsMenu.js');
const BotStatus = require('../util/botStatus.js');
const CredentialRevocation = require('../util/credentialRevocation.js');
const InstanceUtils = require('../util/instanceUtils.js');
const Items = require('./Items');
const LogChannelRelay = require('../util/logChannelRelay.js');
const Logger = require('./Logger.js');
const PermissionHandler = require('../handlers/permissionHandler.js');
const RustLabs = require('../structures/RustLabs');
const RestTiming = require('../util/restTiming.js');
const RustPlus = require('../structures/RustPlus');
const RustPlusMode = require('../util/rustplusMode.js');
const RustPlusTransport = require('../util/rustplusTransport.js');
const Version = require('../../package.json').version;

/* Delay of the first login retry, it doubles with every failed attempt up to the maximum. */
const LOGIN_RETRY_BASE_MS = 5000;
const LOGIN_RETRY_MAX_MS = 5 * 60 * 1000;
/* Connection errors of node and undici: the network or DNS is down, Discord is not reachable for now. */
const RETRYABLE_NETWORK_CODES = new Set(['ECONNRESET', 'ECONNREFUSED', 'ECONNABORTED', 'ENOTFOUND', 'EAI_AGAIN',
    'ETIMEDOUT', 'ENETUNREACH', 'EHOSTUNREACH', 'EPIPE', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET',
    'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT']);

class DiscordBot extends Discord.Client {
    constructor(props) {
        super(props);

        this.logger = new Logger(Path.join(__dirname, '..', '..', 'logs/discordBot.log'), 'default');

        this.commands = new Discord.Collection();
        this.instances = {};
        this.guildIntl = {};
        this.botIntl = null;
        this.enIntl = null;
        this.enMessages = JSON.parse(Fs.readFileSync(Path.join(__dirname, '..', 'languages', 'en.json')), 'utf8');

        this.rustplusInstances = new Object();
        this.activeRustplusInstances = new Object();
        this.rustplusReconnectTimers = new Object();
        /* Number of reconnect attempts in a row, the delay grows with it. */
        this.rustplusReconnectAttempts = new Object();
        this.rustplusLiteReconnectTimers = new Object();
        this.rustplusReconnecting = new Object();
        this.rustplusMaps = new Object();
        /* Consecutive failed connection attempts per guild, decides about the websocket transport. */
        this.rustplusConnectFailures = new Object();
        this.steamLoginFlows = new Object();

        this.uptimeBot = null;

        this.items = new Items();
        this.rustlabs = new RustLabs();
        this.cctv = new Cctv();

        this.pollingIntervalMs = Config.general.pollingIntervalMs;

        this.battlemetricsInstances = new Object();

        this.battlemetricsIntervalId = null;
        this.battlemetricsIntervalCounter = 0;

        this.credentialsExpiryIntervalId = null;

        this.voiceLeaveTimeouts = new Object();

        this.loadDiscordCommands();
        this.loadDiscordEvents();
        this.loadEnIntl();
        this.loadBotIntl();
    }

    loadDiscordCommands() {
        for (const command of LoadCommandModules()) {
            this.commands.set(command.name, command);
        }
    }

    loadDiscordEvents() {
        const eventFiles = Fs.readdirSync(Path.join(__dirname, '..', 'discordEvents'))
            .filter(file => file.endsWith('.js'));
        for (const file of eventFiles) {
            const event = require(`../discordEvents/${file}`);

            if (event.name === 'rateLimited') {
                this.rest.on(event.name, (...args) => event.execute(this, ...args));
                RestTiming.instrument(this.rest,
                    (text) => this.log(this.intlGet(null, 'warningCap'), text, 'warn'));
            }
            else if (event.once) {
                this.once(event.name, (...args) => event.execute(this, ...args));
            }
            else {
                this.on(event.name, (...args) => event.execute(this, ...args));
            }
        }
    }

    loadEnIntl() {
        const language = 'en';
        const path = Path.join(__dirname, '..', 'languages', `${language}.json`);
        const messages = JSON.parse(Fs.readFileSync(path, 'utf8'));
        const cache = FormatJS.createIntlCache();
        this.enIntl = FormatJS.createIntl({
            locale: language,
            defaultLocale: 'en',
            messages: messages
        }, cache);
    }

    loadBotIntl() {
        const language = Config.general.language;
        const path = Path.join(__dirname, '..', 'languages', `${language}.json`);
        const messages = JSON.parse(Fs.readFileSync(path, 'utf8'));
        const cache = FormatJS.createIntlCache();
        this.botIntl = FormatJS.createIntl({
            locale: language,
            defaultLocale: 'en',
            messages: messages
        }, cache);
    }

    loadGuildIntl(guildId) {
        const instance = InstanceUtils.readInstanceFile(guildId);
        const language = instance.generalSettings.language;
        const path = Path.join(__dirname, '..', 'languages', `${language}.json`);
        const messages = JSON.parse(Fs.readFileSync(path, 'utf8'));
        const cache = FormatJS.createIntlCache();
        this.guildIntl[guildId] = FormatJS.createIntl({
            locale: language,
            defaultLocale: 'en',
            messages: messages
        }, cache);
    }

    loadGuildsIntl() {
        for (const guild of this.guilds.cache) {
            /* One guild with a broken file must not stop the startup of the others, it uses the bot language. */
            try {
                this.loadGuildIntl(guild[0]);
            }
            catch (e) {
                this.guildIntl[guild[0]] = this.botIntl;
                this.log(this.intlGet(null, 'errorCap'),
                    `The language of guild ${guild[0]} could not be loaded: ${this.logger.formatError(e)}`, 'error');
            }
        }
    }

    intlGet(guildId, id, variables = {}) {
        let intl = null;
        if (guildId && guildId !== 'en') {
            intl = this.guildIntl[guildId];
        }
        else {
            if (guildId === 'en') {
                intl = this.enIntl;
            }
            else {
                intl = this.botIntl;
            }
        }

        return intl.formatMessage({
            id: id,
            defaultMessage: this.enMessages[id]
        }, variables);
    }

    build() {
        if (Config.general.debug) {
            this.log(this.intlGet(null, 'infoCap'),
                'Debug mode is enabled (RPP_DEBUG=true), verbose logging is active.');
        }

        return this.loginWithRetry();
    }

    /*
        Log in, and keep trying while Discord or the network is down (5xx, 429, connection errors), with a delay that
        doubles up to five minutes. Any other failure - above all an invalid token - rejects: the caller ends the
        process, so the restart policy of the container acts instead of an idle bot that never logs in.
    */
    async loginWithRetry(sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))) {
        for (let attempt = 1; ; attempt++) {
            try {
                return await this.login(Config.discord.token);
            }
            catch (error) {
                const formattedError = this.logger.formatError(error);
                const status = error ? (error.status ?? error.code) : undefined;

                if (status === 502) {
                    this.log(this.intlGet(null, 'errorCap'),
                        this.intlGet(null, 'badGateway', { error: formattedError }), 'error');
                }
                else if (status === 503) {
                    this.log(this.intlGet(null, 'errorCap'),
                        this.intlGet(null, 'serviceUnavailable', { error: formattedError }), 'error');
                }
                else {
                    this.log(this.intlGet(null, 'errorCap'), error, 'error');
                }

                if (!DiscordBot.isRetryableLoginError(error)) throw error;

                const delayMs = LOGIN_RETRY_BASE_MS * Math.pow(2, Math.min(attempt - 1, 10));
                const waitMs = Math.min(delayMs, LOGIN_RETRY_MAX_MS);
                this.log(this.intlGet(null, 'warningCap'),
                    `The Discord login failed (attempt ${attempt}), next attempt in ${Math.round(waitMs / 1000)} s.`,
                    'warn');
                await sleep(waitMs);
            }
        }
    }

    /*
        True for a failure that goes away on its own: Discord answers 5xx or 429, or the network is down. An invalid
        token (401, TokenInvalid/TokenMissing), disallowed intents and anything unknown are not retried.
    */
    static isRetryableLoginError(error) {
        if (!error) return false;

        const status = typeof error.status === 'number' ? error.status :
            (typeof error.code === 'number' ? error.code : null);
        if (status !== null) return status >= 500 || status === 429;

        if (typeof error.code === 'string' && RETRYABLE_NETWORK_CODES.has(error.code)) return true;

        const cause = error.cause;
        if (cause && typeof cause.code === 'string' && RETRYABLE_NETWORK_CODES.has(cause.code)) return true;

        return error.name === 'AbortError' || error.name === 'TimeoutError' || error.name === 'ConnectTimeoutError';
    }

    log(title, text, level = 'info') {
        this.logger.log(title, text, level);
        BotStatus.record(level, title, text);
    }

    debug(title, text) {
        this.logger.debug(title, text);
    }

    logInteraction(interaction, verifyId, type) {
        const channel = DiscordTools.getTextChannelById(interaction.guildId, interaction.channelId);
        const args = new Object();
        args['guild'] = `${interaction.member.guild.name} (${interaction.member.guild.id})`;
        args['channel'] = `${channel.name} (${interaction.channelId})`;
        args['user'] = `${interaction.user.username} (${interaction.user.id})`;
        args[(type === 'slashCommand') ? 'command' : 'customid'] = (type === 'slashCommand') ?
            `${interaction.commandName}` : `${interaction.customId}`;
        args['id'] = `${verifyId}`;

        this.log(this.intlGet(null, 'infoCap'), this.intlGet(null, `${type}Interaction`, args));
    }

    async setupGuild(guild) {
        const instance = this.getInstance(guild.id);
        const firstTime = instance.firstTime;

        await RegisterSlashCommands(this, guild);

        let category = await SetupGuildCategory(this, guild);
        await SetupGuildChannels(this, guild, category);
        if (firstTime) {
            const perms = PermissionHandler.getPermissionsRemoved(this, guild);
            try {
                await category.permissionOverwrites.set(perms);
            }
            catch (e) {
                this.log(this.intlGet(null, 'warningCap'), e, 'warning');
            }
        }
        else {
            await PermissionHandler.resetPermissionsAllChannels(this, guild);
        }

        await SetupSettingsMenu(this, guild);

        if (firstTime) await PermissionHandler.resetPermissionsAllChannels(this, guild);

        /*
            Lifecycle marker of the server-log channel. setupGuild() runs on startup (ready.js) and when the bot
            joins a guild (guildCreate.js), so the line marks the channel of the current process.
            The setup is a new configuration of the channel, a channel that rejected the bot is tried again.
        */
        LogChannelRelay.resume(guild.id);
        LogChannelRelay.pushStartLine(guild.id,
            `${this.intlGet(null, 'infoCap')}: rustplusplus ${Version} started`);

        this.resetRustplusVariables(guild.id);
    }

    async syncCredentialsWithUsers(guild) {
        const members = await guild.members.fetch();
        const memberIds = new Set(members.keys());

        /*
            Read after the member fetch, which can take seconds on a large guild: a login or a member removal during
            the fetch is then part of what is written back instead of being overwritten by an older copy.
        */
        const credentials = InstanceUtils.readCredentialsFile(guild.id);

        const steamIdRemoveCredentials = [];
        for (const [steamId, content] of Object.entries(credentials)) {
            if (steamId === 'hoster') continue;

            /* Credential files of older versions have no owner, they cannot be matched with the members. */
            if (!content || !content.discord_user_id) {
                this.log(this.intlGet(null, 'warningCap'),
                    `The stored credentials of ${steamId} have no Discord user, removing them.`);
                steamIdRemoveCredentials.push(steamId);
                continue;
            }

            if (!memberIds.has(content.discord_user_id)) {
                this.log(this.intlGet(null, 'warningCap'),
                    `The stored credentials of ${steamId} belong to ${content.discord_user_id}, who is not a member of ` +
                    `${guild.name} anymore - removing them.`);
                steamIdRemoveCredentials.push(steamId);
            }
        }

        /* Leave the file alone when nothing has to be removed, so its timestamp stays meaningful. */
        if (steamIdRemoveCredentials.length === 0) return;

        for (const steamId of steamIdRemoveCredentials) {
            /* The hoster of a removed credential has to be chosen again. */
            if (steamId === credentials.hoster) credentials.hoster = null;

            delete credentials[steamId];
        }

        InstanceUtils.writeCredentialsFile(guild.id, credentials);

        for (const steamId of steamIdRemoveCredentials) {
            CredentialRevocation.revokeIfUnregistered(steamId);
        }
    }

    getInstance(guildId) {
        return this.instances[guildId];
    }

    setInstance(guildId, instance) {
        this.instances[guildId] = instance;
        InstanceUtils.writeInstanceFile(guildId, instance);
    }

    readNotificationSettingsTemplate() {
        return JSON.parse(Fs.readFileSync(
            Path.join(__dirname, '..', 'templates/notificationSettingsTemplate.json'), 'utf8'));
    }

    readGeneralSettingsTemplate() {
        return JSON.parse(Fs.readFileSync(
            Path.join(__dirname, '..', 'templates/generalSettingsTemplate.json'), 'utf8'));
    }

    createRustplusInstance(guildId, serverIp, appPort, steamId, playerToken) {
        /* Rust+ communication is turned off (RPP_RUSTPLUS_ENABLED=false): no socket or relay connection may open. */
        if (RustPlusMode.isDisabled()) {
            this.activeRustplusInstances[guildId] = false;
            this.rustplusReconnecting[guildId] = false;
            return null;
        }

        /*
            A reconnect can fire after its server was deleted. Building that instance read the title of the missing
            entry and crashed the bot.
        */
        const serverId = `${serverIp}-${appPort}`;
        if (!this.getInstance(guildId)?.serverList?.[serverId]) {
            this.log(this.intlGet(null, 'warningCap'),
                `The server ${serverId} of ${guildId} is no longer in the server list, it is not connected.`, 'warn');

            /* A connection to another server stays as it is. */
            if (!this.rustplusInstances[guildId]) {
                this.activeRustplusInstances[guildId] = false;
                this.rustplusReconnecting[guildId] = false;
                this.rustplusReconnectTimers[guildId] = null;
            }
            return null;
        }

        /*
            An entry without an address cannot be reached: the library would build `ws://undefined:undefined` and throw
            inside the WebSocket constructor. connect() refuses that connection, the reason is logged here already so
            the missing address is not mistaken for a network problem.
        */
        if (!serverIp || !appPort) {
            this.log(this.intlGet(null, 'warningCap'),
                `The server of ${guildId} has no address (${serverIp}:${appPort}), it cannot be connected. ` +
                'Use "/credentials login" in Discord so the Rust+ account provides its servers.', 'warn');
        }

        const directFailures = this.rustplusConnectFailures[guildId] || 0;
        const useFacepunchProxy = RustPlusTransport.shouldUseFacepunchProxy(
            Config.general.rustplusTransport, directFailures);

        /* Only one instance per guild, otherwise two sockets compete for the same relay connection. */
        if (this.rustplusInstances[guildId]) {
            this.rustplusInstances[guildId].deleteThisRustplusInstance();
        }

        /*
            A reconnect that is still pending belongs to the connection this one replaces. When it fires later (after
            the history activated another server, a login, a renewed pairing) it would kill this healthy instance and
            switch the guild back to the old server.
        */
        if (this.rustplusReconnectTimers[guildId]) {
            clearTimeout(this.rustplusReconnectTimers[guildId]);
            this.rustplusReconnectTimers[guildId] = null;
        }

        let rustplus = new RustPlus(guildId, serverIp, appPort, steamId, playerToken, useFacepunchProxy);

        /* Add rustplus instance to Object */
        this.rustplusInstances[guildId] = rustplus;
        this.activeRustplusInstances[guildId] = true;

        rustplus.build();

        return rustplus;
    }

    createRustplusInstancesFromConfig() {
        if (RustPlusMode.isDisabled()) return;

        const files = Fs.readdirSync(Path.join(__dirname, '..', '..', 'instances'));

        files.forEach(file => {
            if (!file.endsWith('.json')) return;

            const guildId = file.replace('.json', '');
            const instance = this.getInstance(guildId);
            if (!instance) return;

            /* A guild that already has an instance (renewed pairing, login) must not get a second one. */
            if (this.rustplusInstances[guildId]) return;

            if (instance.activeServer !== null && instance.serverList.hasOwnProperty(instance.activeServer)) {
                this.createRustplusInstance(
                    guildId,
                    instance.serverList[instance.activeServer].serverIp,
                    instance.serverList[instance.activeServer].appPort,
                    instance.serverList[instance.activeServer].steamId,
                    instance.serverList[instance.activeServer].playerToken);
            }
        });
    }

    resetRustplusVariables(guildId) {
        this.activeRustplusInstances[guildId] = false;
        this.rustplusReconnecting[guildId] = false;
        this.rustplusReconnectAttempts[guildId] = 0;
        delete this.rustplusMaps[guildId];

        if (this.rustplusReconnectTimers[guildId]) {
            clearTimeout(this.rustplusReconnectTimers[guildId]);
            this.rustplusReconnectTimers[guildId] = null;
        }
        if (this.rustplusLiteReconnectTimers[guildId]) {
            clearTimeout(this.rustplusLiteReconnectTimers[guildId]);
            this.rustplusLiteReconnectTimers[guildId] = null;
        }
    }

    isJpgImageChanged(guildId, map) {
        return ((JSON.stringify(this.rustplusMaps[guildId])) !== (JSON.stringify(map.jpgImage)));
    }

    findAvailableTrackerId(guildId) {
        const instance = this.getInstance(guildId);

        while (true) {
            const randomNumber = Math.floor(Math.random() * 1000);
            if (!instance.trackers.hasOwnProperty(randomNumber)) {
                return randomNumber;
            }
        }
    }

    findAvailableGroupId(guildId, serverId) {
        const instance = this.getInstance(guildId);

        while (true) {
            const randomNumber = Math.floor(Math.random() * 1000);
            if (!instance.serverList[serverId].switchGroups.hasOwnProperty(randomNumber)) {
                return randomNumber;
            }
        }
    }

    /**
     *  Check if Battlemetrics instances are missing/not required/need update.
     */
    async updateBattlemetricsInstances() {
        if (!Config.battlemetrics.enabled) {
            this.battlemetricsInstances = new Object();
            return;
        }

        const activeInstances = [];

        /* Check for instances that are missing or need update. */
        for (const guild of this.guilds.cache) {
            const guildId = guild[0];
            const instance = this.getInstance(guildId);
            const activeServer = instance.activeServer;
            if (activeServer !== null && instance.serverList.hasOwnProperty(activeServer)) {
                if (instance.serverList[activeServer].battlemetricsId !== null) {
                    /* A Battlemetrics ID exist. */
                    const battlemetricsId = instance.serverList[activeServer].battlemetricsId;
                    if (!activeInstances.includes(battlemetricsId)) {
                        activeInstances.push(battlemetricsId);
                        if (this.battlemetricsInstances.hasOwnProperty(battlemetricsId)) {
                            /* Update */
                            await this.battlemetricsInstances[battlemetricsId].evaluation();
                        }
                        else {
                            /* Add */
                            const bmInstance = new Battlemetrics(battlemetricsId);
                            await bmInstance.setup();
                            this.battlemetricsInstances[battlemetricsId] = bmInstance;
                        }
                    }
                }
                else {
                    /* Battlemetrics ID is missing, try with server name. */
                    const name = instance.serverList[activeServer].title;
                    const bmInstance = new Battlemetrics(null, name);
                    await bmInstance.setup();
                    if (bmInstance.lastUpdateSuccessful) {
                        /* Found an Id, is it a new Id? */
                        instance.serverList[activeServer].battlemetricsId = bmInstance.id;
                        this.setInstance(guildId, instance);

                        if (this.battlemetricsInstances.hasOwnProperty(bmInstance.id)) {
                            if (!activeInstances.includes(bmInstance.id)) {
                                activeInstances.push(bmInstance.id);
                                await this.battlemetricsInstances[bmInstance.id].evaluation(bmInstance.data);
                            }
                        }
                        else {
                            activeInstances.push(bmInstance.id);
                            this.battlemetricsInstances[bmInstance.id] = bmInstance;
                        }
                    }
                }
            }

            for (const [trackerId, content] of Object.entries(instance.trackers)) {
                if (!activeInstances.includes(content.battlemetricsId)) {
                    activeInstances.push(content.battlemetricsId);
                    if (this.battlemetricsInstances.hasOwnProperty(content.battlemetricsId)) {
                        /* Update */
                        await this.battlemetricsInstances[content.battlemetricsId].evaluation();
                    }
                    else {
                        /* Add */
                        const bmInstance = new Battlemetrics(content.battlemetricsId);
                        await bmInstance.setup();
                        this.battlemetricsInstances[content.battlemetricsId] = bmInstance;
                    }
                }
            }
        }

        /* Find instances that are no longer required and delete them. */
        const remove = Object.keys(this.battlemetricsInstances).filter(e => !activeInstances.includes(e));
        for (const id of remove) {
            delete this.battlemetricsInstances[id];
        }
    }

    async interactionReply(interaction, content) {
        try {
            return await interaction.reply(content);
        }
        catch (e) {
            this.log(this.intlGet(null, 'errorCap'),
                this.intlGet(null, 'interactionReplyFailed', { error: e }), 'error');
        }

        return undefined;
    }

    async interactionEditReply(interaction, content) {
        try {
            return await interaction.editReply(content);
        }
        catch (e) {
            this.log(this.intlGet(null, 'errorCap'),
                this.intlGet(null, 'interactionEditReplyFailed', { error: e }), 'error');
        }

        return undefined;
    }

    async interactionUpdate(interaction, content) {
        try {
            /* A deferred click (the work took longer than 3 s) is answered by editing the reply. */
            if (interaction.deferred || interaction.replied) return await interaction.editReply(content);
            return await interaction.update(content);
        }
        catch (e) {
            this.log(this.intlGet(null, 'errorCap'),
                this.intlGet(null, 'interactionUpdateFailed', { error: e }), 'error');
        }

        return undefined;
    }

    /*
        Acknowledges a click within Discord's 3 s limit when the work behind it waits on other Discord or Rust+ calls.
        The message is changed afterwards through interactionUpdate, which then edits the reply.
    */
    async interactionDeferUpdate(interaction) {
        if (interaction.deferred || interaction.replied) return;

        try {
            await interaction.deferUpdate();
        }
        catch (e) {
            this.log(this.intlGet(null, 'errorCap'),
                `${this.intlGet(null, 'couldNotDeferInteraction')} ${e}`, 'error');
        }
    }

    async messageEdit(message, content) {
        try {
            return await message.edit(content);
        }
        catch (e) {
            this.log(this.intlGet(null, 'errorCap'),
                this.intlGet(null, 'messageEditFailed', { error: e }), 'error');
        }

        return undefined;
    }

    /* options.onError receives the error of a failed send (the server-log relay tells a missing access by it). */
    async messageSend(channel, content, options = {}) {
        try {
            return await channel.send(content);
        }
        catch (e) {
            this.log(this.intlGet(null, 'errorCap'),
                this.intlGet(null, 'messageSendFailed', { error: e }), 'error');
            if (typeof options.onError === 'function') options.onError(e);
        }

        return undefined;
    }

    async messageReply(message, content) {
        try {
            return await message.reply(content);
        }
        catch (e) {
            this.log(this.intlGet(null, 'errorCap'),
                this.intlGet(null, 'messageReplyFailed', { error: e }), 'error');
        }

        return undefined;
    }

    async validatePermissions(interaction) {
        const instance = this.getInstance(interaction.guildId);

        if (!this.isAllowedUser(interaction)) {
            return false;
        }

        /* If role isn't setup yet, validate as true */
        if (instance.role === null) return true;

        if (!interaction.member.permissions.has(Discord.PermissionsBitField.Flags.Administrator) &&
            !interaction.member.roles.cache.has(instance.role)) {
            let role = DiscordTools.getRole(interaction.guildId, instance.role);
            const str = this.intlGet(interaction.guildId, 'notPartOfRole', { role: role.name });
            await this.interactionReply(interaction, DiscordEmbeds.getActionInfoEmbed(1, str));
            this.log(this.intlGet(null, 'warningCap'), str);
            return false;
        }
        return true;
    }

    isAdministrator(interaction) {
        return interaction.member.permissions.has(Discord.PermissionFlagsBits.Administrator);
    }

    /* Blacklisted users keep read access but may not trigger actions, unless they are administrators. */
    isBlacklisted(interaction) {
        return this.getInstance(interaction.guildId).blacklist['discordIds'].includes(interaction.user.id);
    }

    isAllowedUser(interaction) {
        return !this.isBlacklisted(interaction) || this.isAdministrator(interaction);
    }

    /* Single enforcement point for RPP_NEED_ADMIN_PRIVILEGES. Callers that need to answer the user
       should use requireAdminPrivileges; component handlers that only need to stop processing can
       use this predicate directly. */
    hasAdminPrivileges(interaction) {
        return !Config.discord.needAdminPrivileges || this.isAdministrator(interaction);
    }

    /* Returns false after telling the caller they are not allowed to run this action. */
    async requireAdminPrivileges(interaction) {
        if (this.hasAdminPrivileges(interaction)) return true;

        const str = this.intlGet(interaction.guildId, 'missingPermission');
        const embed = DiscordEmbeds.getActionInfoEmbed(1, str);
        if (interaction.deferred || interaction.replied) {
            await this.interactionEditReply(interaction, embed);
        }
        else {
            await this.interactionReply(interaction, embed);
        }
        this.log(this.intlGet(null, 'warningCap'), str);
        return false;
    }
}

module.exports = DiscordBot;
