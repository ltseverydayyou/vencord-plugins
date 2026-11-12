import definePlugin from "@utils/types";
import { filters, find } from "@webpack";
import { ApplicationStreamingStore, ChannelStore, FluxDispatcher, GuildChannelStore, RestAPI, RunningGameStore, SelectedChannelStore } from "@webpack/common";

import { Runner } from "./runner";
import "./style.css";

function findByMethods(...props: string[]) {
    return find(filters.byProps(...props), { isIndirect: true });
}

const stores: Record<string, () => unknown> = {
    QuestsStore: () => findByMethods("getQuest", "quests"),
    RunningGameStore: () => RunningGameStore ?? findByMethods("getRunningGames", "getGameForPID"),
    ApplicationStreamingStore: () => ApplicationStreamingStore ?? findByMethods("getStreamerActiveStreamMetadata"),
    ChannelStore: () => ChannelStore ?? findByMethods("getAllThreadsForParent", "getSortedPrivateChannels"),
    GuildChannelStore: () => GuildChannelStore ?? findByMethods("getSFWDefaultChannel", "getAllGuilds"),
    SelectedChannelStore: () => SelectedChannelStore
};

let runner: Runner | null = null;
let watch: MutationObserver | null = null;
let frame = 0;
let root: HTMLDivElement | null = null;
let button: HTMLButtonElement | null = null;
let state: HTMLSpanElement | null = null;
let status: HTMLSpanElement | null = null;

function update() {
    if (!runner || !root || !button || !state || !status) return;
    const view = runner.view;
    button.setAttribute("aria-checked", String(view.active));
    button.disabled = view.busy && !view.active;
    button.title = view.active ? "Stop the current quest and restore normal activity." : "Run accepted, unfinished quests.";
    const label = view.active ? "ON" : "OFF";
    if (state.textContent !== label) state.textContent = label;
    const info = view.active && view.target
        ? `${view.name} · ${view.value}/${view.target}s · ${view.info}`
        : view.info;
    if (status.textContent !== info) status.textContent = info;
    status.title = info;
}

function host(): Element | null {
    if (!/^\/(?:quest-home|quests)(?:\/|$)/.test(location.pathname)) return null;
    const header = document.querySelector('section[class*="headerBar"]');
    const bar = header?.querySelector('[class*="toolbar"]');
    if (bar) return bar;
    const tabs = document.querySelector('[role="tablist"]');
    if (tabs) return tabs.closest("section")?.querySelector('[class*="toolbar"]') ?? tabs.parentElement;
    const tab = [...document.querySelectorAll('button, [role="tab"], a')].find(el =>
        el.textContent?.trim() === "All Quests" || el.textContent?.trim() === "Claimed Quests"
    );
    return tab?.parentElement?.parentElement ?? null;
}

function mount() {
    frame = 0;
    const parent = host();
    if (!parent) {
        root?.remove();
        return;
    }
    if (!root) {
        root = document.createElement("div");
        root.className = "vc-quest-runner";
        button = document.createElement("button");
        button.type = "button";
        button.className = "vc-quest-runner-toggle";
        button.setAttribute("role", "switch");
        button.setAttribute("aria-label", "Auto Quests");
        const label = document.createElement("span");
        label.textContent = "Auto Quests";
        state = document.createElement("span");
        state.className = "vc-quest-runner-state";
        button.append(label, state);
        button.addEventListener("click", () => {
            if (!runner) return;
            if (runner.view.active) runner.stop();
            else void runner.start();
        });
        status = document.createElement("span");
        status.className = "vc-quest-runner-status";
        status.setAttribute("role", "status");
        root.append(button, status);
    }
    if (root.parentElement !== parent) parent.prepend(root);
    update();
}

function schedule() {
    if (!frame) frame = requestAnimationFrame(mount);
}

function observe() {
    watch?.disconnect();
    watch = new MutationObserver(records => {
        if (records.some(record =>
            !root?.contains(record.target) &&
            (record.addedNodes.length || record.removedNodes.length)
        )) schedule();
    });
    watch.observe(document.body, { childList: true, subtree: true });
    window.addEventListener("popstate", schedule);
    schedule();
}

export default definePlugin({
    name: "QuestRunner",
    description: "Adds an Auto Quests toggle to the Quests page for your accepted, unfinished quests.",
    authors: [{ name: "Vyperia", id: 641335879381680129n }],

    start() {
        runner = new Runner({
            api: RestAPI,
            flux: FluxDispatcher,
            store: name => stores[name]?.(),
            desktop: () => typeof DiscordNative !== "undefined",
            changed: update
        });
        if (document.body) observe();
        else document.addEventListener("DOMContentLoaded", observe, { once: true });
    },

    stop() {
        runner?.stop();
        runner = null;
        document.removeEventListener("DOMContentLoaded", observe);
        window.removeEventListener("popstate", schedule);
        watch?.disconnect();
        watch = null;
        if (frame) cancelAnimationFrame(frame);
        frame = 0;
        root?.remove();
        root = null;
        button = null;
        state = null;
        status = null;
    }
});
