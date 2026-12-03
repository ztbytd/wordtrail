#!/usr/bin/env bash
set -uo pipefail
adb shell input keyevent 82
./gradlew --no-daemon connectedDebugAndroidTest
result=$?
mkdir -p screenshots
# The emulator action shuts down the device before subsequent workflow steps.
adb pull /sdcard/Android/data/com.wordtrail.app/files/smoke/. screenshots/ || true
adb shell screencap -p /sdcard/wordtrail-device.png
adb pull /sdcard/wordtrail-device.png screenshots/ || true
adb logcat -d -t 1500 > screenshots/logcat.txt || true
exit "$result"
