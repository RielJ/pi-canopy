// SPDX-License-Identifier: MIT
// Copyright (c) sting8k. License text: ./LICENSE.
// source: @sting8k/pi-vcc@0.12.1 src/core/sanitize.ts
// oxlint-disable no-control-regex -- strips terminal escape and control bytes on purpose
const ANSI_RE = /\x1b\[[0-9;]*[A-Za-z]/g;
const CTRL_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f]/g;

export const sanitize = (text: string): string =>
  text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").replace(ANSI_RE, "").replace(CTRL_RE, "");
