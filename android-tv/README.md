# Kit’s Media Room for Android TV

The app opens the hosted [TV edition](https://c-kendrick.github.io/media-room/tv/) in a fullscreen Android WebView. The site handles sign-in, collections and browsing. Its updates reach an installed app through the usual website deployment.

Signed-in TV and Android TV WebView rollout checks remain tracked in [#248](https://github.com/c-kendrick/media-room/issues/248).

## Build a sideload APK

Open this directory as a project in Android Studio with Android SDK Platform 36 installed, or run the Gradle wrapper from this directory with JDK 17 or later and the SDK configured.

```powershell
.\gradlew.bat :app:assembleDebug
```

The signed APK is written to `app/build/outputs/apk/debug/app-debug.apk`. It targets Android TV and Google TV devices on Android 8.0 or later. Keep the device's Android System WebView up to date so it can render the hosted site.

For an in-place update, use the same signing key. The debug build uses the local Android debug key. The WebView keeps its own site data across app restarts and in-place updates.
