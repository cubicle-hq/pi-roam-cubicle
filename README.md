# Cubicle for Pi Roam

Give Pi a Linux VM and try the app it builds right beside the chat. Pick a [Cubicle](https://cubicle.sh) **Box** below the prompt, ask Pi to start a dev server, then open the live site in a new tab alongside the conversation.

<picture><source media="(prefers-color-scheme: dark)" srcset="docs/live-preview-dark.webp">![Pi Roam chat and the live Cubicle homepage running on port 4322 in the same window](docs/live-preview.webp)</picture>

[Install](#install) · [First preview](#open-your-first-preview) · [Boxes](#work-on-a-box) · [Desktop](#open-a-linux-desktop) · [Proxied secrets](#use-api-keys-without-copying-them-into-the-box) · [Full guide](docs/guide.md)

## Install

Use **Pi Roam 1.11.0 or later** with Git, OpenSSH and `ssh-keygen` on the Pi host. You'll need a Cubicle account to connect.

**From the terminal**, run this on the Pi host.

```sh
pi-roam plugin install https://github.com/cubicle-hq/pi-roam-cubicle
```

**From Pi Roam**, open **Settings → Plugins → Add plugin**. Paste the repository URL, then choose **Look up → Install**.

```text
https://github.com/cubicle-hq/pi-roam-cubicle
```

**From npm**, use the command below if you prefer the registry release. The desktop, chat location picker and proxied secrets shown here require plugin version 1.1.0 or later.

```sh
pi-roam plugin install npm:@cubicle-hq/pi-roam-cubicle
```

Already installed? Use **Update** in Pi Roam to stay on your current source.

## Open your first preview

1. **Connect once.** Open **Global → Cubicle → Connect Cubicle**. Check that the codes match, select your organization and approve access. Cubicle sets up a dedicated SSH key for this Pi.
2. **Choose where Pi works.** Click the computer icon below the prompt. Select an existing Box or choose **Create a Cubicle Box…**. The prompt shows which Box is active.
3. **Try this in a fresh Box.**

   > Build a small landing page with a light and dark mode toggle. Serve it on 0.0.0.0:3000 and keep the server running.

4. **Open the app.** Click **Add a view (+)** and select port **3000**. If it isn't listed, choose **New… → Cubicle preview**, select the Box and port, then click **Make**.

<picture><source media="(prefers-color-scheme: dark)" srcset="docs/ports-dark.webp">![Cubicle preview picker with port 3000 selected on the website-dev Box](docs/ports.webp)</picture>

Try the toggle, then ask Pi to remember your choice across reloads. Refresh the preview to test the change. You can zoom in, type a path and move back and forward between paths you entered.

**Keep preview links private.** Anyone with the link can open the app. [Close the port forward](docs/guide.md#port-forwards) to end existing browser sessions.

## Work on a Box

Pi's coding tools, the file browser and your terminal all use the same remote filesystem. Upload a design to the project folder, ask Pi to implement it, then run the tests yourself in a terminal on that Box.

| Create a Box from chat | Manage Boxes in Global → Cubicle |
| --- | --- |
| <picture><source media="(prefers-color-scheme: dark)" srcset="docs/box-dark.webp">![Box creation showing the per-minute price, image and auto-pause options](docs/box.webp)</picture> | <picture><source media="(prefers-color-scheme: dark)" srcset="docs/account-dark.webp">![Running and paused Boxes with project names, CPU, memory and default settings](docs/account.webp)</picture> |
| Use the thread title as the Box name, pick a size and base image, and set an idle timeout. | Check which Boxes are running, start or pause them, and set defaults for the next one. |

Before a risky upgrade, ask Pi to **take a snapshot**. When you're done, pause the Box to stop compute and keep your files. Auto-pause can do this for you after a period of inactivity.

## Open a Linux desktop

Need to test a desktop app? Select a running **Debian Desktop** or **Omarchy** Box as the chat location, then choose **Add a view (+) → Desktop → Connect desktop**.

Control the desktop through your existing Pi Roam connection. There's no separate VNC login or port to forward. Closing the tab ends the stream and leaves the Box running.

## Use API keys without copying them into the Box

With **proxied secrets**, your app can use a placeholder in place of a real API key. Cubicle adds the credential to matching HTTPS requests according to the rules you set.

<picture><source media="(prefers-color-scheme: dark)" srcset="docs/projects-dark.webp">![Proxied secrets for the pi-website project with separate allowed hosts for OpenAI and Anthropic](docs/projects.webp)</picture>

Attach an existing Environment when you create a Box, or open **Proxied secrets** in an existing Box's settings. To create a project from Pi Roam, the Pi owner can enable **Manage keys**, approve access and import selected keys from a local `.env` file.

Rotate a key once and Cubicle distributes the change to every attached Box. Any process on a Box can use the permitted operations, so limit each key's scope and review the allowed hosts.

[Configure proxy rules](docs/guide.md#proxied-secrets) · [Review account and workspace access](docs/guide.md#account-and-access) · [Develop the plugin](docs/guide.md#development)
