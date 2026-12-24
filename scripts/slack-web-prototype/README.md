# Slack web session prototype

This standalone Electron script is the test for GitLab #9. Run it from the repository root with the installed project dependencies. Use it only with an authorized test workspace. The sign-in command opens the bloggerbutze workspace. Obtain its workspace ID from the Slack browser URL after sign-in, and use that ID for the hidden commands.

```sh
env -u ELECTRON_RUN_AS_NODE ./node_modules/.bin/electron scripts/slack-web-prototype/electron.cjs login
env -u ELECTRON_RUN_AS_NODE ./node_modules/.bin/electron scripts/slack-web-prototype/electron.cjs read --team T_WORKSPACE_ID
```

Sign in using Slack's own page and close that window. `read` starts a new process using the persisted session, opens the status dialog in a hidden window, reads it, and closes the window. It reports whether the status UI was accessible without printing the profile text or account data. `--profile-dir /absolute/path` selects an isolated local profile when needed. The default profile lives in `/private/tmp/ssb-web-prototype-profile` and must be private to the current user. The signed-out probe uses a separate in-memory session and keeps the saved login intact.

```sh
env -u ELECTRON_RUN_AS_NODE ./node_modules/.bin/electron scripts/slack-web-prototype/electron.cjs probe-signed-out --team T_WORKSPACE_ID
env -u ELECTRON_RUN_AS_NODE ./node_modules/.bin/electron scripts/slack-web-prototype/electron.cjs presence --team T_WORKSPACE_ID
```

`presence` reports the Active or Away setting offered by Slack’s own profile menu. Observe the normal Slack client before, during and after the hidden operations to check whether the second web session affects what people see. For the live update check, save any active work in Slack, ensure nobody else is changing the test profile, and keep working in the desktop app while the following command runs:

```sh
env -u ELECTRON_RUN_AS_NODE ./node_modules/.bin/electron scripts/slack-web-prototype/electron.cjs roundtrip --team T_WORKSPACE_ID
```

The command writes three unique test titles with emoji, clears them, and restores the original profile. Each operation opens and destroys a hidden, non-focusable window, and a fresh window verifies each result. The test stops before writing if it cannot restore the starting state. It accepts an empty profile or a non-expiring status with editable text and a supported emoji. It refuses to overwrite an unexpected profile encountered after the test starts. `restoration-unverified` means the operator needs to check the original Slack status and restore it manually if necessary.

The automation operates on Slack's visible profile and status controls through an isolated Electron renderer world. The Slack’s rich text field needs a native editing action to update the editor state. The browser test must verify actual saved results, including the cold restart, a missing session, repeated title changes without a popup or focus change, and restoration of the original profile. UI fixture tests cover wrong workspace and sign-in detection, status operations, concurrent changes and restoration.

```sh
node --test scripts/slack-web-prototype/*.test.cjs
```

## Live prototype result

In bloggerbutze, the saved web session survived a fresh Electron process. The roundtrip verified three successive text and emoji updates, clearing the status, and restoration of the previous text, emoji and no-expiration setting. Electron recorded 15 automation windows with no show or focus event and no visible or focused window. The workspace’s availability read as Away before and after the test. A fresh in-memory session reported that reauthentication was needed while its single automation window stayed hidden.

## Exercise the daemon through the development app

Use the same locally signed-in prototype browser profile for the internal test. Run `npm run host:build` once, start Vite with `npm run react-start`, then launch the app from a separate terminal:

```sh
env -u ELECTRON_RUN_AS_NODE NODE_ENV=development \
  ELECTRON_START_URL=http://127.0.0.1:3000 \
  SLACK_STATUS_BOT_USER_DATA_DIR=/private/tmp/ssb-web-prototype-profile \
  SLACK_STATUS_BOT_WEB_TEST_TEAM_ID=T_WORKSPACE_ID \
  SLACK_STATUS_BOT_WEB_TEST_SELF_DM_ID=D_SELF_DM_ID \
  ./node_modules/.bin/electron .
```

Use the authorized bloggerbutze workspace ID and an existing self-DM ID from that workspace's Slack URL. Exit the standalone prototype before starting the app. Its private profile is required and shares the browser session with the internal test. No Setup Link is used in this mode. The normal daemon runs with only the test workspace connected. Under **Settings → Workspaces**, **Reconnect** opens the Slack login explicitly. If Slack offers to launch the desktop app, select **use Slack in your browser**. Once the workspace's channel list appears, close the sign-in window to resume automation from the current source state. The live test caps a notification pause at two minutes. Record the original status, presence and notification setting before testing, then restore them after the run. The entry point is disabled in packaged builds.

The internal app test in bloggerbutze confirmed Online and Away, a running Spotify track, Holiday expiration at local midnight and protection of Holiday while Spotify was active. It also confirmed that Meeting started a short pause and Online released it. The web adapter preserved a pre-existing draft in the self-DM. A separate empty browser session was recognized as requiring sign-in without opening a window.

For GitLab issue #14, a single development daemon delivered a test profile through the rockets API connection and the bloggerbutze web connection. A separate signed-out browser session then received no update, while rockets received the next profile and bloggerbutze retained the previous one. No automation window opened or took focus. Both original profiles were restored and read back.

In the reconnect test, a fresh browser session reported that sign-in was required. After explicit sign-in and closing the login window, the daemon applied the current source status to bloggerbutze. Slack returned the new profile on readback. Only the sign-in window was visible, and the original profile was restored and read back.
