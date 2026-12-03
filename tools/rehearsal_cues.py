"""Resolve authored vocal cues against an aligned score and apply them to the mix."""
import re
import unicodedata


def key(text):
    return "".join(c for c in unicodedata.normalize("NFC", text).casefold() if c.isalnum())


def sung_words(lyrics):
    return key(" ".join(line for line in lyrics.splitlines() if not line.strip().startswith("[")))


def note_spans(phrase, notes):
    """Match complete syllables, including words split over several pitched notes."""
    for index, note in enumerate(notes):
        found = ""
        for i in range(index, len(notes)):
            part = notes[i]
            token = part["syllable"]
            if not found and not phrase.startswith(key(token)):
                token = re.sub(r"^[cdjlmnstqu]+['’]", "", token, flags=re.I)
            found += key(token)
            if found == phrase:
                yield note["start"], part["start"] + part["duration"]
                break
            if not phrase.startswith(found):
                break


def cue_time(cue, anchors, parts):
    phrase = key(cue["at"])
    if phrase:
        labels = [cue["section"] + " / " + cue["at"]]
        occurrence = cue.get("occurrence")
        if not occurrence:
            labels.append(cue["at"])
        for label in labels:
            matches = {time for name, time in anchors.items() if key(label) == key(name)}
            if len(matches) == 1:
                return matches.pop()
        times = sorted({round(start, 6) for notes in parts for start, _ in note_spans(phrase, notes)})
        if occurrence:
            if len(times) == occurrence["count"]:
                return times[occurrence["index"]]
            raise ValueError(f'Give this repeated lyric a scoped anchor: {labels[0]}.')
        if len(times) == 1:
            return times[0]
    raise ValueError(f'Give this cue a timed anchor: {cue["section"]} / {cue["at"] or cue["instruction"]}.')


def compile_mix(guidance, anchors, tracks, style):
    by_artist = {}
    parts = {}
    for track in tracks:
        artist = track.get("artist_voice", {}).get("name", track["name"])
        by_artist.setdefault(key(artist), []).append(track["name"])
        parts[track["name"]] = track.get("notes", track.get("guide", {}).get("notes", []))
    controls = [c for c in guidance["cues"] if c["action"] != "direction"]
    singers = {}
    for cue in controls:
        for artist in cue["artists"]:
            names = by_artist.get(key(artist))
            if not names:
                raise ValueError(f"Supply a separate vocal track for {artist}.")
            singers[artist] = names
    # Include other identified vocal stems when a solo excludes them.
    vocals = {name for names in singers.values() for name in names}
    known = {key(name) for name in guidance.get("libraryArtists", [])}
    vocals.update(t["name"] for t in tracks if t.get("artist_voice") or t.get("notes") or t.get("guide") or key(t["name"]) in known)
    if any(c["action"] in ("set","join","soft") for c in controls) and not vocals:
        raise ValueError("Supply the vocal tracks named in the lyrics.")
    applied, checked, score_directions, scheduled = [], [], [], []
    tempo = re.search(r"(\d+(?:\.\d+)?)\s*bpm\b", style + " " + guidance.get("directions", ""), re.I)
    meter = re.search(r"\b(\d+)/4\b", style + " " + guidance.get("directions", ""))
    beat = 60 / float(tempo[1]) if tempo and float(tempo[1]) > 0 else None
    for cue in guidance["cues"]:
        instruction = cue["instruction"]
        if cue["action"] == "direction":
            if re.search(r"premier temps|downbeat", instruction, re.I) and cue["at"] and beat and meter:
                try:
                    time = cue_time(cue, anchors, parts.values())
                except ValueError:
                    pass
                else:
                    beats = (time - anchors.get("Bar 1", 0)) / beat
                    bar = int(meter[1])
                    if bar and abs(beats - round(beats / bar) * bar) > .05:
                        raise ValueError(f'The scored onset of “{cue["at"]}” misses the requested downbeat.')
                    if bar:
                        checked.append({"check":"downbeat", "at":cue["at"], "seconds":time})
                        continue
            # Section labels alone need no musical action.
            if instruction != cue["section"] or not re.fullmatch(
                    r"(?:(?:le|la|the|premier|dernier|first|last)\s+)*(?:refrain|chorus|verse|couplet|pont|bridge|intro|interlude|outro)(?: \d+)?",
                    instruction, re.I):
                score_directions.append(instruction)
            continue
        try:
            time = cue_time(cue, anchors, parts.values())
        except ValueError:
            if cue["action"] not in ("ensemble", "pickup"):
                raise
            score_directions.append(instruction)
            continue
        selected = {name for artist in cue["artists"] for name in singers[artist]}
        scheduled.append((time, cue, selected))
    scheduled.sort(key=lambda event: event[0])
    levels = {name: 1. for name in vocals}
    automation = {name: [] for name in vocals}
    mentioned = set()
    for _, cue, selected in scheduled:
        if cue["action"] == "join":
            for name in selected - mentioned:
                levels[name] = 0.
                automation[name].append([0, 0.])
        mentioned.update(selected)
    for time, cue, selected in scheduled:
        action = cue["action"]
        if action == "restBefore":
            if not beat or time < beat:
                raise ValueError(f'Supply the tempo and leave one beat before “{cue["at"]}”.')
            applied.append({"action":"silence", "at":cue["at"], "seconds":time-beat, "end":time, "artists":[]})
            continue
        if action == "ensemble":
            active = sorted(name for name, gain in levels.items() if gain)
            if len(active) != 4:
                raise ValueError(f'The sheet calls for four voices on “{cue["at"]}”; the cast has {len(active)}.')
            evidence = {"check":"four voices", "at":cue["at"], "seconds":time, "artists":active}
            if cue.get("wholePhrase"):
                ends = [next((end for start, end in note_spans(key(cue["at"]), parts[name]) if abs(start-time)<.02), None)
                        for name in active]
                if all(end is not None for end in ends):
                    if any(time < at < max(ends) and later["action"]=="set" and not set(active)<=singers_at
                           for at, later, singers_at in scheduled):
                        raise ValueError(f'A later solo interrupts the four voices on “{cue["at"]}”.')
                    evidence["through_seconds"] = min(ends)
                else:
                    score_directions.append(cue["instruction"])
            checked.append(evidence)
            continue
        if cue["low"]:
            def onsets(names):
                return [n["midi"] for name in names for n in parts[name] if abs(n["start"]-time)<.02]
            lead = onsets({name for name in vocals-selected if levels[name]})
            harmony = onsets(selected)
            if lead and harmony:
                if max(harmony) >= max(lead):
                    raise ValueError(f'Score a lower harmony for {", ".join(sorted(selected))} on “{cue["at"]}”.')
                checked.append({"check":"low entrance", "at":cue["at"], "midi":harmony, "lead_midi":lead})
            else:
                score_directions.append(cue["instruction"])
        if action == "set":
            levels = {name: float(name in selected) for name in vocals}
        elif action == "join":
            levels.update(dict.fromkeys(selected, 1.))
        if cue["soft"]:
            for name in selected or vocals:
                if levels[name]:
                    levels[name] = .5
        for name, level in levels.items():
            previous = automation[name][-1][1] if automation[name] else 1.
            if previous != level:
                automation[name].append([time, level])
        if action != "pickup":
            applied.append({"at":cue["at"], "seconds":time, "action":action, "artists":sorted(selected),
                            "soft":cue["soft"]})
        if re.search(r"levée|pickup", cue["instruction"], re.I) and meter and beat:
            later = [c["seconds"] for c in checked if c["check"]=="downbeat" and 0 < c["seconds"]-time < int(meter[1])*beat]
            if later:
                checked.append({"check":"pickup", "at":cue["at"], "beats_before_downbeat":round((min(later)-time)/beat,4)})
            else:
                score_directions.append(cue["instruction"])
        elif re.search(r"levée|pickup|whisper|murmur|parlé|spoken|elle tient", cue["instruction"], re.I):
            score_directions.append(cue["instruction"])
    return automation, {"applied":applied, "checked":checked, "score_directions":list(dict.fromkeys(score_directions))}


def apply_levels(samples, start, rate, changes):
    """Write gain changes at sample boundaries without altering the source recording."""
    stop = start + len(samples)
    cursor, gain = 0, 1.
    for time, level in changes:
        at = round(time * rate)
        if at >= stop:
            break
        offset = max(0, at - start)
        if gain != 1.:
            samples[cursor:offset] *= gain
        cursor, gain = offset, level
    if gain != 1.:
        samples[cursor:] *= gain
