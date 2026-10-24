# Vencord Plugins

Custom Vencord plugins by **[Vyperia (@ltseverydayyou)](https://gitlab.com/ltseverydayyou)**.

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

**Author:** Vyperia ([GitLab: @ltseverydayyou](https://gitlab.com/ltseverydayyou))
