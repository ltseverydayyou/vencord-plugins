import { addGlobalContextMenuPatch, removeGlobalContextMenuPatch } from "@api/ContextMenu";
import { definePluginSettings } from "@api/Settings";
import definePlugin, { OptionType } from "@utils/types";
import { findStore } from "@webpack";
import { ChannelStore, MediaEngineStore, Menu, React, SelectedChannelStore, UserStore, VoiceStateStore } from "@webpack/common";

import "./style.css";

type Send = (...args: any[]) => unknown;

type Sock = {
    send: Send;
};

type Gate = {
    getSocket: () => Sock | null;
};

type Packet = {
    guild_id: string | null;
    channel_id: string;
    self_mute: boolean;
    self_deaf: boolean;
    self_video?: boolean;
    [key: string]: any;
};

const settings = definePluginSettings({
    fakeMute: {
        type: OptionType.BOOLEAN,
        description: "Appear muted to others without muting your local microphone.",
        default: false,
        onChange: requestSync
    },
    fakeDeaf: {
        type: OptionType.BOOLEAN,
        description: "Appear deafened to others without disabling local audio. Also shows the muted icon.",
        default: false,
        onChange: requestSync
    }
});

let sock: Sock | null = null;
let prior: PropertyDescriptor | undefined;
let raw: Send | null = null;
let hook: Send | null = null;
let last: Packet | null = null;
let timer: ReturnType<typeof setInterval> | null = null;
let pending: ReturnType<typeof setTimeout> | null = null;
let internal = false;
let forceReal = false;
let rewritten = 0;
let status = "off";

function gateway(): Gate | null {
    try {
        const gate = findStore("GatewayConnectionStore") as Gate | null;
        return typeof gate?.getSocket === "function" ? gate : null;
    } catch {
        return null;
    }
}

function active() {
    return (settings.store.fakeMute || settings.store.fakeDeaf) && !forceReal;
}

function packet(): Packet | null {
    const userId = UserStore.getCurrentUser()?.id;
    const voice = userId ? VoiceStateStore.getVoiceStateForUser(userId) : null;
    const id = SelectedChannelStore.getVoiceChannelId() || voice?.channelId;
    if (!id || (!VoiceStateStore.isCurrentClientInVoiceChannel() && voice?.channelId !== id))
        return null;

    const channel = ChannelStore.getChannel(id);
    if (!channel) return null;

    const guild = channel.guild_id ?? voice?.guildId ?? null;
    const saved = last?.channel_id === id && last.guild_id === guild ? last : null;
    const mic = MediaEngineStore.isSelfMute();
    const deaf = MediaEngineStore.isSelfDeaf();

    return {
        ...saved,
        guild_id: guild,
        channel_id: id,
        self_mute: mic,
        self_deaf: deaf,
        self_video: saved?.self_video ?? voice?.selfVideo ?? false
    };
}

function detach() {
    if (sock && hook && sock.send === hook) {
        try {
            if (prior) Object.defineProperty(sock, "send", prior);
            else Reflect.deleteProperty(sock, "send");
        } catch {
            if (raw) {
                try { sock.send = raw; } catch { }
            }
        }
    }
    sock = null;
    prior = undefined;
    raw = null;
    hook = null;
}

function attach(next: Sock): boolean {
    if (sock === next && hook && next.send === hook) return true;
    if (sock) detach();

    const old = next.send;
    if (typeof old !== "function") return false;

    const desc = Object.getOwnPropertyDescriptor(next, "send");
    if (desc && !desc.configurable && !desc.writable) return false;

    const wrap: Send = function (this: Sock, ...args: any[]) {
        if (this === next && args[0] === 4) {
            const data = args[1];
            if (data && typeof data === "object" &&
                typeof data.channel_id === "string" &&
                typeof data.self_mute === "boolean" &&
                typeof data.self_deaf === "boolean") {
                if (!internal) last = { ...data };
                if (active()) {
                    args[1] = {
                        ...data,
                        self_mute: data.self_mute || settings.store.fakeMute || settings.store.fakeDeaf,
                        self_deaf: data.self_deaf || settings.store.fakeDeaf
                    };
                    rewritten++;
                }
            }
        }
        return Reflect.apply(old, this, args);
    };

    try {
        Object.defineProperty(next, "send", {
            configurable: true,
            writable: true,
            ...(desc?.enumerable !== undefined ? { enumerable: desc.enumerable } : {}),
            value: wrap
        });
        if (next.send !== wrap) return false;
    } catch {
        if (!desc?.writable) return false;
        try {
            next.send = wrap;
            if (next.send !== wrap) return false;
        } catch {
            return false;
        }
    }

    sock = next;
    raw = old;
    prior = desc;
    hook = wrap;
    return true;
}

function resend(): boolean {
    if (!sock || sock.send !== hook) return false;
    const data = packet();
    if (!data) return false;
    try {
        internal = true;
        sock.send(4, data);
        status = active() ? "Voice update sent" : "Real voice state restored";
        updateQuick();
        return true;
    } catch (err) {
        status = "Voice update failed";
        updateQuick();
        console.warn("[FakeVoice]", err);
        return false;
    } finally {
        internal = false;
    }
}

function sync() {
    const gate = gateway();
    const next = gate?.getSocket();

    if (!next) {
        detach();
        status = active() ? "Waiting for Discord connection" : "off";
        updateQuick();
        return;
    }

    const wasHooked = sock === next && hook !== null && next.send === hook;

    if (!active()) {
        if (wasHooked) resend();
        detach();
        status = "off";
        updateQuick();
        return;
    }

    if (!attach(next)) {
        status = "Gateway hook unavailable";
        updateQuick();
        return;
    }

    if (!wasHooked) {
        status = "Waiting for voice channel";
        resend();
        updateQuick();
    }
}

function requestSync() {
    updateQuick();
    if (pending !== null) clearTimeout(pending);
    pending = setTimeout(() => {
        pending = null;
        sync();
        if (active() && sock) resend();
    }, 0);
}

type VoiceKey = "fakeMute" | "fakeDeaf";

let watch: MutationObserver | null = null;
let frame = 0;

function updateQuick() {
    document.querySelectorAll<HTMLElement>(".vc-fakevoice-status").forEach(el => {
        el.textContent = status === "off" ? "Not enabled" : status;
    });
    document.querySelectorAll<HTMLButtonElement>(".vc-fakevoice-quick [data-key]").forEach(btn => {
        const key = btn.dataset.key as VoiceKey;
        btn.setAttribute("aria-checked", String(settings.store[key]));
        btn.classList.toggle("vc-fakevoice-on", settings.store[key]);
        const state = btn.querySelector<HTMLElement>(".vc-fakevoice-state");
        if (state) state.textContent = settings.store[key] ? "On" : "Off";
    });
}

function setVoice(key: VoiceKey) {
    settings.store[key] = !settings.store[key];
    requestSync();
}

function makeQuick() {
    const host = document.createElement("div");
    host.className = "vc-fakevoice-quick";
    for (const [key, name] of [["fakeMute", "Fake Mute"], ["fakeDeaf", "Fake Deafen"]] as const) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.dataset.key = key;
        btn.className = "vc-fakevoice-row";
        btn.setAttribute("role", "switch");
        btn.setAttribute("aria-label", name);
        const label = document.createElement("span");
        label.textContent = name;
        const state = document.createElement("span");
        state.className = "vc-fakevoice-state";
        btn.append(label, state);
        btn.addEventListener("click", event => {
            event.preventDefault();
            event.stopPropagation();
            setVoice(key);
        });
        host.appendChild(btn);
    }
    const state = document.createElement("div");
    state.className = "vc-fakevoice-status";
    host.appendChild(state);
    return host;
}


function hasLabel(value: any, label: string, depth = 0): boolean {
    if (depth > 9 || value == null) return false;
    if (Array.isArray(value)) return value.some(item => hasLabel(item, label, depth + 1));
    if (typeof value === "string") return value.trim() === label;
    if (typeof value !== "object") return false;
    if (typeof value.props?.label === "string" && value.props.label.trim() === label) return true;
    return hasLabel(value.props?.children, label, depth + 1);
}

function quickMenuPatch(_navId: string, children: any[]) {
    if ((!hasLabel(children, "Input Device") && !hasLabel(children, "Output Device")) ||
        !hasLabel(children, "Voice Settings") || hasLabel(children, "Fake Mute")) return;

    const toggles = ([
        ["fakeMute", "Fake Mute"],
        ["fakeDeaf", "Fake Deafen"]
    ] as const).map(([key, label]) =>
        React.createElement(Menu.MenuCheckboxItem, {
            key,
            id: "vc-fakevoice-" + key,
            checked: settings.store[key],
            label,
            action: () => setVoice(key)
        })
    );
    children.push(React.createElement(Menu.MenuGroup, { key: "vc-fakevoice-quick" }, ...toggles));
}

function mountQuick() {
    if (!document.body) return;
    const nodes = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let node: Node | null;
    while ((node = nodes.nextNode())) {
        if (node.textContent?.trim() !== "Voice Settings") continue;
        const leaf = node.parentElement;
        if (!leaf || leaf.closest(".vc-fakevoice-quick")) continue;

        let row = leaf.closest("button, a, [role='menuitem']") as HTMLElement | null;
        if (!row) {
            row = leaf;
            for (let i = 0; i < 5 && row.parentElement?.textContent?.trim() === "Voice Settings"; i++)
                row = row.parentElement;
        }

        let panel: HTMLElement | null = row.parentElement;
        let found = false;
        for (let i = 0; i < 7 && panel; i++, panel = panel.parentElement) {
            const rect = panel.getBoundingClientRect();
            const content = panel.textContent ?? "";
            if (rect.width > 140 && rect.width < 500 && rect.height < 800 &&
                content.length < 2000 &&
                (content.includes("Input Device") || content.includes("Output Device")) &&
                content.includes("Voice Settings")) {
                found = true;
                break;
            }
        }
        if (!found || !row.parentElement) continue;

        const container = row.parentElement;
        if (container.querySelector(".vc-fakevoice-quick")) continue;
        const native = Array.from(container.querySelectorAll<HTMLElement>("[role='menuitemcheckbox'], [role='menuitem']"))
            .some(el => el.textContent?.trim() === "Fake Mute" || el.textContent?.trim() === "Fake Deafen");
        if (native) continue;

        container.insertBefore(makeQuick(), row);
        updateQuick();
    }
}

function scheduleQuick() {
    if (frame) return;
    frame = requestAnimationFrame(() => {
        frame = 0;
        mountQuick();
    });
}

function watchQuick() {
    if (!document.body || watch) return;
    watch = new MutationObserver(records => {
        for (const record of records) {
            for (const node of record.addedNodes) {
                const str = node.textContent;
                if (str && str.length < 4000 &&
                    (str.includes("Voice Settings") || str.includes("Input Device") ||
                     str.includes("Output Device") || str.includes("Input Volume") ||
                     str.includes("Output Volume"))) {
                    scheduleQuick();
                    return;
                }
            }
        }
    });
    watch.observe(document.body, { childList: true, subtree: true });
    scheduleQuick();
}

function stopQuick() {
    document.removeEventListener("DOMContentLoaded", watchQuick);
    watch?.disconnect();
    watch = null;
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    document.querySelectorAll(".vc-fakevoice-quick").forEach(el => el.remove());
}

export default definePlugin({
    name: "FakeVoice",
    description: "Show fake mute or deafen icons to other users on your next voice-state update. Your local audio buttons stay unchanged.",
    authors: [{ name: "Vyperia", id: 641335879381680129n }],
    settings,

    start() {
        rewritten = 0;
        sync();
        timer = setInterval(sync, 1200);
        addGlobalContextMenuPatch(quickMenuPatch);
        if (document.body) watchQuick();
        else document.addEventListener("DOMContentLoaded", watchQuick, { once: true });
    },

    stop() {
        if (timer !== null) {
            clearInterval(timer);
            timer = null;
        }
        removeGlobalContextMenuPatch(quickMenuPatch);
        stopQuick();
        if (pending !== null) { clearTimeout(pending); pending = null; }
        forceReal = true;
        resend();
        detach();
        forceReal = false;
    }
});