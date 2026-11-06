import ErrorBoundary from "@components/ErrorBoundary";
import { DeleteIcon } from "@components/Icons";
import definePlugin from "@utils/types";
import type { Channel } from "@vencord/discord-types";
import { findComponentByCodeLazy } from "@webpack";
import { RestAPI, SelectedChannelStore, UserStore } from "@webpack/common";

import "./style.css";

type Msg = {
    id: string;
    author?: { id: string };
    content?: string;
    attachments?: unknown[];
    embeds?: unknown[];
};

type Point = { x: number; y: number };
type Pref = {
    delay: number;
    floor: number;
    limit: number;
    onlyDots: boolean;
    panel?: Point;
};
type Kind = "" | "ok" | "warn" | "error";

const key = "vc-bulk-message-deleter";
const defaults: Pref = { delay: 900, floor: 2, limit: 0, onlyDots: false };
const ChannelToolbarIcon = findComponentByCodeLazy("tooltipPosition:", '"aria-haspopup":', '"data-jump-section":');
let panel: HTMLDivElement | null = null;
let ui: AbortController | null = null;
let task: AbortController | null = null;
let busy = false;
let scanned = 0;
let deleted = 0;
let failed = 0;

function prefs(): Pref {
    try {
        const obj = JSON.parse(localStorage.getItem(key) || "{}");
        return { ...defaults, ...(obj && typeof obj === "object" ? obj : {}) };
    } catch {
        return { ...defaults };
    }
}

function save(value: Partial<Pref>) {
    try { localStorage.setItem(key, JSON.stringify({ ...prefs(), ...value })); } catch {}
}

function get<T extends HTMLElement>(name: string): T | null {
    return panel?.querySelector<T>('[data-bmd="' + name + '"]') || null;
}

function log(msg: string, kind: Kind = "") {
    const box = get<HTMLDivElement>("log");
    const label = get<HTMLElement>("status");
    if (label) label.textContent = kind === "error" ? "Error" : kind === "warn" ? "Waiting" : kind === "ok" ? "Active" : "Working";
    if (!box) return;
    const row = document.createElement("div");
    if (kind) row.className = "vc-bmd-" + kind;
    row.textContent = msg;
    box.append(row);
    while (box.childNodes.length > 200) box.firstChild?.remove();
    box.scrollTop = box.scrollHeight;
}

function stats() {
    for (const [name, value] of Object.entries({ scanned, deleted, failed })) {
        const node = get<HTMLElement>(name);
        if (node) node.textContent = String(value);
    }
}

function running(value: boolean) {
    busy = value;
    const start = get<HTMLButtonElement>("start");
    const stop = get<HTMLButtonElement>("stop");
    if (start) start.hidden = value;
    if (stop) stop.hidden = !value;
    for (const name of ["channel", "delay", "floor", "limit", "onlyDots", "detect"]) {
        const node = get<HTMLInputElement | HTMLButtonElement>(name);
        if (node) node.disabled = value;
    }
    const status = get<HTMLElement>("status");
    if (status) status.textContent = value ? "Running" : "Ready";
}

function num(raw: unknown, lo: number, hi: number, fallback: number) {
    const value = Number(raw);
    return Number.isFinite(value) ? Math.min(Math.max(value, lo), hi) : fallback;
}

function delay() {
    const field = get<HTMLInputElement>("delay");
    const val = Math.trunc(num(field?.value, 250, 60000, 900));
    if (field) field.value = String(val);
    return val;
}

function floor() {
    const field = get<HTMLInputElement>("floor");
    const val = num(field?.value, 1, 300, 2);
    if (field) field.value = String(val);
    return val * 1000;
}

function maxDeletes() {
    const field = get<HTMLInputElement>("limit");
    const val = Math.trunc(num(field?.value, 0, 100000, 0));
    if (field) field.value = String(val);
    return val;
}

function dotsOnly() {
    return get<HTMLInputElement>("onlyDots")?.checked === true;
}

function savePrefs() {
    save({ delay: delay(), floor: floor() / 1000, limit: maxDeletes(), onlyDots: dotsOnly() });
}

function snowflake(raw: unknown) {
    const id = String(raw || "").trim();
    return /^\d{15,22}$/.test(id) ? id : null;
}

function currentChannel() {
    return snowflake(location.pathname.match(/^\/channels\/(?:@me|\d+)\/(\d+)/)?.[1])
        || snowflake(SelectedChannelStore.getChannelId());
}

function detect(quiet = false) {
    const id = currentChannel();
    const field = get<HTMLInputElement>("channel");
    if (id && field) field.value = id;
    if (!quiet) log(id ? "Detected channel " + id : "Open a channel or enter its ID.", id ? "ok" : "error");
}

function check(signal: AbortSignal) {
    if (signal.aborted) throw new DOMException("Stopped", "AbortError");
}

function sleep(ms: number, signal: AbortSignal) {
    return new Promise<void>((resolve, reject) => {
        check(signal);
        const cancel = () => {
            clearTimeout(timer);
            reject(new DOMException("Stopped", "AbortError"));
        };
        const timer = setTimeout(() => {
            signal.removeEventListener("abort", cancel);
            resolve();
        }, ms);
        signal.addEventListener("abort", cancel, { once: true });
    });
}

function status(err: any) {
    return Number(err?.status ?? err?.response?.status ?? 0);
}

function errorText(err: any) {
    const code = status(err);
    if (code === 401) return "Your Discord session expired. Reload Discord.";
    if (code === 403) return "Discord denied access (HTTP 403).";
    if (code === 404) return "Channel unavailable (HTTP 404).";
    return String(err?.body?.message || err?.message || err);
}

async function request(url: string, method: "get" | "del", signal: AbortSignal) {
    for (let i = 0; i <= 5; i++) {
        check(signal);
        try {
            const data = await RestAPI[method]({ url, retries: 0 });
            check(signal);
            return data;
        } catch (err) {
            check(signal);
            const code = status(err);
            if (i >= 5 || (code && code !== 429 && code < 500)) throw err;
            if (code === 429) {
                const retry = Number((err as any)?.body?.retry_after);
                const header = Number((err as any)?.response?.headers?.["retry-after"]);
                const fromBody = Number.isFinite(retry) && retry > 0 ? (retry > 1000 ? retry : retry * 1000) : 0;
                const fromHead = Number.isFinite(header) && header > 0 ? header * 1000 : 0;
                const ms = Math.max(fromBody, fromHead, floor()) + 250;
                log("Rate limited; waiting " + (ms / 1000).toFixed(1) + " seconds.", "warn");
                await sleep(ms, signal);
            } else {
                const ms = Math.min(750 * (2 ** i), 15000);
                log("Request failed" + (code ? " (HTTP " + code + ")" : "") + "; retrying.", "warn");
                await sleep(ms, signal);
            }
        }
    }
    throw new Error("Request failed after retries");
}

function preview(msg: Msg) {
    let text = typeof msg.content === "string" ? msg.content.replace(/\s+/g, " ").trim() : "";
    if (!text) text = msg.attachments?.length ? "[attachment]" : msg.embeds?.length ? "[embed]" : "[empty message]";
    return text.length > 52 ? text.slice(0, 49) + "..." : text;
}

async function removeMessage(id: string, msg: Msg, signal: AbortSignal) {
    try {
        await request("/channels/" + id + "/messages/" + msg.id, "del", signal);
        return true;
    } catch (err) {
        check(signal);
        if (status(err) === 404) return true;
        if (status(err) === 401) throw err;
        log("Failed " + msg.id + ": " + errorText(err), status(err) === 403 ? "warn" : "error");
        return false;
    }
}

async function run() {
    if (busy) return;
    const id = snowflake(get<HTMLInputElement>("channel")?.value) || currentChannel();
    if (!id) return log("Open a channel or enter a valid channel ID.", "error");
    const user = UserStore.getCurrentUser();
    if (!user?.id) return log("Discord has not loaded your account.", "error");

    const limit = maxDeletes();
    const onlyDots = dotsOnly();
    const scope = onlyDots ? "only exact period (.) messages" : "ALL your messages";
    const answer = window.confirm("Permanently delete " + scope + " in channel " + id + "?\nAccount: " + user.username + "\nMaximum: " + (limit || "unlimited") + "\n\nDeletion cannot be undone.");
    if (!answer) return;

    savePrefs();
    const field = get<HTMLInputElement>("channel");
    if (field) field.value = id;
    const logBox = get<HTMLDivElement>("log");
    if (logBox) logBox.textContent = "";
    scanned = 0;
    deleted = 0;
    failed = 0;
    stats();

    const abort = new AbortController();
    task = abort;
    running(true);
    try {
        log("Account: " + user.username + " (" + user.id + ")", "ok");
        log("Scanning channel " + id + " from newest to oldest...");
        let before: string | null = null;
        while (!abort.signal.aborted) {
            if (UserStore.getCurrentUser()?.id !== user.id) throw new Error("Account changed; stopping.");
            const url = "/channels/" + id + "/messages?limit=100" + (before ? "&before=" + before : "");
            const res = await request(url, "get", abort.signal);
            const messages = res?.body as Msg[];
            if (!Array.isArray(messages)) throw new Error("Discord returned an unexpected message list.");
            if (!messages.length) {
                log("Finished. Deleted " + deleted + "; failed " + failed + ".", "ok");
                break;
            }
            const last = messages[messages.length - 1]?.id;
            if (!last || last === before) throw new Error("Pagination failed; stopped.");
            before = last;
            scanned += messages.length;
            stats();
            for (const msg of messages) {
                check(abort.signal);
                if (msg?.author?.id !== user.id) continue;
                if (onlyDots && msg.content?.trim() !== ".") continue;
                if (UserStore.getCurrentUser()?.id !== user.id) throw new Error("Account changed; stopping.");
                const success = await removeMessage(id, msg, abort.signal);
                if (success) {
                    deleted++;
                    log("Deleted #" + deleted + ": " + preview(msg), "ok");
                } else failed++;
                stats();
                if (limit && deleted + failed >= limit) break;
                await sleep(delay(), abort.signal);
            }
            if (limit && deleted + failed >= limit) {
                log("Reached deletion limit of " + limit + ".", "ok");
                break;
            }
        }
    } catch (err) {
        const stopped = (err as Error)?.name === "AbortError";
        log(stopped ? "Stopped." : errorText(err), stopped ? "warn" : "error");
    } finally {
        task = null;
        running(false);
    }
}

function stopTask() {
    task?.abort();
}

function position(node: HTMLElement, x: number, y: number) {
    const rect = node.getBoundingClientRect();
    const maxX = Math.max(8, innerWidth - rect.width - 8);
    const maxY = Math.max(8, innerHeight - rect.height - 8);
    node.style.left = Math.round(Math.min(Math.max(x, 8), maxX)) + "px";
    node.style.top = Math.round(Math.min(Math.max(y, 8), maxY)) + "px";
    node.style.right = "auto";
    node.style.bottom = "auto";
    node.style.transform = "none";
}

function restore(node: HTMLElement, saved?: Point, fallback?: Point) {
    requestAnimationFrame(() => {
        if (!node.isConnected) return;
        const rect = node.getBoundingClientRect();
        const x = saved?.x ?? fallback?.x ?? (innerWidth - rect.width) / 2;
        const y = saved?.y ?? fallback?.y ?? 96;
        position(node, x, y);
    });
}

function drag(node: HTMLElement, handle: HTMLElement) {
    let start: { id: number; x: number; y: number; left: number; top: number } | null = null;
    let didMove = false;
    handle.addEventListener("pointerdown", event => {
        if (event.button !== 0) return;
        if ((event.target as HTMLElement).closest("button,input,select,textarea,a") && event.target !== handle) return;
        const rect = node.getBoundingClientRect();
        start = { id: event.pointerId, x: event.clientX, y: event.clientY, left: rect.left, top: rect.top };
        didMove = false;
        handle.setPointerCapture(event.pointerId);
    }, { signal: ui?.signal });
    handle.addEventListener("pointermove", event => {
        if (!start || event.pointerId !== start.id) return;
        const dx = event.clientX - start.x;
        const dy = event.clientY - start.y;
        if (!didMove && Math.hypot(dx, dy) < 4) return;
        didMove = true;
        position(node, start.left + dx, start.top + dy);
    }, { signal: ui?.signal });
    const end = (event: PointerEvent) => {
        if (!start || event.pointerId !== start.id) return;
        if (didMove) {
            const rect = node.getBoundingClientRect();
            save({ panel: { x: Math.round(rect.left), y: Math.round(rect.top) } });
        }
        try { handle.releasePointerCapture(event.pointerId); } catch {}
        start = null;
    };
    handle.addEventListener("pointerup", end, { signal: ui?.signal });
    handle.addEventListener("pointercancel", end, { signal: ui?.signal });
}

function togglePanel(channelId: string) {
    if (!panel) mount();
    if (!panel) return;
    panel.hidden = !panel.hidden;
    if (panel.hidden) return;
    if (!busy) {
        const field = get<HTMLInputElement>("channel");
        if (field) field.value = channelId;
    }
    restore(panel, prefs().panel);
}
function mount() {
    if (panel || !document.body) return;
    ui = new AbortController();
    panel = document.createElement("div");
    panel.className = "vc-bmd-panel";
    panel.hidden = true;
    panel.innerHTML = [
        '<div class="vc-bmd-head" data-bmd="drag">',
        '<div class="vc-bmd-title"><strong>Bulk Message Deleter</strong><small>Delete your own messages from a channel or DM</small></div>',
        '<button class="vc-bmd-close" data-bmd="close" type="button" aria-label="Close">×</button></div>',
        '<div class="vc-bmd-body"><section class="vc-bmd-section">',
        '<div class="vc-bmd-label">Target</div><div class="vc-bmd-row">',
        '<label for="vc-bmd-channel">Channel ID <small>auto-detected</small></label>',
        '<div class="vc-bmd-wrap"><input id="vc-bmd-channel" data-bmd="channel" type="text" inputmode="numeric" placeholder="Open a channel or DM">',
        '<button data-bmd="detect" type="button">Detect</button></div></div></section>',
        '<section class="vc-bmd-section"><div class="vc-bmd-label">Timing and filters</div>',
        '<div class="vc-bmd-row"><label for="vc-bmd-delay">Delay between deletes <small>milliseconds</small></label>',
        '<input id="vc-bmd-delay" data-bmd="delay" type="number" min="250" max="60000" step="50"></div>',
        '<div class="vc-bmd-row"><label for="vc-bmd-floor">Minimum rate-limit wait <small>seconds</small></label>',
        '<input id="vc-bmd-floor" data-bmd="floor" type="number" min="1" max="300"></div>',
        '<div class="vc-bmd-row"><label for="vc-bmd-limit">Maximum deletions <small>0 = unlimited</small></label>',
        '<input id="vc-bmd-limit" data-bmd="limit" type="number" min="0" max="100000"></div>',
        '<label class="vc-bmd-check"><input data-bmd="onlyDots" type="checkbox"> Only delete exact period (.) messages</label>',
        '</section><div class="vc-bmd-stats">',
        '<div><strong data-bmd="scanned">0</strong><span>Scanned</span></div>',
        '<div><strong data-bmd="deleted">0</strong><span>Deleted</span></div>',
        '<div><strong data-bmd="failed">0</strong><span>Failed</span></div></div>',
        '<button class="vc-bmd-start" data-bmd="start" type="button">Start deleting my messages</button>',
        '<button class="vc-bmd-stop" data-bmd="stop" type="button" hidden>Stop deletion</button>',
        '<div class="vc-bmd-loghead"><span>Activity</span><span data-bmd="status">Ready</span></div>',
        '<div class="vc-bmd-log" data-bmd="log" role="log" aria-live="polite"></div>',
        '<p class="vc-bmd-note">Uses your active Discord session. Only your messages are eligible. Deletion is permanent.</p>',
        '</div>'
    ].join("");
    document.body.append(panel);

    const settings = prefs();
    const delayField = get<HTMLInputElement>("delay");
    const floorField = get<HTMLInputElement>("floor");
    const limitField = get<HTMLInputElement>("limit");
    const dotField = get<HTMLInputElement>("onlyDots");
    if (delayField) delayField.value = String(settings.delay);
    if (floorField) floorField.value = String(settings.floor);
    if (limitField) limitField.value = String(settings.limit);
    if (dotField) dotField.checked = settings.onlyDots;
    restore(panel, settings.panel);
    const bar = get<HTMLElement>("drag");
    if (bar) drag(panel, bar);

    get<HTMLButtonElement>("close")?.addEventListener("click", () => {
        if (panel) panel.hidden = true;
    }, { signal: ui.signal });
    get<HTMLButtonElement>("detect")?.addEventListener("click", () => detect(), { signal: ui.signal });
    get<HTMLButtonElement>("start")?.addEventListener("click", () => void run(), { signal: ui.signal });
    get<HTMLButtonElement>("stop")?.addEventListener("click", stopTask, { signal: ui.signal });
    delayField?.addEventListener("change", savePrefs, { signal: ui.signal });
    floorField?.addEventListener("change", savePrefs, { signal: ui.signal });
    limitField?.addEventListener("change", savePrefs, { signal: ui.signal });
    dotField?.addEventListener("change", savePrefs, { signal: ui.signal });
    window.addEventListener("resize", () => {
        if (!panel || !panel.isConnected || panel.hidden) return;
        const rect = panel.getBoundingClientRect();
        position(panel, rect.left, rect.top);
        const next = panel.getBoundingClientRect();
        save({ panel: { x: Math.round(next.left), y: Math.round(next.top) } });
    }, { signal: ui.signal });
    log("Ready. Choose a channel, review the filters, and press Start.");
}

function unmount() {
    task?.abort();
    ui?.abort();
    panel?.remove();
    panel = null;
    ui = null;
}

export default definePlugin({
    name: "BulkMessageDeleter",
    description: "Delete your own messages in a channel or DM, with filters, a movable panel, and rate-limit handling.",
    authors: [{ name: "Vyperia", id: 641335879381680129n }],
    patches: [{
        find: "Missing channel in Channel.renderHeaderToolbar",
        replacement: {
            match: /(?<=renderHeaderToolbar"\);let (\i)=\[\];)/,
            replace: "$1.push($self.renderToolbarButton(this.props));"
        }
    }],

    renderToolbarButton: ErrorBoundary.wrap(({ channel }: { channel: Channel }) => {
        if (!channel || channel.isForumPost()) return null;
        return (
            <ChannelToolbarIcon
                tooltip="Bulk Message Deleter"
                icon={DeleteIcon}
                onClick={() => togglePanel(channel.id)}
            />
        );
    }, { noop: true }),
    start() {
        if (document.body) mount();
        else document.addEventListener("DOMContentLoaded", mount, { once: true });
    },
    stop() {
        document.removeEventListener("DOMContentLoaded", mount);
        unmount();
    }
});
