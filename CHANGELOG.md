# Changelog

## [1.1.1] - 2026-12-22

- Expand the installation and first-preview walkthrough. Add rounded light and dark screenshots for the README and guide.

## [1.1.0] - 2026-12-22

- Create or select a Box from the chat location picker. The prompt shows the active Box and new Boxes can take their name from the thread.
- Manage Boxes in Global Settings with project, status, CPU and memory allocations and per-minute pricing. Rename, start or pause a Box from its actions menu.
- Open detected HTTP ports from the tab menu. Preview tabs show the port and page title, with zoom and local history for paths entered in the toolbar.
- Stream supported Linux desktops through Pi Roam using your Cubicle connection. No separate CLI login is required.

- Create shared proxy projects, import selected .env keys and rotate credentials from Pi Roam with a separate writer approval. Compatible plugins can offer keys through the server-only ProxySources registry.
- Connect with Environment access, review proxy rules and attach proxied secrets to new or existing Boxes. Settings refresh automatically and no longer request permanent Box deletion.

## [1.0.1] - 2026-12-22

- Highlight live previews in the installer and put a first-preview walkthrough immediately after setup.
- Render all six screenshots as Markdown in Pi Roam, npm and GitHub. Limit the new image policy to the release screenshots.

## [1.0.0] - 2026-12-22

- Install Cubicle from npm with `pi-roam plugin install npm:@cubicle-hq/pi-roam-cubicle`.
- Connect through browser approval with a dedicated SSH key per Pi. Existing manual accounts keep their saved settings.
- Open live app previews beside chat and navigate between paths without leaving Pi Roam.
- Manage connection status, credentials, SSH keys and Box defaults in Global Settings. The Box list shows Boxes labeled `pi-roam=true`.

## [0.1.0]

- Initial release: Cubicle account configuration (`pi.secrets`), `CubicleBox` machine kind over Cubicle SSH Gateway + `pi-env`, agent lifecycle tools, and `pi.ports` carrier backed by Cubicle Previews.
