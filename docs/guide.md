# Cubicle for Pi Roam guide

[Boxes](#work-on-a-box) · [Previews](#open-a-preview) · [Desktop](#view-a-box-desktop) · [Account](#account-and-access) · [Secrets](#proxied-secrets) · [Development](#development)

## Install from the command line

The Pi host needs Git, OpenSSH and `ssh-keygen`. For a new installation, run

```sh
pi-roam plugin install https://github.com/cubicle-hq/pi-roam-cubicle
```

If you installed from npm or the desktop branch, use Pi Roam’s update button to keep your current source.

## Work on a Box

Run commands in a remote terminal, edit files and upload assets to the same folder Pi uses. Take a snapshot before a big change, pause a Box when you finish, or set it to pause automatically when idle.

In **Global → Cubicle → Pi Roam Boxes**, open the **…** menu on a row to rename, pause or start a Box. Choose **Open in Cubicle** to see it in the dashboard.

<picture><source media="(prefers-color-scheme: dark)" srcset="actions-dark.webp">![Actions for website-dev with status, name, resources and project](actions.webp)</picture>

### Box list

Workspace editors can attach any Box accessible to this account. Global → Cubicle lists only Boxes labeled `pi-roam=true`. Creating a Box sets this label. Attaching by ID or name also sets it and preserves other labels. Existing Boxes are unchanged until you attach them or set the label yourself. Removing the label hides a Box from this list without removing an existing workspace machine.

## Open a preview

Start your app on the Box and bind it to `0.0.0.0`. Choose a detected port from **Add a view (+)**. To enter a port manually, choose **New… → Cubicle preview**, select your Box and port, then click **Make**.

<picture><source media="(prefers-color-scheme: dark)" srcset="ports-dark.webp">![The preview picker with port 3000 selected on website-dev](ports.webp)</picture>

Click the magnifier to zoom. Click the percentage to reset. Back and Forward remember paths entered in the toolbar. Links clicked inside the website do not update this history yet.

### Port forwards

1. Start a server in the Box. Bind it to `0.0.0.0` so Cubicle can reach it.
2. Go to **Global Settings → Agent tools → Port forwards**. Under your Box, select **Forward a port** and enter the port your server listens on.
3. Select the forward and click **Open**. If your server checks browser origins, add the exact preview hostname to its allowed origins.

Treat the browser link as a credential. Anyone who has it can access the preview. Pi Roam keeps it in memory. Reopening the port after a restart generates a fresh link. Switching a shared forward back to private rotates its token. Close the forward to end existing browser sessions as well.

## View a Box desktop

Choose a running Debian Desktop or Omarchy Box as the chat location, then select **Add a view (+) → Desktop → Connect desktop**. The VNC viewer uses the existing Pi Roam connection. No CLI, separate login or forwarded VNC port is required. Choose **Disconnect** or close the tab to end the stream. The Box keeps running.

## Account and access

<picture><source media="(prefers-color-scheme: dark)" srcset="auth-dark.webp">![Cubicle sign-in with the verified Pi Roam app and an example organization](auth.webp)</picture>

<picture><source media="(prefers-color-scheme: dark)" srcset="account-dark.webp">![Connected Cubicle account with running and paused Boxes and default Box settings](account.webp)</picture>

Pi Roam requests access to read, change, connect to and delete Boxes, and to read and attach Environments. A connection approved before this version keeps working and shows **Reconnect**, since Cubicle needs a person to approve added permissions. Approvals for the same administrator, application and organization share permissions across installations. Renewing a connection updates those permissions for all of them. Use a dedicated organization for shared Pis. Anyone who can work on a Box has shell access to it.

### Managing access

Keep the Pi data directory private. Managed SSH uses only the generated key, bypassing personal SSH configuration and agents. The private key is unencrypted for unattended use and stored under `cubicle/identities` with owner-only permissions (0600).

- Opening Cubicle settings or returning focus refreshes the Box list and checks API access. Managed connections also verify the gateway and SSH key without starting a Box.
- **Renew connection** issues a fresh 90-day API token and replaces the SSH key. Renew before the displayed expiry date.
- **Disconnect** removes this installation’s key and token. If the token has already expired, review the connection in Cubicle for remaining keys. Revoking the shared connection in Cubicle affects all its installations.

The Cubicle deployment supplies the Controller with the environment’s verified gateway public key. Self-hosted operators can set `CB_CONTROLLER_SSH_GATEWAY_PUBLIC_KEY` to the Ed25519 host public key. Managed setup stops if the key is absent or mismatched.

### Manual setup

Choose **Use an API key instead** to connect, or **API key and SSH identity** to edit a manual connection. Enter a Cubicle API key with write scope and a registered SSH identity file, or leave the identity blank to use the Pi host’s SSH defaults. Manual setup trusts the first gateway key it sees. Check the displayed fingerprint with the operator. If the gateway key changes, confirm the change with the operator before choosing **Clear saved gateway key**. Pi Roam trusts the key it receives on the next SSH connection. Manual credentials remain your responsibility when you disconnect.

## Proxied secrets

1. In **Global → Cubicle**, connect or renew your connection. Cubicle requests `environments:read` and `environments:use` for the shared connection. Workspace editors can create Boxes using eligible Environments by name. Use a separate organization if different teams need different access.
2. To create keys from Pi, the Pi owner turns on **Manage keys** under **Proxied secrets** and approves **Pi Roam Secrets** for the same organization. Choose **New project** and enter a short name. Pi prefixes it with `pi-`. Choose **Add key** or **Import .env**, select the keys to send, verify the HTTPS hosts and header, and select **Create project**. Known provider names suggest defaults. If you already have a proxy Environment in Cubicle, skip this step.
3. When creating a Box, click **Browse Environments** and review the rules. For an existing Box, refresh its settings, open **Proxied secrets**, choose an Environment and click **Apply Environment**. This replaces the whole Environment. **Detach Environment** removes the binding. Start a fresh login shell or restart affected processes after changes.

<picture><source media="(prefers-color-scheme: dark)" srcset="projects-dark.webp">![Project keys and their allowed hosts in Proxied secrets](projects.webp)</picture>

**Rotation and removal.** Find the project under **Proxied secrets** and choose **Edit** or **Remove**. Replacement requires a new value. Check the project column in the Box list before confirming. Cubicle distributes changes to every attached Box. A project is one shared Environment. Use separate projects for different sets of keys. Turning off **Manage keys** revokes this Pi’s writer token while leaving existing bindings and credentials in Cubicle intact.

**Access and import.** Only a managed connection can request the separate writer grant. The controller accepts proxy-only projects created by that writer connection and refuses direct values and whole-project deletion. Other Pis approved by the same Cubicle administrator for the same organization and writer application share that connection. Both application tokens live in Pi Secrets. The .env picker reads a local file up to 128 KiB. Only selected keys leave the page when you save. Use literal single-line values without expansion, duplicate names or shell commands.

**Offering a key from another Pi plugin.** A server facet can contribute to `ProxySources` from `@cubicle-hq/pi-roam-cubicle/contract`. Each entry supplies a fixed `rule` and a `provide({ endpoint, org, project }, signal)` callback. The source must check its own consent for that destination and return a fresh byte array. Cubicle clears the array after decoding it. Pi displays the source and policy, sends only the source identifier and rule to the server, and rejects policy changes. Select it again to publish a rotation. Built-in providers have no export hook in Pi Roam 1.10. Their API keys and OAuth sessions stay private.

**Reference** mode gives the Box a placeholder. Use it as the Bearer token or `x-api-key` in the normal SDK or HTTPS request. **Automatic** mode adds the credential to every matching request, even without a header. Any process in the Box can exercise the permitted operations. Use scoped keys and trusted endpoints that won't return credentials in responses.

For example, configure `GITHUB_TOKEN` in reference mode with Bearer auth for `GET` on `api.github.com` at `/user`. From a Pi terminal on the Box, verify the request without printing the placeholder or response body. The launcher loads the current Environment even in a non-login shell.

```sh
cubicle-env -- sh -c 'curl --fail --silent --show-error --output /dev/null --write-out "%{http_code}\n" -H "Authorization: Bearer ${GITHUB_TOKEN:?}" https://api.github.com/user'
```

Expect HTTP 200 with a valid user token. Keep TLS verification enabled. The Box needs a proxy-capable node and a client that trusts the Box's system CA bundle.

The picker requires at least one proxied secret and excludes Environments containing direct secrets. Ordinary variables still reach the Box. The plugin checks again before attaching, but Cubicle can change a live Environment independently. Keep direct secrets out of it and rotate any keys previously exposed to the Box. Manual API-key connections retain the original **Enter an Environment name manually** path for ordinary Environments, which can deliver raw secrets.

## Plugin reference

- `cubicle.boxes.account` stores the API token in Pi Secrets and manages SSH key registration and gateway trust.
- `cubicle.boxes.box` implements `pi.environments.machine`. Coding tools, Files, Terminals, stdio MCP servers and uploads use `pi-env` over SSH.
- `cubicle__boxes__box__create`, `attach`, `start`, `pause`, `refresh` and `snapshot` manage Boxes. Pi Roam port forwards use Cubicle Previews.

## Development

The default branch is the installable release. For changes, check out [develop](https://github.com/cubicle-hq/pi-roam-cubicle/tree/develop) with `git switch develop`. Use Node.js 26.15.1; Pi Roam 1.11.0 installs from npm.

```sh
npm ci
npm run check
npm test
npm run test:page
```

The integration tests use a local Cubicle API fixture and require no live credentials. `npm run test:live` makes and deletes real Boxes with an org API key in `CUBICLE_LIVE_API_KEY`, labelled `pi-roam-live`. Steps an API key can't reach are in `test/live/GATEWAY.md`.

### Local development and staging

Start Pi Roam from the desktop app or a separate CLI installation. Pi Roam refuses to link a repository that contains its own running plugin runtime. Install the checkout as a folder source once per Pi. Remove any existing Cubicle Git or npm source first with `pi-roam plugin remove <source>`. The Pi keeps the plugin data.

```sh
pi-roam plugin install "$PWD" --pi staging-secret-proxy
node scripts/dev.mjs staging-secret-proxy
```

The watcher runs `pi-roam apply` on startup and after edits to `src/` or the manifests. Pass multiple Pi names to reload them together. With no arguments it watches the default Pi. Stop it with Ctrl+C. Dependency changes may require installing packages and restarting the Pi.

Use a separate Pi for staging. Before connecting, set `CUBICLE_API_URL` on the Pi server or put the HTTPS Controller origin on one line in `cubicle/api-url` under that Pi’s data directory (`pi-roam paths --pi staging-secret-proxy`). The environment variable takes priority. Without either override the plugin uses `https://api.cubicle.sh`. Restart the Pi after changing the URL. Confirm **Global → Cubicle → Controller URL** before approving access. Disconnect while still on the original Controller before switching an existing account.

## Releases

Run the checks above on a clean source branch, then build and test the installable commit in a clean Pi.

```sh
git fetch origin
release=$(node scripts/release.mjs --candidate)
git push origin "$release:refs/heads/release/$(node -p "require('./package.json').version")"
```

Open a PR to main and merge with a merge commit to retain the pinned source. A change to the generated `.github/release-version` starts **Stage npm release**. It tests the archive, stages it for npm approval, creates the GitHub release and fast-forwards `desktop`. Verify the tagged screenshots before approving the package on npm.

Manual runs on main default to a dry run. Uncheck **dry_run** to stage the pinned package without creating another GitHub release.
