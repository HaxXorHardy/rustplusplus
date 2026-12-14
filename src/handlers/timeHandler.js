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

module.exports = {
    handler: function (rustplus, client, time) {
        /* Check time changes */
        module.exports.checkChanges(rustplus, client, time);
    },

    checkChanges: function (rustplus, client, time) {
        if (rustplus.time.timeTillActive) return;

        /*
            The real time since the last call, not one polling interval: a skipped or slow poll made the measured
            time till day/night too short.
        */
        const nowMs = Date.now();
        const lastMs = rustplus.timeHandlerLastMs;
        rustplus.timeHandlerLastMs = nowMs;
        const elapsedSeconds = (Number.isFinite(lastMs) && nowMs > lastMs) ?
            (nowMs - lastMs) / 1000 : client.pollingIntervalMs / 1000;

        const prevTime = rustplus.time.time;
        const newTime = time.time;

        if (rustplus.isFirstPoll) {
            rustplus.time.startTime = newTime;
            rustplus.startTimeObject[newTime] = 0;
            return;
        }

        const distance = (prevTime > newTime) ? (24 - prevTime) + newTime : newTime - prevTime;

        /*
            The in-game hours that passed are compared with the hours the elapsed real time should bring (the formula of
            the official app). The time is asked every 67 s: on a server with a short day that is more than one in-game
            hour, which used to count as a skipped night.
        */
        const dayLengthMinutes = Number(time.dayLengthMinutes) > 0 ? Number(time.dayLengthMinutes) : 60;
        const timeScale = Number(time.timeScale) > 0 ? Number(time.timeScale) : 1;
        const expectedHours = elapsedSeconds * (1440 / dayLengthMinutes) * timeScale / 3600;
        if (distance > Math.max(1, 2 * expectedHours)) {
            /* Too big of a jump for a normal server, might have been a skip night server */
            rustplus.log(client.intlGet(null, 'errorCap'), client.intlGet(null, 'invalidTimeDistance', {
                distance: distance,
                prevTime: prevTime,
                newTime: newTime
            }), 'error');
            rustplus.passedFirstSunriseOrSunset = false;
            rustplus.time.startTime = newTime;
            rustplus.time.timeTillDay = new Object();
            rustplus.time.timeTillNight = new Object();
            rustplus.startTimeObject = new Object();
            rustplus.startTimeObject[newTime] = 0;
            return;
        }

        if (!rustplus.passedFirstSunriseOrSunset) {
            const a = (rustplus.time.startTime >= time.sunrise && rustplus.time.startTime < time.sunset) &&
                (newTime >= time.sunset || newTime < time.sunrise);
            const b = (rustplus.time.startTime >= time.sunset || rustplus.time.startTime < time.sunrise) &&
                (newTime >= time.sunrise && newTime < time.sunset);

            for (const id in rustplus.startTimeObject) {
                rustplus.startTimeObject[id] += elapsedSeconds;
            }

            if (a || b) {
                rustplus.passedFirstSunriseOrSunset = true;
            }
            else {
                rustplus.startTimeObject[newTime] = 0;
                return;
            }
        }

        const a = newTime > rustplus.time.startTime && prevTime < rustplus.time.startTime && newTime > prevTime;
        const b = newTime < rustplus.time.startTime && prevTime < rustplus.time.startTime && newTime < prevTime;
        const c = newTime > rustplus.time.startTime && prevTime > rustplus.time.startTime && newTime < prevTime;

        /* If 24 hours in-game time have passed */
        if (a || b || c) {
            /* Merge startTimeObject with correct object */
            let highestValue = 0;
            for (const id in rustplus.startTimeObject) {
                if (rustplus.startTimeObject[id] > highestValue) {
                    highestValue = rustplus.startTimeObject[id];
                }
            }

            if (rustplus.time.startTime >= time.sunrise && rustplus.time.startTime < time.sunset) {
                for (const id in rustplus.time.timeTillNight) {
                    rustplus.time.timeTillNight[id] += highestValue;
                }

                rustplus.time.timeTillNight = Object.assign(rustplus.startTimeObject, rustplus.time.timeTillNight);
            }
            else {
                for (const id in rustplus.time.timeTillDay) {
                    rustplus.time.timeTillDay[id] += highestValue;
                }

                rustplus.time.timeTillDay = Object.assign(rustplus.startTimeObject, rustplus.time.timeTillDay);
            }

            rustplus.time.timeTillActive = true;

            const instance = client.getInstance(rustplus.guildId);

            instance.serverList[rustplus.serverId].timeTillDay = rustplus.time.timeTillDay;
            instance.serverList[rustplus.serverId].timeTillNight = rustplus.time.timeTillNight;
            client.setInstance(rustplus.guildId, instance);

            rustplus.log(client.intlGet(null, 'timeCap'), client.intlGet(null, '24HoursInGameTimePassed'));
            return;
        }

        if (newTime >= time.sunrise && newTime < time.sunset) { /* It's Day */
            for (const id in rustplus.time.timeTillNight) {
                rustplus.time.timeTillNight[id] += elapsedSeconds;
            }

            rustplus.time.timeTillNight[newTime] = 0;
        }
        else { /* It's Night */
            for (const id in rustplus.time.timeTillDay) {
                rustplus.time.timeTillDay[id] += elapsedSeconds;
            }

            rustplus.time.timeTillDay[newTime] = 0;
        }
    }
}