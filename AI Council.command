#!/bin/zsh -il
# Starts the AI Council app if it isn't running, then opens it in the browser.
# The project is the folder holding this file, also when started through a link.
app="${0:A:h}"
logs="$HOME/Library/Logs/ai-council"
mkdir -p "$logs"

up() { lsof -nP -iTCP:$1 -sTCP:LISTEN >/dev/null 2>&1 }

up 3001 || (cd "$app/backend" && nohup node server.js >"$logs/backend.log" 2>&1 &)
up 3000 || (cd "$app/frontend" && nohup npm start >"$logs/frontend.log" 2>&1 &)

for i in {1..30}; do
  up 3000 && up 3001 && { open "http://localhost:3000"; echo "AI Council is open. You can close this window."; exit 0 }
  sleep 1
done
echo "AI Council did not start. See the logs in $logs"
read "?Press Return to close."
