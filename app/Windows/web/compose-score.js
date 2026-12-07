"use strict";

function restoreScoreMode(savedMode, abc, voiceBasis) {
  if (savedMode === "current" || savedMode === "new") return savedMode;
  return abc.trim() || voiceBasis ? "current" : "new";
}

function scoreModeAfterStyleEdit(mode, previousStyle, style) {
  return previousStyle.trim() === style.trim() ? mode : "new";
}

function scoreRequestFields(mode, abc, abcOpen) {
  if (mode === "new") return {abc: "", abc_open: false};
  return {abc, abc_open: Boolean(abc.trim() && abcOpen)};
}
