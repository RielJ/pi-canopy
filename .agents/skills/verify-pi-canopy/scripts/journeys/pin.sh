# shellcheck shell=bash
# pin: sign in at 127.0.0.1 with a PIN (pi-canopy-spec.md §8) while `publicUrl` is https, which is
# when the session cookie would be `Secure`. Sourced by journey.sh; restart_server is in restart.sh.
# The run's config.json is put back at the end, so other journeys can pair again.

PIN_OK="246810"

# pin_try PIN: type it and press Enter.
pin_try() { ab fill "#pin" "$1" >/dev/null && ab press Enter >/dev/null; }

# pin_config JSON: the run's config.json, read by the restarted server.
pin_config() { printf '%s\n' "$1" >"$SCRATCH_HOME/.config/pi-canopy/config.json" && restart_server USR2; }

journey_pin() {
  local config="$SCRATCH_HOME/.config/pi-canopy/config.json" before="{}"
  [[ -f "$config" ]] && before="$(cat "$config")"
  mkdir -p "$(dirname "$config")"

  # 1. No session: the PIN box, not the pair screen. No with_timeout: it gives the command no stdin.
  if pin_config '{"publicUrl":"https://box.example.ts.net"}' &&
    (cd "$REPO/packages/core" && printf %s "$PIN_OK" | HOME="$SCRATCH_HOME" PI_CANOPY_PORT="$PORT" \
      PI_CANOPY_DATA_DIR="$(data_dir "$SCRATCH_HOME")" bun src/app/main.ts pin) &&
    ab open "$ORIGIN/" >/dev/null && wait_js '!!document.querySelector("#pin")' 15; then
    record ask PASS "$(js 'document.activeElement.id === "pin" ? "the PIN box has focus" : "the PIN box shows"')"
  else
    record ask FAIL "no PIN box: $(jsf 'return txt(document.body).slice(0, 200);' 2>/dev/null)"
  fi
  shot 01-ask

  # 2. A wrong PIN says so and keeps the app shut.
  if need ask wrong; then
    if pin_try 111111 && wait_jsf 'return all("[role=alert]").some((e) => txt(e) === "Wrong PIN.");' 10 && ! session_paired; then
      record wrong PASS "Wrong PIN., and GET /api/chats is refused"
    else
      record wrong FAIL "$(jsf 'return txt(document.body).slice(0, 200);' 2>/dev/null)"
    fi
    shot 02-wrong
  fi

  # 3. The right one opens the app.
  if need ask right; then
    if pin_try "$PIN_OK" && wait_js '!document.querySelector("#pin")' 15 && session_paired; then
      record right PASS "signed in at $(js 'location.pathname')"
    else
      record right FAIL "$(jsf 'return txt(document.body).slice(0, 200);' 2>/dev/null)"
    fi
    shot 03-right
  fi

  # 4. The cookie is a plain one: a `__Secure-` one would be refused by Safari over http.
  if need right reload; then
    ab reload >/dev/null
    local names; names="$(ab cookies 2>/dev/null | grep -o '[A-Za-z_-]*better-auth\.session_token' | sort -u | tr '\n' ' ')"
    if wait_js 'document.readyState === "complete"' 10 && session_paired && [[ "$names" == "better-auth.session_token " ]]; then
      record reload PASS "still signed in with $names"
    else
      record reload FAIL "cookies: ${names:-none}"
    fi
  fi

  # 5. The PIN box on a narrow window.
  ab cookies clear >/dev/null
  ab set viewport 390 844 >/dev/null
  ab open "$ORIGIN/" >/dev/null
  if wait_js '!!document.querySelector("#pin") && document.documentElement.scrollWidth <= innerWidth' 15; then
    record phone PASS "fits 390 px"
  else
    record phone FAIL "no PIN box, or it is wider than 390 px"
  fi
  shot 04-phone

  pin_config "$before" || record restore FAIL "the server did not come back with its own config.json"
}
