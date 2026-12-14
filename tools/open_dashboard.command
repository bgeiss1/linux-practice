#!/usr/bin/env bash
# Started in Terminal by the "Linux Practice Dashboard" app. macOS does not let a homemade app read folders on
# the Desktop, but Terminal can, so the app hands the start-up to Terminal.
bash "$(dirname "$0")/open_dashboard.sh" && echo "Linux Practice Dashboard is running. You can close this window."
