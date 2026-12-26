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

const Discord = require('discord.js');
const Path = require('path');

const Config = require('../../config');
const Constants = require('../util/constants.js');
const Client = require('../structures/clientRegistry.js');
const DiscordButtons = require('./discordButtons.js');
const DiscordEmbeds = require('./discordEmbeds.js');
const DiscordSelectMenus = require('./discordSelectMenus.js');
const MapEvents = require('../util/mapEvents.js');
const DeviceImages = require('../util/deviceImages.js');
const DiscordTools = require('./discordTools.js');
const InstanceUtils = require('../util/instanceUtils.js');
const KeyedThrottle = require('../util/keyedThrottle.js');
const WithTimeout = require('../util/withTimeout.js');
const RustPlusMap = require('../structures/Map.js');
const RustPlusMode = require('../util/rustplusMode.js');
const Scrape = require('../util/scrape.js');

/*
    The information order check fetches up to 100 messages of the information channel. It is only needed after the
    channel was rebuilt (a /reset discord, a restart), so it runs once and then at most every 15 minutes - it used to
    be the most expensive Discord call of the bot, once per minute.
*/
const INFORMATION_ORDER_INTERVAL_MS = 15 * 60 * 1000;

/*
    Every fetch, edit and post of sendMessage waits at most this long. One Discord call without an answer (right after
    a burst of rate limits) held the storage monitor step for seven hours: it never finished, so every later round was
    skipped and the storage monitor messages stood still. Rate limit waits are a few seconds and the map upload is
    0.7 MB, 90 s leaves room for both. The call keeps running, the caller gets undefined like for any failed call.
*/
const SEND_MESSAGE_TIMEOUT_MS = 90 * 1000;
const TIMED_OUT = Symbol('timed out');

/* `${guildId}:${serverId}:${entityId}` -> { messageId, channelId, content, atMs }: the last trigger message per alarm. */
const recentAlarmTriggerPosts = new Map();

/* Storage monitor edits in flight or due, see sendStorageMonitorMessage. */
const storageMonitorUpdates = KeyedThrottle.createKeyedThrottle(
    () => module.exports.storageMonitorEditIntervalMs(),
    (key, e) => {
        Client.client.log(Client.client.intlGet(null, 'warningCap'),
            `Updating storage monitor ${key} failed: ${e && e.message ? e.message : e}`, 'warn');
    });

function sendStorageMonitorMessageNow(guildId, serverId, entityId, interaction = null) {
    return module.exports.sendStorageMonitorMessageNow(guildId, serverId, entityId, interaction);
}

/*
    Coalesced edits of one message (switches, switch groups): while an edit runs, further calls only mark that
    another one is due, and one more edit with the newest state follows. Switching a group used to queue one edit per
    switch and per group on top of each other; Discord throttled them until they hit the 90 s cap.
*/
const coalescedUpdates = new Object();

async function coalescedUpdate(key, run) {
    const running = coalescedUpdates[key];
    if (running) {
        running.again = true;
        return;
    }

    const state = { again: false };
    coalescedUpdates[key] = state;

    try {
        await run();
    }
    finally {
        if (!state.again) {
            delete coalescedUpdates[key];
        }
        else {
            /* Detached: the caller does not wait for the edits that came in after its own. */
            (async () => {
                try {
                    do {
                        state.again = false;
                        await run();
                    } while (state.again);
                }
                catch (e) {
                    Client.client.log(Client.client.intlGet(null, 'warningCap'),
                        `Updating ${key} failed: ${e && e.message ? e.message : e}`, 'warn');
                }
                finally {
                    if (coalescedUpdates[key] === state) delete coalescedUpdates[key];
                }
            })();
        }
    }
}

/* The rows of a group message: the action buttons, the select menus (up to three), the management buttons (max 5). */
function groupComponents(guildId, serverId, groupId) {
    const buttons = DiscordButtons.getSmartSwitchGroupButtons(guildId, serverId, groupId);
    const menus = DiscordSelectMenus.getSmartSwitchGroupSelectMenus(guildId, serverId, groupId);

    return [buttons[0], ...menus.slice(0, 3), buttons[1]];
}

async function boundedDiscordCall(promise, label, onTimeout) {
    try {
        return await WithTimeout.withTimeout(promise, module.exports.SEND_MESSAGE_TIMEOUT_MS, label);
    }
    catch (e) {
        if (!e || e.code !== 'ESTEPTIMEOUT') throw e;

        Client.client.log(Client.client.intlGet(null, 'warningCap'),
            `${e.message} The update is skipped, the next round tries again.`, 'warn');
        return onTimeout;
    }
}

module.exports = {
    sendMessage: async function (guildId, content, messageId, channelId, interaction = null) {
        if (interaction) {
            await Client.client.interactionUpdate(interaction, content);
            return;
        }

        /*
            A message that cannot be fetched (removed by hand or in a previous reset) is posted again
            instead of throwing, the caller stores the returned id.
        */
        const message = (messageId && channelId) ?
            await boundedDiscordCall(DiscordTools.getMessageById(guildId, channelId, messageId),
                `Fetching message ${messageId}`, TIMED_OUT) : null;

        /* A fetch without an answer is not a missing message: posting a new one would leave a duplicate behind. */
        if (message === TIMED_OUT) return undefined;

        if (message) {
            return await boundedDiscordCall(Client.client.messageEdit(message, content),
                `Editing message ${messageId}`, undefined);
        }

        const channel = DiscordTools.getTextChannelById(guildId, channelId);

        if (!channel) {
            Client.client.log(Client.client.intlGet(null, 'errorCap'),
                Client.client.intlGet(null, 'couldNotGetChannelWithId', { id: channelId }), 'error');
            return;
        }

        return await boundedDiscordCall(Client.client.messageSend(channel, content),
            `Posting a message in channel ${channelId}`, undefined);
    },

    sendServerMessage: async function (guildId, serverId, state = null, interaction = null) {
        const instance = Client.client.getInstance(guildId);
        const server = instance.serverList[serverId];

        const content = {
            embeds: [await DiscordEmbeds.getServerEmbed(guildId, serverId)],
            components: DiscordButtons.getServerButtons(guildId, serverId, state)
        }

        const message = await module.exports.sendMessage(guildId, content, server.messageId,
            instance.channelId.servers, interaction);

        if (!interaction && message) {
            instance.serverList[serverId].messageId = message.id;
            Client.client.setInstance(guildId, instance);
        }
    },

    sendTrackerMessage: async function (guildId, trackerId, interaction = null) {
        const instance = Client.client.getInstance(guildId);
        const tracker = instance.trackers[trackerId];

        const content = {
            embeds: [DiscordEmbeds.getTrackerEmbed(guildId, trackerId)],
            components: DiscordButtons.getTrackerButtons(guildId, trackerId)
        }

        const message = await module.exports.sendMessage(guildId, content, tracker.messageId,
            instance.channelId.trackers, interaction);

        if (!interaction && message) {
            instance.trackers[trackerId].messageId = message.id;
            Client.client.setInstance(guildId, instance);
        }
    },

    sendSmartSwitchMessage: async function (guildId, serverId, entityId, interaction = null) {
        if (interaction) return await module.exports.sendSmartSwitchMessageNow(guildId, serverId, entityId, interaction);

        await coalescedUpdate(`switch ${guildId}:${serverId}:${entityId}`,
            () => module.exports.sendSmartSwitchMessageNow(guildId, serverId, entityId));
    },

    sendSmartSwitchMessageNow: async function (guildId, serverId, entityId, interaction = null) {
        const instance = Client.client.getInstance(guildId);
        /* The switch can be removed while an edit waits. */
        if (!instance.serverList[serverId] || !instance.serverList[serverId].switches[entityId]) return;
        const entity = instance.serverList[serverId].switches[entityId];

        const content = {
            embeds: [entity.reachable ?
                DiscordEmbeds.getSmartSwitchEmbed(guildId, serverId, entityId) :
                DiscordEmbeds.getNotFoundSmartDeviceEmbed(guildId, serverId, entityId, 'switches')],
            components: [
                DiscordSelectMenus.getSmartSwitchSelectMenu(guildId, serverId, entityId),
                DiscordButtons.getSmartSwitchButtons(guildId, serverId, entityId)
            ],
            attachments: []
        }

        const message = await module.exports.sendMessage(guildId, content, entity.messageId,
            instance.channelId.switches, interaction);

        if (!interaction && message) {
            instance.serverList[serverId].switches[entityId].messageId = message.id;
            Client.client.setInstance(guildId, instance);
        }
    },

    sendSmartAlarmMessage: async function (guildId, serverId, entityId, interaction = null) {
        const instance = Client.client.getInstance(guildId);
        const entity = instance.serverList[serverId].alarms[entityId];

        const content = {
            embeds: [entity.reachable ?
                DiscordEmbeds.getSmartAlarmEmbed(guildId, serverId, entityId) :
                DiscordEmbeds.getNotFoundSmartDeviceEmbed(guildId, serverId, entityId, 'alarms')],
            components: [DiscordButtons.getSmartAlarmButtons(guildId, serverId, entityId)],
            attachments: []
        }

        const message = await module.exports.sendMessage(guildId, content, entity.messageId,
            instance.channelId.alarms, interaction);

        if (!interaction && message) {
            instance.serverList[serverId].alarms[entityId].messageId = message.id;
            Client.client.setInstance(guildId, instance);
        }
    },

    /*
        A busy storage monitor (a box someone is sorting) pushes a change every second or two, and each push used to
        start its own edit of the same message, image upload included. Discord lets far fewer through, so the edits
        queued up without end and every later edit - also the one of the storage monitor round - waited behind them
        (1.41.6: the round hung for seven hours; 1.41.7: edits timing out after 90 s right after the start).

        Now at most one edit per monitor runs. A call that comes in meanwhile only marks the message as outdated and
        returns; when the running edit is done, one more edit posts the latest state. Only the first caller waits, and
        only for its own edit, so a stream of pushes cannot hold up the storage monitor round.

        This one is for the round, the setup and the user's own changes: it edits at once (or right after the running
        edit). The pushes of the game go through sendStorageMonitorMessageThrottled.
    */
    sendStorageMonitorMessage: async function (guildId, serverId, entityId, interaction = null) {
        if (interaction) return await sendStorageMonitorMessageNow(guildId, serverId, entityId, interaction);

        await storageMonitorUpdates.request(`${guildId}:${serverId}:${entityId}`,
            () => sendStorageMonitorMessageNow(guildId, serverId, entityId), { immediate: true });
    },

    /*
        Issue #8: a tool cupboard pushes a change every few seconds, around the clock, and the edit after the running
        one started as soon as it was done - the message was edited every ~6 s, every edit rate limited, and buttons
        on the message waited behind the edits. A push now edits at most once per storageMonitorEditIntervalMs
        (measured from the end of the last edit); pushes in the pause only mark the message as outdated, the edit
        after the pause shows the latest state.
    */
    sendStorageMonitorMessageThrottled: async function (guildId, serverId, entityId) {
        await storageMonitorUpdates.request(`${guildId}:${serverId}:${entityId}`,
            () => sendStorageMonitorMessageNow(guildId, serverId, entityId));
    },

    /* RPP_STORAGE_MONITOR_EDIT_INTERVAL, read on every push so tests can change it. */
    storageMonitorEditIntervalMs: function () {
        return Math.max(0, Config.general.storageMonitorEditIntervalSeconds || 0) * 1000;
    },

    /* exported for tests */
    resetStorageMonitorUpdates: () => storageMonitorUpdates.reset(),

    sendStorageMonitorMessageNow: async function (guildId, serverId, entityId, interaction = null) {
        let instance = Client.client.getInstance(guildId);
        /* The monitor can be removed while an edit waits: nothing left to show. */
        if (!instance.serverList[serverId] || !instance.serverList[serverId].storageMonitors[entityId]) return;
        const entity = instance.serverList[serverId].storageMonitors[entityId];

        const content = {
            embeds: [entity.reachable ?
                DiscordEmbeds.getStorageMonitorEmbed(guildId, serverId, entityId) :
                DiscordEmbeds.getNotFoundSmartDeviceEmbed(guildId, serverId, entityId, 'storageMonitors')],
            components: [entity.type === 'toolCupboard' ?
                DiscordButtons.getStorageMonitorToolCupboardButtons(guildId, serverId, entityId) :
                DiscordButtons.getStorageMonitorContainerButton(guildId, serverId, entityId)],
            attachments: []
        }

        instance = Client.client.getInstance(guildId);

        const message = await module.exports.sendMessage(guildId, content, entity.messageId,
            instance.channelId.storageMonitors, interaction);

        if (!interaction && message) {
            instance.serverList[serverId].storageMonitors[entityId].messageId = message.id;
            Client.client.setInstance(guildId, instance);
        }
    },

    /* exported for tests */
    groupComponents: (guildId, serverId, groupId) => groupComponents(guildId, serverId, groupId),
    /* exported for tests */
    sendInformationMessage: (guildId, messageType, content) => sendInformationMessage(guildId, messageType, content),
    resetInformationSent: () => { for (const key of Object.keys(informationSent)) delete informationSent[key]; },

    sendSmartSwitchGroupMessage: async function (guildId, serverId, groupId, interaction = null) {
        if (interaction) {
            return await module.exports.sendSmartSwitchGroupMessageNow(guildId, serverId, groupId, interaction);
        }

        await coalescedUpdate(`switch group ${guildId}:${serverId}:${groupId}`,
            () => module.exports.sendSmartSwitchGroupMessageNow(guildId, serverId, groupId));
    },

    sendSmartSwitchGroupMessageNow: async function (guildId, serverId, groupId, interaction = null) {
        const instance = Client.client.getInstance(guildId);
        /* The group can be deleted while an edit waits. */
        if (!instance.serverList[serverId] || !instance.serverList[serverId].switchGroups[groupId]) return;
        const group = instance.serverList[serverId].switchGroups[groupId];

        const content = {
            embeds: [DiscordEmbeds.getSmartSwitchGroupEmbed(guildId, serverId, groupId)],
            components: groupComponents(guildId, serverId, groupId),
            attachments: []
        }

        const message = await module.exports.sendMessage(guildId, content, group.messageId,
            instance.channelId.switchGroups, interaction);

        if (!interaction && message) {
            instance.serverList[serverId].switchGroups[groupId].messageId = message.id;
            Client.client.setInstance(guildId, instance);
        }
    },

    sendStorageMonitorRecycleMessage: async function (guildId, serverId, entityId, items) {
        const instance = Client.client.getInstance(guildId);

        const content = {
            embeds: [DiscordEmbeds.getStorageMonitorRecycleEmbed(guildId, serverId, entityId, items)],
            components: [DiscordButtons.getRecycleDeleteButton()],
            attachments: []
        }

        return await module.exports.sendMessage(guildId, content, null, instance.channelId.storageMonitors);
    },

    sendDecayingNotificationMessage: async function (guildId, serverId, entityId) {
        const instance = Client.client.getInstance(guildId);
        const entity = instance.serverList[serverId].storageMonitors[entityId];

        const content = {
            embeds: [DiscordEmbeds.getDecayingNotificationEmbed(guildId, serverId, entityId)],
            attachments: [],
            content: entity.everyone ? '@everyone' : ''
        }

        await module.exports.sendMessage(guildId, content, null, instance.channelId.activity);
    },

    /* The finished week of the team stats, to the activity channel. */
    sendTeamStatsMessage: async function (guildId, serverId, stats) {
        const instance = Client.client.getInstance(guildId);
        if (!instance.serverList[serverId]) return;

        const content = { embeds: [DiscordEmbeds.getTeamStatsEmbed(guildId, serverId, stats, true)] };
        await module.exports.sendMessage(guildId, content, null, instance.channelId.activity);
    },

    sendWipeChecklistMessage: async function (guildId, serverId, counts) {
        const instance = Client.client.getInstance(guildId);
        if (!instance.serverList[serverId]) return;

        const content = {
            embeds: [DiscordEmbeds.getWipeChecklistEmbed(guildId, serverId, counts)],
            components: [DiscordButtons.getWipeRemoveDevicesButton(guildId, serverId, false)]
        };
        await module.exports.sendMessage(guildId, content, null, instance.channelId.activity);
    },

    sendStorageAlertMessage: async function (guildId, serverId, entityId, text) {
        const instance = Client.client.getInstance(guildId);
        const entity = instance.serverList[serverId].storageMonitors[entityId];

        const content = {
            embeds: [DiscordEmbeds.getEmbed({
                title: `📦 ${text}`.slice(0, 256),
                color: '#F5C400',
                description: `**ID** \`${entityId}\``,
                thumbnail: DeviceImages.url(entity.image),
                footer: { text: `${entity.server}` },
                timestamp: true
            })],
            attachments: [],
            content: entity.everyone ? '@everyone' : ''
        };

        await module.exports.sendMessage(guildId, content, null, instance.channelId.activity);
    },

    sendUpkeepWarningMessage: async function (guildId, serverId, entityId, expiry) {
        const instance = Client.client.getInstance(guildId);
        const entity = instance.serverList[serverId].storageMonitors[entityId];

        const content = {
            embeds: [DiscordEmbeds.getUpkeepWarningEmbed(guildId, serverId, entityId, expiry)],
            attachments: [],
            content: entity.everyone ? '@everyone' : ''
        }

        await module.exports.sendMessage(guildId, content, null, instance.channelId.activity);
    },

    sendStorageMonitorDisconnectNotificationMessage: async function (guildId, serverId, entityId) {
        const instance = Client.client.getInstance(guildId);
        const entity = instance.serverList[serverId].storageMonitors[entityId];

        const content = {
            embeds: [DiscordEmbeds.getStorageMonitorDisconnectNotificationEmbed(guildId, serverId, entityId)],
            attachments: [],
            content: entity.everyone ? '@everyone' : ''
        }

        await module.exports.sendMessage(guildId, content, null, instance.channelId.activity);
    },

    sendStorageMonitorNotFoundMessage: async function (guildId, serverId, entityId) {
        const instance = Client.client.getInstance(guildId);
        const entity = instance.serverList[serverId].storageMonitors[entityId];

        const content = {
            embeds: [await DiscordEmbeds.getStorageMonitorNotFoundEmbed(guildId, serverId, entityId)],
            attachments: [],
            content: entity.everyone ? '@everyone' : ''
        }

        await module.exports.sendMessage(guildId, content, null, instance.channelId.activity);
    },

    /* The switches of a group that stopped answering: one message, a single switch keeps its own message. */
    sendSmartSwitchesNotFoundMessage: async function (guildId, serverId, entityIds) {
        if (entityIds.length === 0) return;
        if (entityIds.length === 1) {
            await module.exports.sendSmartSwitchNotFoundMessage(guildId, serverId, entityIds[0]);
            return;
        }

        const instance = Client.client.getInstance(guildId);
        const entity = instance.serverList[serverId].switches[entityIds[0]];

        const content = {
            embeds: [await DiscordEmbeds.getSmartSwitchesNotFoundEmbed(guildId, serverId, entityIds)],
            attachments: []
        }

        await module.exports.sendMessage(guildId, content, null, instance.channelId.activity);
    },

    sendSmartSwitchNotFoundMessage: async function (guildId, serverId, entityId) {
        const instance = Client.client.getInstance(guildId);
        const entity = instance.serverList[serverId].switches[entityId];

        const content = {
            embeds: [await DiscordEmbeds.getSmartSwitchNotFoundEmbed(guildId, serverId, entityId)],
            attachments: []
        }

        await module.exports.sendMessage(guildId, content, null, instance.channelId.activity);
    },

    sendSmartAlarmNotFoundMessage: async function (guildId, serverId, entityId) {
        const instance = Client.client.getInstance(guildId);
        const entity = instance.serverList[serverId].alarms[entityId];

        const content = {
            embeds: [await DiscordEmbeds.getSmartAlarmNotFoundEmbed(guildId, serverId, entityId)],
            attachments: [],
            content: entity.everyone ? '@everyone' : ''
        }

        await module.exports.sendMessage(guildId, content, null, instance.channelId.activity);
    },

    /* options.everyone: escalation (fired again shortly), options.suppressed: triggers left out by the cooldown. */
    sendSmartAlarmTriggerMessage: async function (guildId, serverId, entityId, options = {}) {
        const instance = Client.client.getInstance(guildId);
        const entity = instance.serverList[serverId].alarms[entityId];

        const parts = [];
        if (entity.everyone || options.everyone) parts.push('@everyone');
        if (options.suppressed) {
            parts.push(Client.client.intlGet(guildId, 'alarmSuppressedNote', { count: `${options.suppressed}` }));
        }

        const content = {
            embeds: [await DiscordEmbeds.getAlarmEmbed(guildId, serverId, entityId)],
            attachments: [],
            content: parts.join(' ')
        }

        const postedTexts = `${entity.name}\n${entity.message}`;
        const startedMs = Date.now();
        const message = await module.exports.sendMessage(guildId, content, null, instance.channelId.activity);

        /* Kept for refreshSmartAlarmTriggerMessage: the texts of the alarm may arrive with its push a moment later. */
        if (message && message.id) {
            recentAlarmTriggerPosts.set(`${guildId}:${serverId}:${entityId}`, {
                messageId: message.id, channelId: instance.channelId.activity, content: content.content,
                atMs: startedMs
            });

            /* The push changed the texts while the message was on its way: it is edited right away. */
            const current = Client.client.getInstance(guildId).serverList[serverId].alarms[entityId];
            if (current && `${current.name}\n${current.message}` !== postedTexts) {
                await module.exports.refreshSmartAlarmTriggerMessage(guildId, serverId, entityId,
                    { sinceMs: startedMs });
            }
        }
    },

    /*
        The push of an alarm brought its name and message from the game (util/alarmTexts.js) - sometimes a moment after
        the socket had the trigger posted with the old texts. The trigger message of this alarm is edited to the new
        texts (an edit does not mention @everyone again) - only one posted at or after options.sinceMs (the trigger of
        the push): seen live, the post of the trigger was still on its way and the post of the trigger before was
        edited instead. options.maxAgeMs: older posts are left alone. Returns whether one was edited.
    */
    refreshSmartAlarmTriggerMessage: async function (guildId, serverId, entityId, options = {}) {
        const key = `${guildId}:${serverId}:${entityId}`;
        const post = recentAlarmTriggerPosts.get(key);
        const maxAgeMs = Number.isFinite(options.maxAgeMs) ? options.maxAgeMs : 60 * 1000;
        const sinceMs = Number.isFinite(options.sinceMs) ? options.sinceMs : -Infinity;

        if (!post) return false;
        if (Date.now() - post.atMs > maxAgeMs) {
            recentAlarmTriggerPosts.delete(key);
            return false;
        }
        if (post.atMs < sinceMs) return false;

        const content = {
            embeds: [await DiscordEmbeds.getAlarmEmbed(guildId, serverId, entityId)],
            attachments: [],
            content: post.content
        }

        await module.exports.sendMessage(guildId, content, post.messageId, post.channelId);
        return true;
    },

    sendServerChangeStateMessage: async function (guildId, serverId, state) {
        const instance = Client.client.getInstance(guildId);

        const content = {
            embeds: [DiscordEmbeds.getServerChangedStateEmbed(guildId, serverId, state)]
        }

        await module.exports.sendMessage(guildId, content, null, instance.channelId.activity);
    },

    sendServerWipeDetectedMessage: async function (guildId, serverId) {
        const instance = Client.client.getInstance(guildId);

        const content = {
            embeds: [DiscordEmbeds.getServerWipeDetectedEmbed(guildId, serverId)],
            files: [new Discord.AttachmentBuilder(RustPlusMap.uploadImagePath(guildId))],
            content: instance.generalSettings.mapWipeNotifyEveryone ? '@everyone' : ''
        }

        await module.exports.sendMessage(guildId, content, null, instance.channelId.activity);
    },

    sendServerConnectionInvalidMessage: async function (guildId, serverId) {
        const instance = Client.client.getInstance(guildId);

        const content = {
            embeds: [DiscordEmbeds.getServerConnectionInvalidEmbed(guildId, serverId)]
        }

        await module.exports.sendMessage(guildId, content, null, instance.channelId.activity);
    },

    /* Posted when the map is ready (rustplusEvents/connected.js) and as part of the information cycle. */
    sendInformationMapMessage: async function (guildId) {
        await sendInformationMessage(guildId, 'map', {
            files: [new Discord.AttachmentBuilder(RustPlusMap.uploadImagePath(guildId))]
        });
    },

    sendDiscordEventMessage: async function (guildId, serverId, text, image, color) {
        const instance = Client.client.getInstance(guildId);

        const content = {
            embeds: [DiscordEmbeds.getEventEmbed(guildId, serverId, text, image, color)],
            files: [new Discord.AttachmentBuilder(
                Path.join(__dirname, '..', `resources/images/events/${image}`))]
        }

        await module.exports.sendMessage(guildId, content, null, instance.channelId.events);
    },

    /* Posted into the cameras channel when a camera saw a player that is not in the team. */
    sendCameraAlertMessage: async function (rustplus, alert) {
        const instance = Client.client.getInstance(rustplus.guildId);
        if (!instance.channelId.cameras) {
            rustplus.log(Client.client.intlGet(null, 'warningCap'),
                'A stranger was seen by a camera, but there is no camera channel configured.', 'warn');
            return;
        }

        const imageName = alert.png === null ? null : `camera-${alert.code}.png`;
        const content = {
            embeds: [DiscordEmbeds.getCameraAlertEmbed(rustplus.guildId, alert.code, alert.name, alert.strangers,
                imageName)]
        };

        if (imageName !== null) content.files = [new Discord.AttachmentBuilder(alert.png, { name: imageName })];

        await module.exports.sendMessage(rustplus.guildId, content, null, instance.channelId.cameras);
    },

    sendActivityNotificationMessage: async function (guildId, serverId, color, text, steamId, title = null, everyone = false) {
        const instance = Client.client.getInstance(guildId);

        let png = null;
        if (steamId !== null) {
            png = await Scrape.scrapeSteamProfilePicture(Client.client, steamId);
        }
        const content = {
            embeds: [DiscordEmbeds.getActivityNotificationEmbed(guildId, serverId, color, text, steamId, png, title)]
        }

        if (everyone) {
            content.content = '@everyone';
        }

        await module.exports.sendMessage(guildId, content, null, instance.channelId.activity);
    },

    /*
        The death notification of the account history as a direct message to the registered Discord users. The old FCM
        listener sent exactly this message; the history carries it while the bot was offline as well, so it replaces
        the push client (see util/rustplusHistory.js).
    */
    /* Raid mode: an alarm while nobody of the team is online goes to the registered users directly. */
    sendRaidDirectMessage: async function (guildId, serverId, alarmId) {
        let userIds = [];
        try {
            userIds = InstanceUtils.getRegisteredDiscordUserIds(guildId);
        }
        catch (e) {
            userIds = [];
        }

        if (userIds.length === 0) {
            Client.client.log(Client.client.intlGet(null, 'warningCap'),
                'Raid mode: no Discord user is registered for the Rust+ account, no direct message was sent. Use ' +
                '"/credentials login" to register one.', 'warn');
            return 0;
        }

        const content = { embeds: [DiscordEmbeds.getRaidDirectMessageEmbed(guildId, serverId, alarmId)] };
        let sent = 0;

        for (const userId of userIds) {
            const user = await DiscordTools.getUserById(guildId, userId);
            if (!user) continue;

            if (await Client.client.messageSend(user, content)) sent += 1;
        }

        return sent;
    },

    sendRaidReportMessage: async function (guildId, serverId, raid) {
        const instance = Client.client.getInstance(guildId);
        if (!instance.serverList[serverId]) return;

        const content = { embeds: [DiscordEmbeds.getRaidReportEmbed(guildId, serverId, raid)] };
        await module.exports.sendMessage(guildId, content, null, instance.channelId.activity);
    },

    sendDeathDirectMessage: async function (guildId, death) {
        const userIds = InstanceUtils.getRegisteredDiscordUserIds(guildId);

        if (userIds.length === 0) {
            Client.client.log(Client.client.intlGet(null, 'warningCap'),
                'No Discord user is registered for the Rust+ account, the death notification was not sent as a direct ' +
                'message. Use "/credentials login" to register one.', 'warn');
            return 0;
        }

        const content = { embeds: [DiscordEmbeds.getDeathDirectMessageEmbed(guildId, death)] };

        let sent = 0;

        for (const userId of userIds) {
            const user = await DiscordTools.getUserById(guildId, userId);
            if (!user) continue;

            if (await Client.client.messageSend(user, content)) sent += 1;
        }

        return sent;
    },

    sendTeamChatMessage: async function (guildId, message) {
        const instance = Client.client.getInstance(guildId);

        let color = Constants.COLOR_TEAMCHAT_DEFAULT;
        if (instance.teamChatColors.hasOwnProperty(message.steamId)) {
            color = instance.teamChatColors[message.steamId];
        }

        const content = {
            embeds: [DiscordEmbeds.getEmbed({
                color: color,
                description: `**${message.name}**: ${message.message}`
            })],
            /* Chat text from the game must never ping the guild (@everyone, @here, roles, users). */
            allowedMentions: { parse: [] }
        }

        await module.exports.sendMessage(guildId, content, null, instance.channelId.teamchat);
    },

    sendClanChatMessage: async function (guildId, message) {
        const instance = Client.client.getInstance(guildId);

        let color = Constants.COLOR_CLANCHAT_DEFAULT;
        if (instance.teamChatColors.hasOwnProperty(message.steamId)) {
            color = instance.teamChatColors[message.steamId];
        }

        const content = {
            embeds: [DiscordEmbeds.getEmbed({
                color: color,
                description: `**${message.name}**: ${message.message}`
            })],
            /* Chat text from the game must never ping the guild (@everyone, @here, roles, users). */
            allowedMentions: { parse: [] }
        }

        await module.exports.sendMessage(guildId, content, null, instance.channelId.clanchat);
    },

    sendTTSMessage: async function (guildId, name, text) {
        const instance = Client.client.getInstance(guildId);

        const content = {
            content: Client.client.intlGet(guildId, 'userSaid', { user: name, text: text }),
            tts: true
        }

        await module.exports.sendMessage(guildId, content, null, instance.channelId.teamchat);
    },

    deleteInformationMessage: async function (guildId, messageType) {
        const instance = Client.client.getInstance(guildId);
        const messageId = instance.informationMessageId[messageType];

        if (!messageId) return;

        const deleted = await DiscordTools.deleteMessageById(guildId, instance.channelId.information, messageId);
        if (!deleted) return;

        instance.informationMessageId[messageType] = null;
        Client.client.setInstance(guildId, instance);
    },

    sendUpdateMapInformationMessage: async function (rustplus) {
        await sendInformationMessage(rustplus.guildId, 'map', {
            files: [new Discord.AttachmentBuilder(RustPlusMap.uploadImagePath(rustplus.guildId))]
        });
    },

    sendUpdateServerInformationMessage: async function (rustplus) {
        await sendInformationMessage(rustplus.guildId, 'server', {
            embeds: [DiscordEmbeds.getUpdateServerInformationEmbed(rustplus)],
            attachments: []
        });
    },

    sendUpdateEventInformationMessage: async function (rustplus) {
        await sendInformationMessage(rustplus.guildId, 'event', {
            embeds: [DiscordEmbeds.getUpdateEventInformationEmbed(rustplus)],
            attachments: []
        });
    },

    sendUpdateMonumentInformationMessage: async function (rustplus) {
        await sendInformationMessage(rustplus.guildId, 'monument', {
            embeds: [DiscordEmbeds.getUpdateMonumentInformationEmbed(rustplus)],
            attachments: []
        });
    },

    sendUpdateTeamInformationMessage: async function (rustplus) {
        await sendInformationMessage(rustplus.guildId, 'team', {
            embeds: [DiscordEmbeds.getUpdateTeamInformationEmbed(rustplus)],
            attachments: []
        });
    },

    sendUpdateBattlemetricsOnlinePlayersInformationMessage: async function (rustplus, battlemetricsId) {
        await sendInformationMessage(rustplus.guildId, 'battlemetricsPlayers', {
            embeds: [DiscordEmbeds.getUpdateBattlemetricsOnlinePlayersInformationEmbed(rustplus, battlemetricsId)]
        });
    },

    /*
        Discord messages can only be appended to a channel, they cannot be moved. If the information messages are
        out of order (for example because a section was enabled later on), remove them and create them again in
        the wanted order. The Map message is kept when it is already the first message.
    */
    ensureInformationMessageOrder: async function (rustplus) {
        const instance = Client.client.getInstance(rustplus.guildId);
        const channel = DiscordTools.getTextChannelById(rustplus.guildId, instance.channelId.information);
        if (!channel) return;

        const now = Date.now();
        if (Number.isFinite(rustplus.lastInformationOrderCheckMs) &&
            (now - rustplus.lastInformationOrderCheckMs) < INFORMATION_ORDER_INTERVAL_MS) {
            return;
        }

        rustplus.lastInformationOrderCheckMs = now;

        const battlemetricsOnly = RustPlusMode.isDisabled();
        const order = battlemetricsOnly ?
            ['server', 'team', 'battlemetricsPlayers'] :
            ['map', 'server', 'monument', 'event', 'team', 'battlemetricsPlayers'];

        let messages = null;
        try {
            messages = await channel.messages.fetch({ limit: 100 });
        }
        catch (e) {
            return;
        }

        const positions = new Object();
        Array.from(messages.values())
            .sort((a, b) => a.createdTimestamp - b.createdTimestamp)
            .forEach((message, index) => { positions[message.id] = index; });

        /*
            Remove information messages that are not tracked anymore, for example duplicates that were created by an
            earlier race condition. Only messages written by the bot with one of the section titles are considered.
        */
        const trackedIds = Object.values(instance.informationMessageId).filter(messageId => messageId !== null);
        const sectionTitles = [
            Client.client.intlGet(rustplus.guildId, 'serverInfo'),
            Client.client.intlGet(rustplus.guildId, 'monumentInformation'),
            Client.client.intlGet(rustplus.guildId, 'eventInfo'),
            Client.client.intlGet(rustplus.guildId, 'teamMemberInfo'),
            Client.client.intlGet(rustplus.guildId, 'battlemetricsOnlinePlayers'),
            DiscordEmbeds.getBattlemetricsOnlinePlayersTitle(rustplus.guildId, true)
        ];

        if (Client.client.user) {
            for (const message of messages.values()) {
                if (message.author.id !== Client.client.user.id) continue;
                if (trackedIds.includes(message.id)) continue;
                if (message.embeds.length === 0) continue;
                if (!sectionTitles.includes(message.embeds[0].title)) continue;

                await message.delete().catch(() => undefined);
            }
        }

        let previousPosition = -1;
        let firstSectionType = null;
        let isOrdered = true;

        for (const type of order) {
            const messageId = instance.informationMessageId[type];
            if (!messageId || !positions.hasOwnProperty(messageId)) continue;

            if (firstSectionType === null) firstSectionType = type;
            if (positions[messageId] < previousPosition) isOrdered = false;

            previousPosition = positions[messageId];
        }

        if (isOrdered) return;

        if (battlemetricsOnly) {
            for (const type of ['map', 'monument', 'event']) {
                await informationMessageOperationsUnlocked.deleteInformationMessage(rustplus.guildId, type);
            }
            for (const type of order) {
                await informationMessageOperationsUnlocked.deleteInformationMessage(rustplus.guildId, type);
            }

            await informationMessageOperationsUnlocked.sendUpdateServerInformationMessage(rustplus);
            await informationMessageOperationsUnlocked.sendUpdateTeamInformationMessage(rustplus);

            const server = (instance.activeServer !== null) ? instance.serverList[instance.activeServer] : null;
            const battlemetricsId = (server !== null) ? server.battlemetricsId : null;
            if (instance.generalSettings.displayInformationBattlemetricsAllOnlinePlayers &&
                battlemetricsId !== null && battlemetricsId !== undefined &&
                Client.client.battlemetricsInstances.hasOwnProperty(battlemetricsId)) {
                await informationMessageOperationsUnlocked.sendUpdateBattlemetricsOnlinePlayersInformationMessage(
                    rustplus, battlemetricsId);
            }
            return;
        }

        const keepMap = (firstSectionType === 'map');

        for (const type of order) {
            if (keepMap && type === 'map') continue;
            await informationMessageOperationsUnlocked.deleteInformationMessage(rustplus.guildId, type);
        }

        if (!keepMap) {
            await informationMessageOperationsUnlocked.sendUpdateMapInformationMessage(rustplus);
        }

        await informationMessageOperationsUnlocked.sendUpdateServerInformationMessage(rustplus);

        if (instance.generalSettings.displayInformationMonumentInformation) {
            await informationMessageOperationsUnlocked.sendUpdateMonumentInformationMessage(rustplus);
        }

        if (instance.generalSettings.displayInformationEventInformation && MapEvents.enabled()) {
            await informationMessageOperationsUnlocked.sendUpdateEventInformationMessage(rustplus);
        }

        await informationMessageOperationsUnlocked.sendUpdateTeamInformationMessage(rustplus);

        const server = (instance.activeServer !== null) ? instance.serverList[instance.activeServer] : null;
        const battlemetricsId = (server !== null) ? server.battlemetricsId : null;
        if (instance.generalSettings.displayInformationBattlemetricsAllOnlinePlayers &&
            battlemetricsId !== null && battlemetricsId !== undefined &&
            Client.client.battlemetricsInstances.hasOwnProperty(battlemetricsId)) {
            await informationMessageOperationsUnlocked.sendUpdateBattlemetricsOnlinePlayersInformationMessage(
                rustplus, battlemetricsId);
        }
    },

    sendDiscordCommandResponseMessage: async function (rustplus, client, message, response) {
        const content = {
            embeds: [DiscordEmbeds.getDiscordCommandResponseEmbed(rustplus, response)]
        }

        await client.messageReply(message, content);
    },

    sendCredentialsShowMessage: async function (interaction) {
        const content = {
            embeds: [await DiscordEmbeds.getCredentialsShowEmbed(interaction.guildId)],
            ephemeral: true
        }

        await Client.client.interactionEditReply(interaction, content);
    },

    sendItemAvailableInVendingMachineMessage: async function (rustplus, str) {
        const instance = Client.client.getInstance(rustplus.guildId);

        const content = {
            embeds: [DiscordEmbeds.getItemAvailableVendingMachineEmbed(
                rustplus.guildId, rustplus.serverId, str
            )]
        }

        await module.exports.sendMessage(rustplus.guildId, content, null, instance.channelId.activity);
    },

    sendHelpMessage: async function (interaction) {
        const content = {
            embeds: [DiscordEmbeds.getHelpEmbed(interaction.guildId)],
            components: DiscordButtons.getHelpButtons(),
            ephemeral: true
        }

        await Client.client.interactionReply(interaction, content);
    },

    sendCctvMessage: async function (interaction, monument, cctvCodes, dynamic) {
        const content = {
            embeds: [DiscordEmbeds.getCctvEmbed(interaction.guildId, monument, cctvCodes, dynamic)],
            ephemeral: true
        }

        await Client.client.interactionReply(interaction, content);
    },

    sendUptimeMessage: async function (interaction, uptime) {
        const content = {
            embeds: [DiscordEmbeds.getUptimeEmbed(interaction.guildId, uptime)],
            ephemeral: true
        }

        await Client.client.interactionEditReply(interaction, content);
    },

    sendVoiceMessage: async function (interaction, state) {
        const content = {
            embeds: [DiscordEmbeds.getVoiceEmbed(interaction.guildId, state)],
            ephemeral: true
        }

        await Client.client.interactionEditReply(interaction, content);
    },

    sendCraftMessage: async function (interaction, craftDetails, quantity) {
        const content = {
            embeds: [DiscordEmbeds.getCraftEmbed(interaction.guildId, craftDetails, quantity)],
            ephemeral: true
        }

        await Client.client.interactionEditReply(interaction, content);
    },

    sendResearchMessage: async function (interaction, researchDetails) {
        const content = {
            embeds: [DiscordEmbeds.getResearchEmbed(interaction.guildId, researchDetails)],
            ephemeral: true
        }

        await Client.client.interactionEditReply(interaction, content);
    },

    sendRecycleMessage: async function (interaction, recycleDetails, quantity, recyclerType) {
        const content = {
            embeds: [DiscordEmbeds.getRecycleEmbed(interaction.guildId, recycleDetails, quantity, recyclerType)],
            ephemeral: true
        }

        await Client.client.interactionEditReply(interaction, content);
    },

    sendBattlemetricsEventMessage: async function (guildId, battlemetricsId, title, description, fields = null, everyone = false) {
        const instance = Client.client.getInstance(guildId);

        const content = {
            embeds: [DiscordEmbeds.getBattlemetricsEventEmbed(guildId, battlemetricsId, title, description, fields)]
        }

        if (everyone) {
            content.content = '@everyone';
        }

        await module.exports.sendMessage(guildId, content, null, instance.channelId.activity);
    },

    sendItemMessage: async function (interaction, itemName, itemId, type) {
        const content = {
            embeds: [DiscordEmbeds.getItemEmbed(interaction.guildId, itemName, itemId, type)],
            ephemeral: true
        }

        await Client.client.interactionEditReply(interaction, content);
    },
}

/*
    Sends (or edits) one of the messages of the information channel and stores its id in the instance. A message
    that does not exist anymore is posted again by sendMessage, the id of the section is then replaced.
*/
/*
    What the information messages showed last: `${guildId}:${messageType}` -> { messageId, signature, files }.
    The information step edits four messages every minute; most rounds nothing changed, and every edit uploaded the
    logo of its embed again. An unchanged message is not edited at all now, and an edit of the same message leaves
    its attachments alone (Discord keeps them when the edit names none).
*/
const informationSent = new Object();
const INFORMATION_RECHECK_MS = 10 * 60 * 1000;

function embedJson(embed) {
    const json = embed && typeof embed.toJSON === 'function' ? embed.toJSON() : Object.assign({}, embed);
    /* The time of the edit is no change of the content. */
    delete json.timestamp;
    return json;
}

function fileNames(content) {
    return (content.files || []).map((file) => {
        const source = file && (file.name || file.attachment);
        return Path.basename(`${source}`);
    }).join('|');
}

/* Only messages with embeds can be compared, the map message changes with its image. */
function informationSignature(content) {
    if (!Array.isArray(content.embeds) || content.embeds.length === 0) return null;

    return JSON.stringify({
        content: content.content || null,
        embeds: content.embeds.map(embedJson),
        files: fileNames(content)
    });
}

async function sendInformationMessage(guildId, messageType, content) {
    const instance = Client.client.getInstance(guildId);
    const previousId = instance.informationMessageId[messageType];
    const key = `${guildId}:${messageType}`;
    const last = informationSent[key];
    const signature = informationSignature(content);
    const files = fileNames(content);

    let toSend = content;
    if (previousId && last && last.messageId === previousId && signature !== null) {
        /*
            Unchanged: no edit - but at least every INFORMATION_RECHECK_MS one, which also brings back a message that
            was deleted by hand (sendMessage posts it again when the stored one is gone).
        */
        if (last.signature === signature && Date.now() - last.sentMs < INFORMATION_RECHECK_MS) return;

        /* Same message, same logo: the attachment that is there stays. */
        if (files !== '' && last.files === files) {
            toSend = Object.assign({}, content);
            delete toSend.files;
        }
    }

    let message = await module.exports.sendMessage(guildId, toSend, previousId, instance.channelId.information);

    /* The message was gone and posted again without its logo: one more edit attaches it. */
    if (message && message.id !== previousId && toSend !== content) {
        message = await module.exports.sendMessage(guildId, content, message.id, instance.channelId.information) ||
            message;
    }

    if (!message) return;

    informationSent[key] = { messageId: message.id, signature: signature, files: files, sentMs: Date.now() };

    if (message.id === previousId) return;

    instance.informationMessageId[messageType] = message.id;
    Client.client.setInstance(guildId, instance);
}

/*
    Every information channel message is created, edited and deleted through the functions above and they all read
    and write the same message ids in the instance. Running them concurrently (for example when two toggles are
    clicked right after each other, or when a toggle is clicked while the information cycle runs) can therefore
    create duplicate messages. Serialize these operations per guild to prevent that.
*/
const informationMessageQueues = new Object();
const informationMessageOperationsUnlocked = new Object();

/*
    The queue waits for each operation at most this long. One operation that never finished (a request without an
    answer) used to hold the queue of its guild forever: every later information update waited behind it, and so did
    the connect flow (rustplusEvents/connected.js posts the map) - measured: five hours without a single poll after a
    reconnect. The operation keeps running, the queue moves on.
*/
const INFORMATION_MESSAGE_OPERATION_TIMEOUT_MS = 60 * 1000;

function queueInformationMessageOperation(guildId, operation, label = 'an information message operation') {
    const previous = informationMessageQueues[guildId] || Promise.resolve();

    const current = previous
        .catch(() => undefined)
        .then(() => WithTimeout.withTimeout(operation(), module.exports.INFORMATION_MESSAGE_OPERATION_TIMEOUT_MS,
            label));

    informationMessageQueues[guildId] = current.catch((e) => {
        if (e && e.code === 'ESTEPTIMEOUT') {
            Client.client.log(Client.client.intlGet(null, 'warningCap'),
                `${e.message} The information messages of ${guildId} go on without it.`, 'warn');
        }
    });

    return current;
}

const informationMessageOperations = [
    'sendInformationMapMessage',
    'sendUpdateMapInformationMessage',
    'sendUpdateServerInformationMessage',
    'sendUpdateEventInformationMessage',
    'sendUpdateMonumentInformationMessage',
    'sendUpdateTeamInformationMessage',
    'sendUpdateBattlemetricsOnlinePlayersInformationMessage',
    'deleteInformationMessage',
    'ensureInformationMessageOrder'
];

for (const operation of informationMessageOperations) {
    if (typeof module.exports[operation] !== 'function') continue;

    informationMessageOperationsUnlocked[operation] = module.exports[operation];

    module.exports[operation] = async function (...args) {
        const guildId = (typeof args[0] === 'string') ? args[0] : (args[0] ? args[0].guildId : null);

        /* Without a guild there is nothing to serialize. */
        if (guildId === null) return informationMessageOperationsUnlocked[operation].apply(module.exports, args);

        return queueInformationMessageOperation(guildId, () =>
            informationMessageOperationsUnlocked[operation].apply(module.exports, args), operation);
    };
}

/* Exported so a test can shorten it. */
module.exports.INFORMATION_MESSAGE_OPERATION_TIMEOUT_MS = INFORMATION_MESSAGE_OPERATION_TIMEOUT_MS;
module.exports.SEND_MESSAGE_TIMEOUT_MS = SEND_MESSAGE_TIMEOUT_MS;