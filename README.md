# Vencord Plugins

Custom Vencord plugins by **[Vyperia (@ltseverydayyou)](https://github.com/ltseverydayyou)**.

## QuestRunner

Adds an **Auto Quests** toggle inside Discord's Quests page.

- Accept a quest normally, then turn **Auto Quests** on to run your unfinished quests one at a time.
- Shows the current quest and progress beside the toggle.
- Turn it off at any time to stop. It starts off whenever Discord loads.
- Supports video, desktop game, stream, and activity quests.
- Stream quests still need you to stream a window in a voice channel with at least one other person.
- Claim rewards yourself after a quest finishes.

Install [the QuestRunner directory](src/userplugins/questRunner) in `src/userplugins/questRunner` in your Vencord source checkout, rebuild, and enable **QuestRunner** in Vencord's Plugins settings.

## FakeVoice

Show muted or deafened icons to other users without toggling your local microphone or headphones.

- **Fake Mute:** Appear muted to others.
- **Fake Deafen:** Appear deafened to others (also displays the muted icon).
- Access both switches from Discord's microphone/voice quick menu, or from **Settings → Vencord → Plugins → FakeVoice**.
- Updates the visible voice status immediately, restores the real state when turned off, and handles reconnects.
- Both switches are off by default.

### Installation

This is a **Vencord source plugin**, not a BetterDiscord plugin or a file you can load into stock Vencord.

1. Download [the FakeVoice plugin directory](src/userplugins/fakeVoice) from this repository.
2. Place the directory in `src/userplugins/fakeVoice` inside your local [Vencord](https://github.com/Vendicated/Vencord) source checkout.
3. Build Vencord with `pnpm build`, then install your custom build using Vencord's installer (`pnpm inject`).
4. Restart Discord, then enable **FakeVoice** under Vencord's Plugins settings.

The plugin modifies Discord's internal voice-state handling. Future Discord or Vencord updates may require changes. Status visibility should be checked with another user; it does not itself control local audio.

**Author:** Vyperia ([GitLab: @ltseverydayyou](https://github.com/ltseverydayyou))

## BulkMessageDeleter

Delete your own Discord messages from a selected channel or DM using a trash icon in the channel topbar. The panel includes channel detection, adjustable deletion intervals, rate-limit handling, progress tracking, a stop control, a maximum-deletion setting and an optional exact-period filter.

Install [the BulkMessageDeleter directory](src/userplugins/bulkMessageDeleter) under `src/userplugins/bulkMessageDeleter` in your Vencord source checkout, rebuild, then enable **BulkMessageDeleter** in Vencord's Plugins settings. Messages are never deleted automatically, and each run requires confirmation. Deletions are permanent.

The [local Vencord updater](https://github.com/ltseverydayyou/vencord-updater) pulls this plugin automatically along with FakeVoice and QuestRunner. The original Tampermonkey userscript is maintained separately in the `userscripts` project.