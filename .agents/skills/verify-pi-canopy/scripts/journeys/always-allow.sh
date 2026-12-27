# shellcheck shell=bash
# always-allow: a read outside the worktree asks once. "Always allow" saves its folder to the
# project, the next read there runs without a card, and Settings lists the folder. Sourced by
# journey.sh. The scripted steps are in packages/host/src/features/testing/scripted-tree.ts: two
# reads, one turn after the other, of files in `acceptance-docs` in the temp folder.

journey_always_allow() {
  local docs
  docs="$(cd "${TMPDIR:-/tmp}" && pwd -P)/acceptance-docs"
  mkdir -p "$docs"
  echo "first outside file" >"$docs/one.md"
  echo "second outside file" >"$docs/two.md"
  ensure_paired
  ensure_project

  if need add-project card; then
    if start_chat "core: read outside" &&
      wait_jsf 'const s = document.querySelector("[data-role=card-stepper]"); return !!s && txt(s).includes("one.md") && txt(s).includes("acceptance-docs without asking");' 45; then
      record card PASS "the card names the folder Always allow saves"
    else
      record card FAIL "$(jsf 'return flat().slice(-400);' 2>/dev/null)"
    fi
    shot 01-card
  fi

  if need card always; then
    click_el 'return all("[data-role=card-stepper] button").find((b) => txt(b) === "Always allow");' || true
    # The script says this only after both reads. A second card would hold it back.
    if wait_jsf 'return conversation().includes("Read both files.") && !document.querySelector("[data-role=card-stepper]");' 45; then
      record always PASS "both reads ran after one answer"
    else
      record always FAIL "$(jsf 'return flat().slice(-400);' 2>/dev/null)"
    fi
    shot 02-read
  fi

  if need always settings; then
    ab open "$ORIGIN/p/$PROJECT_ID/settings" >/dev/null
    if wait_jsf "return all('button').some((b) => b.getAttribute('aria-label') === $(json "Remove $docs"));" 15; then
      record settings PASS "Settings lists $docs"
    else
      record settings FAIL "$(jsf 'return flat().slice(-600);' 2>/dev/null)"
    fi
    click_el "return all('button').find((b) => b.getAttribute('aria-label') === $(json "Remove $docs"));" || true
    if wait_jsf "return !all('button').some((b) => b.getAttribute('aria-label') === $(json "Remove $docs"));" 10; then
      record remove PASS "removed again"
    else
      record remove FAIL "still listed"
    fi
    shot 03-settings
  fi
  rm -f "$docs/one.md" "$docs/two.md"
  rmdir "$docs" 2>/dev/null || true
}
