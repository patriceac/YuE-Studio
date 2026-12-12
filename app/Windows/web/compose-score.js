"use strict";

function restoreScoreMode(savedMode, abc, voiceBasis) {
  if (savedMode === "current" || savedMode === "new") return savedMode;
  return abc.trim() || voiceBasis ? "current" : "new";
}

function scoreModeAfterStyleEdit(mode, previousStyle, style) {
  return previousStyle.trim() === style.trim() ? mode : "new";
}

function scoreRequestFields(mode, abc, abcOpen) {
  if (mode !== "current") return {abc: "", abc_open: false};
  return {abc, abc_open: Boolean(abc.trim() && abcOpen)};
}

function takeLength(take, current, options) {
  // Older takes only recorded their actual duration. Never shorten one on reuse.
  const seconds = take.request.max_tokens / 25 || Math.max(current, take.seconds || 0);
  return options.find(limit => limit >= seconds) ?? options.at(-1);
}

function takeWarning(truncated) {
  if (truncated?.abc && truncated?.semantic) return "Score and audio cut short";
  if (truncated?.abc) return "Score cut short";
  if (truncated?.semantic || truncated === true) return "Generation limit reached";
  return "";
}
