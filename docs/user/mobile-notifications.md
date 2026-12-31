# Mobile notifications

Stoke for Android shows a notification when an agent finishes, fails, or needs your approval or input, even when the app is closed. Tap it to open that chat. Factory chats never alert.

Your own Stoke server sends these alerts straight to Firebase Cloud Messaging. There's no hosted relay and no account to sign in to.

## Server setup (once, by the server owner)

- Run Stoke desktop Beta 19 or later on the server the phone connects to.
- Create a Firebase project with an Android app for `com.putmantechnologies.putmancode`, and make sure **Firebase Cloud Messaging API (V1)** is enabled.
- Create a service-account key that can send messages. Save it as `<state dir>/push/fcm-service-account.json` with permissions `600`, or point `PUTMANCODE_FCM_SERVICE_ACCOUNT_FILE` at it. The server reads it again without a restart.
- The phone app must be built with the same project's `google-services.json`. The build reads it from `PUTMANCODE_GOOGLE_SERVICES_FILE` or `~/.config/putmancode/google-services.json`. Without it the app builds, but it can't receive notifications.

## On the phone

- The app asks for notification permission the first time it connects to a server.
- **More → General → Notifications** has the on/off switch, a status line for each server, a link to Android settings if you denied permission, and **Send test notification**.
- The phone registers with every server it connects to and registers again after a reconnect. Turning the switch off unregisters it.

## Notes

- While the app is open, alerts show as a banner, except for the chat already on screen.
- While you're at a computer with the Stoke desktop app open, phone alerts wait, even with another app in front. Unread ones arrive once the computer locks, sleeps, or goes unused for 5 minutes. With Stoke in a browser, they wait only while its window is in front.
- iOS doesn't get notifications yet.
- Force-stopping Stoke in Android settings pauses notifications until you open the app again.
- If you move the server to another machine, copy `<state dir>/push/`. It holds the Firebase key and the list of registered phones.
