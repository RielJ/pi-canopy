# shellcheck shell=bash
# retry: a failed turn goes on after Retry. Sourced by journey.sh.

journey_retry() {
  ensure_paired
  ensure_project

  # 1. The model fails, and the turn offers Retry.
  if need add-project failed; then
    start_chat "fail now" || true
    if wait_jsf 'return flat().includes("scripted failure") && all("button").some((b) => txt(b) === "Retry");' 45; then
      record failed PASS "the failed turn shows its reason and Retry"
    else
      record failed FAIL "$(jsf 'return flat().slice(-300);' 2>/dev/null)"
    fi
    shot 02-failed
  fi

  # 2. Retry starts a turn in the same session, and its answer arrives.
  if need failed goes-on; then
    click_el 'return all("button").find((b) => txt(b) === "Retry");' || true
    if wait_jsf 'return replies() >= 1 && !all("button").some((b) => txt(b) === "Retry");' 45; then
      record goes-on PASS "the session answered and Retry is gone"
    else
      record goes-on FAIL "replies $(jsf 'return replies();' 2>/dev/null): $(jsf 'return flat().slice(-300);' 2>/dev/null)"
    fi
    shot 03-goes-on
  fi
}
