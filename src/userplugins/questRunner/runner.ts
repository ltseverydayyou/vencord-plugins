export const tasks = ["WATCH_VIDEO", "PLAY_ON_DESKTOP", "STREAM_ON_DESKTOP", "PLAY_ACTIVITY", "WATCH_VIDEO_ON_MOBILE"] as const;

type Task = typeof tasks[number];
type Deps = {
    api: any;
    flux: any;
    store: (name: string) => any;
    desktop: () => boolean;
    changed: () => void;
};

export type View = {
    active: boolean;
    busy: boolean;
    name: string;
    info: string;
    value: number;
    target: number;
    done: number;
    total: number;
};

function check(signal: AbortSignal) {
    if (signal.aborted) throw new DOMException("Stopped", "AbortError");
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
    check(signal);
    return new Promise((resolve, reject) => {
        const stop = () => {
            clearTimeout(timer);
            reject(new DOMException("Stopped", "AbortError"));
        };
        const timer = setTimeout(() => {
            signal.removeEventListener("abort", stop);
            resolve();
        }, ms);
        signal.addEventListener("abort", stop, { once: true });
    });
}

function taskList(quest: any) {
    return (quest.config?.taskConfig ?? quest.config?.taskConfigV2)?.tasks;
}

function value(status: any, task: Task, legacy = false) {
    const progress = status?.progress?.[task]?.value;
    const done = Number((legacy ? status?.streamProgressSeconds ?? progress : progress) ?? 0);
    return Number.isFinite(done) ? Math.max(0, done) : 0;
}

function checkQuest(quest: any, signal: AbortSignal) {
    check(signal);
    if (new Date(quest.config.expiresAt).getTime() <= Date.now()) throw new Error("This quest has expired.");
}

function patch(obj: any, key: string, hook: (...args: any[]) => any) {
    const desc = Object.getOwnPropertyDescriptor(obj, key);
    obj[key] = hook;
    return () => {
        if (obj[key] !== hook) return;
        if (desc) Object.defineProperty(obj, key, desc);
        else delete obj[key];
    };
}

export class Runner {
    readonly view: View = {
        active: false, busy: false, name: "", info: "Ready",
        value: 0, target: 0, done: 0, total: 0
    };

    private ctrl: AbortController | null = null;
    private job: Promise<void> | null = null;
    private clean: (() => void) | null = null;

    constructor(private readonly deps: Deps) { }

    private update(data: Partial<View>) {
        Object.assign(this.view, data);
        this.deps.changed();
    }

    private store(name: string) {
        const store = this.deps.store(name);
        if (!store) throw new Error(name + " is not ready. Reopen Quests and try again.");
        return store;
    }

    private progress(done: number) {
        this.update({ value: Math.min(this.view.target, Math.max(this.view.value, Math.floor(done))) });
    }

    start(): Promise<void> {
        if (this.job) return this.job;
        const ctrl = new AbortController();
        this.ctrl = ctrl;
        this.update({ active: true, busy: true, name: "", info: "Checking quests...", value: 0, target: 0, done: 0, total: 0 });
        this.job = this.run(ctrl.signal).catch(error => {
            if (!ctrl.signal.aborted) {
                console.error("[QuestRunner]", error);
                this.update({ info: error instanceof Error ? error.message : "Could not start quests." });
            }
        }).finally(() => {
            this.clean?.();
            this.clean = null;
            this.ctrl = null;
            this.job = null;
            this.update({ active: false, busy: false, ...(ctrl.signal.aborted ? { info: "Stopped" } : {}) });
        });
        return this.job;
    }

    stop() {
        if (!this.ctrl || this.ctrl.signal.aborted) return;
        this.update({ active: false, info: "Stopping..." });
        this.ctrl.abort();
        this.clean?.();
        this.clean = null;
    }

    private async run(signal: AbortSignal) {
        const store = this.store("QuestsStore");
        const items = store.quests;
        if (!items?.values) throw new Error("The quest list is not ready. Reopen Quests and try again.");
        const eligible = (quest: any) =>
            quest.userStatus?.enrolledAt &&
            !quest.userStatus?.completedAt &&
            new Date(quest.config?.expiresAt).getTime() > Date.now();
        const queue = [...items.values()].filter(quest =>
            eligible(quest) && tasks.some(task => taskList(quest)?.[task] != null)
        );
        this.update({ total: queue.length });
        if (!queue.length) {
            this.update({ info: "No accepted, unfinished quests." });
            return;
        }

        let failed = 0;
        while (queue.length) {
            check(signal);
            const item = queue.pop();
            const quest = store.getQuest(item.id) ?? item;
            if (!eligible(quest)) continue;
            const list = taskList(quest);
            const task = tasks.find(key => list?.[key] != null);
            if (!task) continue;
            const data = list[task];
            const target = Number(data.target);
            if (!Number.isFinite(target) || target <= 0) {
                failed++;
                continue;
            }
            const legacy = quest.config.configVersion === 1 && (task === "PLAY_ON_DESKTOP" || task === "STREAM_ON_DESKTOP");
            this.update({
                name: quest.config.messages?.questName ?? quest.config.application?.name ?? "Quest",
                info: "Working...", value: Math.min(target, value(quest.userStatus, task, legacy)), target
            });
            try {
                if (task === "WATCH_VIDEO" || task === "WATCH_VIDEO_ON_MOBILE") {
                    await this.video(quest, task, signal);
                } else if (task === "PLAY_ACTIVITY") {
                    await this.activity(quest, signal);
                } else {
                    if (!this.deps.desktop()) throw new Error("Use the Discord desktop app for this quest.");
                    const appId = quest.config.application?.id ?? data.applications?.[0]?.id;
                    if (!appId) throw new Error("This quest has no application ID.");
                    if (task === "PLAY_ON_DESKTOP") await this.game(quest, appId, signal);
                    else await this.stream(quest, appId, signal);
                }
                check(signal);
                this.update({ done: this.view.done + 1 });
            } catch (error) {
                check(signal);
                failed++;
                console.error("[QuestRunner]", this.view.name, error);
                this.update({ info: error instanceof Error ? error.message : "Could not finish this quest." });
            } finally {
                this.clean?.();
                this.clean = null;
            }
        }
        this.update({
            info: failed
                ? `Finished ${this.view.done}/${this.view.total}. ${failed} failed; see the console.`
                : `Finished ${this.view.done} quest${this.view.done === 1 ? "" : "s"}. Claim your rewards.`
        });
    }

    private async video(quest: any, task: Task, signal: AbortSignal) {
        const { api } = this.deps;
        const speed = 7;
        let done = value(quest.userStatus, task);
        let complete = false;
        this.update({ info: "Video quest" });
        while (done < this.view.target) {
            const remaining = Math.min(speed, this.view.target - done);
            await pause(remaining * 1000, signal);
            checkQuest(quest, signal);
            const stamp = Math.min(this.view.target, done + speed + Math.random());
            const res = await api.post({ url: `/quests/${quest.id}/video-progress`, body: { timestamp: stamp } });
            check(signal);
            complete = res.body?.completed_at != null;
            done = Math.min(this.view.target, done + speed);
            this.progress(done);
            if (complete) break;
        }
        if (!complete) {
            checkQuest(quest, signal);
            const res = await api.post({ url: `/quests/${quest.id}/video-progress`, body: { timestamp: this.view.target } });
            check(signal);
            complete = res.body?.completed_at != null || !!this.store("QuestsStore").getQuest(quest.id)?.userStatus?.completedAt;
        }
        if (!complete) throw new Error("Discord has not confirmed video completion. Try this quest again.");
        this.progress(this.view.target);
    }

    private async activity(quest: any, signal: AbortSignal) {
        const selected = this.deps.store("SelectedChannelStore")?.getVoiceChannelId?.();
        let chan = selected ?? this.deps.store("ChannelStore")?.getSortedPrivateChannels?.()?.[0]?.id;
        if (!chan) {
            const guilds = this.deps.store("GuildChannelStore")?.getAllGuilds?.() ?? {};
            const guild: any = Object.values(guilds).find((entry: any) => entry?.VOCAL?.[0]?.channel?.id);
            chan = guild?.VOCAL[0].channel.id;
        }
        if (!chan) throw new Error("Open a DM or join a voice channel, then try again.");
        const key = `call:${chan}:1`;
        this.update({ info: "Activity quest" });
        while (true) {
            checkQuest(quest, signal);
            const res = await this.deps.api.post({
                url: `/quests/${quest.id}/heartbeat`, body: { stream_key: key, terminal: false }
            });
            check(signal);
            const done = Number(res.body?.progress?.PLAY_ACTIVITY?.value);
            const complete = res.body?.completed_at != null;
            if (!complete && !Number.isFinite(done)) throw new Error("Discord returned no activity progress.");
            this.progress(complete ? this.view.target : done);
            await pause(20000, signal);
            if (complete || done >= this.view.target) {
                checkQuest(quest, signal);
                await this.deps.api.post({
                    url: `/quests/${quest.id}/heartbeat`, body: { stream_key: key, terminal: true }
                });
                check(signal);
                break;
            }
        }
    }

    private scope(signal: AbortSignal) {
        const items: (() => void)[] = [];
        let ended = false;
        const clean = () => {
            if (ended) return;
            ended = true;
            signal.removeEventListener("abort", clean);
            for (const fn of items.reverse()) {
                try { fn(); } catch (error) { console.error("[QuestRunner] Cleanup", error); }
            }
        };
        this.clean = clean;
        signal.addEventListener("abort", clean, { once: true });
        return items;
    }

    private beat(quest: any, task: Task, signal: AbortSignal, start?: () => unknown) {
        check(signal);
        const flux = this.deps.flux;
        const quests = this.store("QuestsStore");
        const event = "QUESTS_SEND_HEARTBEAT_SUCCESS";
        const legacy = quest.config.configVersion === 1;
        const expires = new Date(quest.config.expiresAt).getTime();
        return new Promise<void>((resolve, reject) => {
            let settled = false;
            let timer: ReturnType<typeof setTimeout>;
            const finish = (error?: unknown) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                signal.removeEventListener("abort", stop);
                try { flux.unsubscribe(event, onBeat); } catch (err) { console.error("[QuestRunner] Cleanup", err); }
                if (error === undefined) resolve();
                else reject(error);
            };
            const stop = () => finish(new DOMException("Stopped", "AbortError"));
            const onBeat = (data: any) => {
                if (settled || signal.aborted) return;
                try {
                    const status = data?.userStatus;
                    const id = data?.questId ?? data?.quest_id ?? data?.quest?.id ?? status?.questId ?? status?.quest_id;
                    if (id != null && String(id) !== String(quest.id)) return;
                    const live = quests.getQuest(quest.id)?.userStatus;
                    const matches = status?.progress?.[task]?.value != null || (legacy && status?.streamProgressSeconds != null);
                    const current = id != null || matches ? status : undefined;
                    const done = Math.max(value(live, task, legacy), value(current, task, legacy));
                    const complete = live?.completedAt || current?.completedAt;
                    this.progress(complete ? this.view.target : done);
                    if (complete || done >= this.view.target) finish();
                } catch (error) {
                    finish(error ?? new Error("Could not read quest progress."));
                }
            };
            const expire = () => {
                const left = expires - Date.now();
                if (left > 0) timer = setTimeout(expire, Math.min(left, 2147483647));
                else finish(new Error("This quest has expired."));
            };
            signal.addEventListener("abort", stop, { once: true });
            try {
                flux.subscribe(event, onBeat);
                if (!settled) expire();
            } catch (error) {
                finish(error);
            }
            if (start && !settled) {
                void Promise.resolve().then(() => {
                    check(signal);
                    return start();
                }).catch(error => finish(error ?? new Error("Could not start this quest.")));
            }
        });
    }

    private async game(quest: any, appId: string, signal: AbortSignal) {
        const res = await this.deps.api.get({ url: `/applications/public?application_ids=${appId}` });
        checkQuest(quest, signal);
        const app = res.body?.[0];
        if (!app?.name) throw new Error("Discord returned no application details.");
        const store = this.store("RunningGameStore");
        const oldGames = store.getRunningGames;
        const real = oldGames.call(store);
        const pid = Math.floor(Math.random() * 30000) + 1000;
        const exe = app.executables?.find((item: any) => item.os === "win32")?.name?.replace(">", "") ?? app.name.replace(/[\/\\:*?"<>|]/g, "");
        const fake = {
            cmdLine: `C:\\Program Files\\${app.name}\\${exe}`, exeName: exe,
            exePath: `c:/program files/${app.name.toLowerCase()}/${exe}`,
            hidden: false, isLauncher: false, id: appId, name: app.name,
            pid, pidPath: [pid], processName: app.name, start: Date.now()
        };
        const games = [fake];
        const clean = this.scope(signal);
        const restore = () => {
            const games = oldGames.call(store);
            void Promise.resolve(this.deps.flux.dispatch({ type: "RUNNING_GAMES_CHANGE", removed: [fake], added: games, games }))
                .catch(error => console.error("[QuestRunner] Cleanup", error));
        };
        clean.push(restore);
        clean.push(patch(store, "getRunningGames", () => games));
        clean.push(patch(store, "getGameForPID", (id: number) => id === pid ? fake : undefined));
        this.update({ info: "Playing " + app.name });
        await this.beat(quest, "PLAY_ON_DESKTOP", signal, () =>
            this.deps.flux.dispatch({ type: "RUNNING_GAMES_CHANGE", removed: real, added: games, games })
        );
    }

    private async stream(quest: any, appId: string, signal: AbortSignal) {
        checkQuest(quest, signal);
        const store = this.store("ApplicationStreamingStore");
        const pid = Math.floor(Math.random() * 30000) + 1000;
        const clean = this.scope(signal);
        clean.push(patch(store, "getStreamerActiveStreamMetadata", () => ({ id: appId, pid, sourceName: null })));
        this.update({ info: "Stream any window in voice with at least one other person." });
        await this.beat(quest, "STREAM_ON_DESKTOP", signal);
    }
}
