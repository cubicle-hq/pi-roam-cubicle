# Gateway checklist

Org API keys can't use Cubicle's SSH gateway, so these steps need a person's sign-in and run by hand on a real Pi with Pi Roam 1.11, before each release and before merging the slice that adds the step. Each step names its slice, what to do, and what to see.

Run `npm run test:live` with `CUBICLE_LIVE_API_KEY` set as well; it covers everything an org API key can reach.

## Slice 2: the sign-in asks for deletion, never for commands

1. On a Pi with no Cubicle connection, choose **Connect Cubicle**. Cubicle opens the approval instead of refusing it with `invalid_scope`; approve it. **Global → Cubicle** reads **Connected** with no Reconnect banner.
2. With the new token, `GET https://api.cubicle.sh/v1/me` lists `boxes:delete` and not `boxes:exec` under `apiKey.connection.permissions`.
3. On a Pi signed in with the 761511e build, install this build and open **Global → Cubicle**. See **Connected** and **Reconnect to allow deleting Boxes. This connection lacks boxes:delete.** A chat on an existing Box still runs `hostname` there. Choose **Reconnect** and approve; the banner goes away.

## Slice 4: a Box-per-chat project survives a restart

1. In a project's **Settings**, choose **+ New here → Box-per-chat project**. It shows under Things, and **+ New here** no longer offers a second one there.
2. Open it and set **Repository** to `octocat/Hello-World` and **Branch** to `master` on its Settings page (slice 5).
3. Restart the Pi (`pi-roam restart`). The project still has its Box-per-chat project, with that repository and branch.

## Slice 5: the project settings page

1. On the Box-per-chat project's Settings, turn on **Give each chat its own Box**, pick **Small** and **Debian server**, and type a repository and branch, leaving each field. **Project snapshot** says **Not built yet**.
2. Reload the page, then restart the Pi. Every value, the switch included, is as you left it.
3. As a person with Viewer in that place, open the same Settings. The values show with no fields, and the switch doesn't turn.

## Slice 8: the first message lands the chat on its Box

1. In a place whose Box-per-chat project has **Give each chat its own Box** on and a ready snapshot of `octocat/Hello-World` (slice 6), start a new chat and ask it to run `hostname && pwd`. The answer is the new Box's name and `/home/cubicle/repo`, **Global → Cubicle** lists that Box, and the Pi has no new folder. After a second message, Cubicle still lists one Box for the chat.

## Slice 9: tools refuse until the chat sits on its Box

1. In the slice 8 project, delete the project snapshot at Cubicle (`DELETE https://api.cubicle.sh/v1/snapshots/{id}`), start a new chat and ask it to run `touch ~/slice-9-ran-here`. The agent says its tool call was refused because making its Box failed, and names the reason. No `~/slice-9-ran-here` exists on the Pi.
2. Build the snapshot again, start a new chat and ask it to run `hostname`. Then ask which Box it works on, and to refresh that Box. The answer names the chat's Box, and the refresh runs without being given a Box.

## Slice 10.2: the composer shows each step

1. In the slice 8 project, start a new chat and send a message. Within 2 seconds the Box badge beside the location button reads **Making this chat's Box…**, then **Moving to the Box…**, then the Box's name.
2. Delete the project snapshot at Cubicle as in slice 9 and start another chat. The badge reads **The chat's Box failed**; hovering it shows the reason.

## Slice 10.3: Try again

1. With the snapshot deleted as in slice 10.2, start a chat and ask it to run `touch ~/slice-10-ran-here`. The agent says the person can press **Try again**, and the composer shows **Try again**. No `~/slice-10-ran-here` exists on the Pi.
2. Build the snapshot again and press **Try again**. The badge reads **Making this chat's Box…**, then the Box's name, and the chat's location is `/home/cubicle/repo` on that Box. Ask the chat to run `hostname`; the answer is the Box's name.

## Slices 11 and 12: background reconnects leave a paused chat Box paused, and the loop pauses idle Boxes

1. In the slice 8 project, start a chat, send a message, then leave the chat and the Box page closed for 21 minutes. **Global → Cubicle** shows the chat's Box **Paused**.
2. Open the chat and its Box page, and wait 2 minutes without sending anything. Cubicle still lists the Box as paused (`GET https://api.cubicle.sh/v1/boxes/{id}`), and the composer shows **Wake**.
3. Send a message. The Box runs, and the answer comes from it. It is still running 19 minutes later, and paused within a minute after 20.

## Slice 14.1: deleting a chat pauses its Box

1. In the slice 8 project, start a chat and send a message, then delete the chat. Within 5 seconds `GET https://api.cubicle.sh/v1/boxes/{id}` reads `paused`, and **Global → Cubicle** still lists the Box.

## Slice 15.1: Keep, and the delete date

1. In the slice 8 project, start a chat, send a message and wait a minute. The chat Box's Settings read **Unused until** a date 7 days out, then **this Box is deleted with any work not pushed**.
2. Choose **Keep this Box**. The page reads **Kept: this Box isn't deleted for being unused.**; reload it, and it still does.

## Slice 15.3: Boxes of deleted chats

1. In the slice 8 project, start a chat, send a message, wait a minute, then delete the chat. **Global → Cubicle** lists its Box under **Boxes of deleted chats**, deleted today, with a **Deleted on** date 7 days out.
2. Choose **Delete now**. The row goes, and `GET https://api.cubicle.sh/v1/boxes/{id}` answers 404 once Cubicle finishes deleting.
3. Keep Global → Cubicle open in one tab. Delete a chat in another: within a few seconds its Box reads **Paused** under Pi Roam Boxes and shows under **Boxes of deleted chats**, with no reload. Choose **Delete now**: the Box leaves both tables.

## Slice 16: git on a chat's Box with the project's GitHub App

1. In the slice 8 project's settings, under **GitHub App**, fill **App ID** and **Installation ID**, and paste the App's private key into **Private key**. The field empties and reads **Saved · paste a new key to replace it**.
2. Set **Repository** to a private repo the App is installed on, choose **Build**, and wait for **Ready**.
3. Start a chat and ask the agent to run `git -C /home/cubicle/repo push --dry-run origin HEAD:refs/heads/gateway-check` and `sudo grep -rlsF -D skip -f /run/cubicle-pi/git-token --exclude-dir=proc --exclude-dir=sys --exclude-dir=dev --exclude-dir=run /`. The push succeeds, and the search prints nothing.

## Slice 20: the services page

1. In a project whose repo has a `.amp/services.yaml` with a `web` service, rebuild the snapshot, start a chat and send a message. The chat Box's Settings list `web` under **Services**, `active`, with its restarts.
2. Choose **Restart** on `web`, then **Logs**. **Last 100 log lines of web** shows the service's output, ending with its new start.
3. Choose **Pause**. **Services** reads **The Box's services show while it runs.**, and a minute later, with the page still open, Cubicle still lists the Box as paused.

## Slice 21: agent service tools

1. In the slice 20 project, start a chat and ask the agent which services its Box runs, then to restart `web` and show its last log lines. The agent names `web` as `active`, restarts it, and quotes log lines ending with its new start, without being given a Box.

## Slice 29: agents see only the bare preview address

1. In the slice 20 project, start a chat and ask the agent to open a preview of `web`'s port, then for its URL. The agent's answer is the Box's preview address with no `_cubicle/auth` and no token.
2. Open the preview pane beside the chat. The app loads, and **Open in new tab** opens it too.
3. Ask the agent to forward the same port with Pi's ports tool. The forward's address it quotes carries no token either.

## Slice R2: a sign-in runs the plugin's jobs over SSH through the wake gate

1. On a Pi signed in with **Connect Cubicle** (slice 2.1), build the slice 20 project to **Ready**. The build log shows `Head: <sha>` and the services install, though the sign-in lacks `boxes:exec`.
2. Start a chat and send a message. On the chat Box's Settings, **Services** lists `web`; choose **Restart** on it, then **Logs**. The log ends with its new start.
3. With the slice 16 GitHub App set, ask the agent to run the slice 16 push and search. The push succeeds, the search prints nothing, and `ls -l /run/cubicle-pi/git-token` shows `-rw------- cubicle`.
4. `GET https://api.cubicle.sh/v1/boxes/{id}/commands` with the org API key lists none of these jobs.

## Slice R3: the Box lock and the re-check after connect

1. On a Pi signed in with **Connect Cubicle**, start a chat in the slice 20 project and ask the agent to run `sleep 720`. Every minute, `GET https://api.cubicle.sh/v1/boxes/{id}` with the org API key: write down whether `lastActivityAt` moves when the loop's SSH touch runs (about 10 minutes in). The Box keeps running for the whole call.
2. Open the chat Box's Settings, choose **Pause**, and keep the page and chat open. For 2 minutes, `GET https://api.cubicle.sh/v1/boxes/{id}` reads `paused`; before this slice, the Pi's own reconnect woke it about 3 seconds after the pause.

## Slice 6.3: setup runs in its own unit, and a restart re-attaches

1. On a Pi signed in with **Connect Cubicle**, point a project at a repo whose `.agents/setup` is `echo run >> /home/cubicle/setup-runs; sleep 90`, and choose **Build**. The page reads **Cloning and running .agents/setup…**.
2. Within those 90 seconds, restart the Pi. Once it's back, the page reads **Cloning and running .agents/setup…** again, then **Ready**.
3. Start a chat in the project and ask the agent to run `cat /home/cubicle/setup-runs`. It prints one `run` line: setup ran once.

## Slice 22.4: a missing project snapshot

1. Delete a project's snapshot at Cubicle (`DELETE https://api.cubicle.sh/v1/snapshots/{id}` with the org API key), then open the project's settings. **Status** reads **Missing**, and **Rebuild** builds it again to **Ready**.

## Slice 23.2: a Viewer sees Cubicle's names

1. Open the project's settings as a Viewer. **Size** and **Base image** read as a Member sees them, such as "Small · 2 vCPU, 4 GiB, 40 GiB disk" and "Debian server", not `small` or `debian-cloud`.

## Slice 24.1: Pause while a Box starts

1. Start a paused chat Box from its Settings with **Start**, and choose **Pause** while it still reads starting. The page says "This Box is still starting. Try Pause again in a few seconds.", not "box … is starting".

## Slice 40.1: a chat worker's connection reconnects only through the gate

1. On a Pi signed in with **Connect Cubicle**, start a chat in the slice 20 project, ask the agent to run `hostname`, and keep the chat open. Open the chat Box's Settings and keep **Services** open too.
2. Choose **Pause**. For 2 minutes, `GET https://api.cubicle.sh/v1/boxes/{id}` with the org API key reads `pausing`, then `paused`, never `running`. The plugin log may show the gate refusing reconnects ("is paused and nobody asked to wake it"); before this slice, the worker's ssh came back about 1 s after the pause and the Box read `running` about 8 s later.
3. Send the chat another message asking for `hostname`. The Box wakes, and the agent answers with the Box's name.

## Slice 24.2: Try it on either transport

1. On a Pi signed in with **Connect Cubicle**, open a running chat Box's Settings and run **Try it** with `echo early; sleep 40; echo late`. After about 30 seconds it shows **Exited with 124** and `early`, never `late`.
2. `GET https://api.cubicle.sh/v1/boxes/{id}/commands` with the org API key lists none of these jobs.

## Slice 28.2: plain variables on a sign-in

1. On a Pi signed in with **Connect Cubicle**, in the slice 20 project's settings, add the variable `GREETING=hello from 28.2`, then start a new chat and ask the agent to run `echo $GREETING` and `cat /etc/cubicle-pi/env`. Both show `hello from 28.2`.
2. `GET https://api.cubicle.sh/v1/boxes/{id}/commands` with the org API key lists no command holding `hello from 28.2`.

## Slice 31: the allow-list is shown and editable

1. Open a project's settings as an Editor. Under **Network allow-list**, a warning says the list isn't enforced yet, and **Allowed by default** lists 24 hosts, from `registry.npmjs.org` to `gitlab.com`.
2. Under **Added for this project**, type `api.example.com` and leave the field. Restart the Pi; the host is still there. Typing `https://example.com` instead names that line and saves nothing.
3. Open the same settings as a Viewer: the warning, the 24 hosts and `api.example.com` show, with no field to change them.

## Slice 39: the server's own connection goes through the relay

1. On a Pi signed in with **Connect Cubicle**, open a running chat Box's page with no chat open. **Files** lists `/home/cubicle/repo`, and a terminal there prints the Box's name for `hostname`.
2. On the Pi, `ls -la "${TMPDIR:-/tmp}"/cubicle-relay-*` shows a `drwx------` folder holding `relay.sock`, and `ps -ef | grep -- "serve --token"` shows the server's `ssh` running pi-env.
3. Still with no chat open, choose **Start**, then **Stop** 4 seconds later; do it three times. Each time `GET https://api.cubicle.sh/v1/boxes/{id}` with the org API key reads `paused` for 2 minutes. Before this slice, one try in three woke the Box again.

## Slice 40: workers reach Boxes only through the relay

1. On a Pi signed in with **Connect Cubicle**, start a chat in the slice 20 project and ask the agent to run `hostname`. It answers with the Box's name.
2. On the Pi, `ps -eo pid,ppid,args | grep -- "serve --token"` lists one `ssh` per channel, each a child of the Pi Roam server, none of a session worker; no worker's arguments name the gateway key file.
3. With the chat open, choose **Start** on the chat Box's Settings, then **Stop** 4 seconds later; do it three times. Each time `GET https://api.cubicle.sh/v1/boxes/{id}` with the org API key reads `paused` for 2 minutes. Before this slice, one try in three woke the Box again.
4. With the chat open and its `ssh` from step 2 still running, take Work on the chat Box away from the chat's agent (for example, move the Box into a separate private project outside the chat's ancestry). Within 2 minutes that `ssh` ends, and the agent's next tool call on the Box is refused.
