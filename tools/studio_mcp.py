"""Local stdio MCP adapter for a running YuE Studio on Windows (Python 3.10+)."""
import argparse
import ctypes
import json
import sys
import time

PIPE = r"\\.\pipe\YuEStudio.Rehearsal.v1"
VERSIONS = ("2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05")


def schema(properties, required=()):
    return {"type": "object", "properties": properties, "required": list(required), "additionalProperties": False}


def string(description):
    return {"type": "string", "description": description}


sheet = {"title": string("Take title"), "sheet": string("Complete human-readable rehearsal sheet"),
         "style": string("Song-wide style")}
number = {"type": "number"}
note = schema({"syllable": string("Sung syllable"), "phones": string("Optional eSpeak phoneme override"),
               "start": number, "duration": number, "midi": number, "language": string("Optional language override")},
              ["syllable", "start", "duration", "midi"])
track = schema({"name": string("Unique performer or backing track"), "path": string("Absolute path to aligned audio"),
                "artist": string("Saved artist ID or name. Use with notes instead of a raw voice."),
                "voice_version": string("Pinned saved voice version ID. Omit to use the artist's active version."),
                "entrance": string("Anchor name; omit for an ungated recording"),
                "voice": string("Guide voice variant, e.g. f1, f3, m1 or m3"), "language": string("e.g. fr or en-us"),
                "notes": {"type": "array", "items": note, "description": "Use instead of path for a sung guide. Times in seconds."},
                "pan": number, "gain": number})

artist = {"artist": string("Artist ID or exact name")}
version = {"version": string("Saved voice version ID")}

TOOLS = {
    "studio_artists": ("List the local artist library, groups, portraits and saved voice versions.", schema({})),
    "studio_save_artist": ("Create or edit an individual artist or group. To assign artists to a group, set its members.",
        schema({"id": string("Existing entry ID for editing"), "name": string("Artist or group name"),
                "kind": {"enum": ["artist","group"]}, "voice_type": {"enum": ["","female","male"]},
                "description": string("Voice or group description"),
                "members": {"type":"array","items":{"type":"string"},"description":"Group member IDs or names"}},
               ["name","kind"])),
    "studio_artist_photo": ("Copy a local JPG, PNG or WebP to the artist library. Pass an empty path to detach the photo.",
        schema({**artist, "path": string("Absolute path to the photo")}, ["artist","path"])),
    "studio_generate_artist_audition": ("Render a High quality solo audition on the artist's card using a shared French lyric and melody. "
        "Track it in studio_status auditions and use studio_save_voice with the completed source to keep the version.",
        schema({**artist, "label": string("Version label"), "direction": string("Optional vocal performance direction")},
               ["artist","label"])),
    "studio_save_voice": ("Keep a completed artist audition, a voice used in a layered take (source and track), or "
        "an imported singing sample with its reference (sample and reference). Set activate to select the version.",
        schema({**artist, "label": string("Version label"), "variant": string("Guide voice variant, e.g. f3, f1, m3, m1"),
                "language": string("eSpeak language, e.g. fr or en-us"), "source": string("Completed take audio.flac"),
                "track": string("Name of the voice track in the take"), "activate":{"type":"boolean"},
                "sample": string("Path to a singing audition WAV or FLAC"),
                "reference": string("Path to the reusable reference voice WAV or FLAC")},
               ["artist","label"])),
    "studio_set_active_voice": ("Select a saved voice for future tracks by the artist.",
        schema({**artist, **version}, ["artist","version"])),
    "studio_open_artists": ("Open the artist library in Studio, optionally on a specific artist.", schema(artist)),
    "studio_delete_voice": ("Permanently delete a saved voice and its audio files. Clear the artist's active voice if selected.",
        schema({**artist, **version}, ["artist","version"])),
    "studio_discard_artist_audition": ("Permanently delete an audition take from its artist's card.",
        schema({**artist, "path": string("Audition audio.flac path")}, ["artist","path"])),
    "studio_play_voice": ("Play the saved audition sample in Studio. Omit version to play the active voice.",
        schema({**artist, **version}, ["artist"])),
    "studio_status": ("Read the open song, playback and visible queue.", schema({})),
    "studio_guidance": ("Inspect sung words, named artists and scoped directions in the open composition or supplied text.",
                        schema({"sheet": string("Optional lyrics or rehearsal sheet to inspect without editing Compose")})),
    "studio_apply_sheet": ("Apply the open composition's vocal cues to a new mix of a saved layered take. "
                           "Named singers, joins, solos and soft passages use the original aligned stems. "
                           "Supply optional revised text or title without changing Compose. Inspect the returned guidance report.",
                           schema({"source":string("Original layered take audio.flac"),"sheet":sheet["sheet"],"title":sheet["title"]}, ["source"])),
    "studio_set_sheet": ("Open or revise the rehearsal sheet in Compose.", schema({**sheet, "abc": string("Optional complete ABC score"),
                                                                                   "instrumental": {"type":"boolean"}}, sheet)),
    "studio_generate": ("Queue the open composition. Named artist parts use their saved voices on separate timed tracks over a YuE backing.",
                        schema({"quality": {"enum": ["draft", "full"]}})),
    "studio_play": ("Play a completed take in the desktop app.", schema({"path": string("Library audio.flac")}, ["path"])),
    "studio_pause": ("Pause the Studio player.", schema({})),
    "studio_render": ("Render a saved YuE draft at full quality using the same musical tokens.",
                      schema({"path": string("Library audio.flac")}, ["path"])),
    "studio_take": ("Read a completed take's saved sheet, source recordings and lyric anchors.",
                    schema({"path": string("Library audio.flac")}, ["path"])),
    "studio_mix": ("Create a layered take from separate, aligned mono/stereo recordings. Supply a common sample rate, "
                   "frame count and time origin. Or supply a backing recording first and individual pitched guide voices using notes. "
                   "The sheet applies named solos, entrances and soft dynamics at supplied lyric anchors or scored syllables. "
                   "Qualify repeated anchors as 'section / lyric'. Premix levels with headroom. The app preserves copies of every part.",
                   schema({**sheet, "tracks": {"type": "array", "items": track},
                           "anchors": {"type": "object", "additionalProperties": {"type": "number"},
                                       "description": "Lyric or section labels mapped to seconds from take start"}},
                          ["title", "sheet", "tracks", "anchors"])),
    "studio_move_entrance": ("Make a new take by opening only the named tracks from a different lyric anchor. "
                             "Uses the same recordings at their original timeline positions. Supply the revised sheet.",
                             schema({**sheet, "source": string("Existing layered take audio.flac"),
                                     "singers": {"type": "array", "items": {"type": "string"}},
                                     "anchor": string("Named anchor or unique sung phrase in a scored vocal track")}, ["title", "sheet", "source", "singers", "anchor"])),
}


def studio_call(name, args):
    deadline = time.monotonic() + 8
    while True:
        try:
            pipe = open(PIPE, "r+b", buffering=0)
            break
        except OSError as error:
            if time.monotonic() >= deadline:
                raise RuntimeError("Open YuE Studio with rehearsal control and retry.") from error
            if getattr(error, "winerror", None) == 231:
                ctypes.windll.kernel32.WaitNamedPipeW(PIPE, 200)
            else:
                time.sleep(0.1)
    with pipe:
        wire = json.dumps({"tool": name, "arguments": args}, ensure_ascii=False).encode("utf-8") + b"\n"
        pipe.write(wire)
        with open(pipe.fileno(), "rb", closefd=False) as reader:
            answer = json.loads(reader.readline())
    if "error" in answer:
        raise ValueError(answer["error"])
    return answer["result"]


def handle(msg):
    method = msg.get("method")
    if "id" not in msg:
        return None
    reply = {"jsonrpc": "2.0", "id": msg["id"]}
    params = msg.get("params", {})
    if method == "initialize":
        requested = params.get("protocolVersion")
        result = {"protocolVersion": requested if requested in VERSIONS else VERSIONS[0],
                  "capabilities": {"tools": {}}, "serverInfo": {"name": "yue-studio", "version": "0.11.3"}}
    elif method == "ping":
        result = {}
    elif method == "tools/list":
        result = {"tools": [{"name": n, "description": desc, "inputSchema": inputs}
                            for n, (desc, inputs) in TOOLS.items()]}
    elif method == "tools/call" and params.get("name") in TOOLS:
        try:
            value = studio_call(params["name"], params.get("arguments", {}))
            result = {"content": [{"type": "text", "text": json.dumps(value, ensure_ascii=False)}]}
        except (OSError, RuntimeError, ValueError) as error:
            result = {"isError": True, "content": [{"type": "text", "text": str(error)}]}
    else:
        return {**reply, "error": {"code": -32602 if method == "tools/call" else -32601, "message": "Unknown tool or method"}}
    return {**reply, "result": result}


if __name__ == "__main__":
    argparse.ArgumentParser(description=__doc__).parse_args()
    for line in sys.stdin.buffer:
        try:
            reply = handle(json.loads(line))
        except (ValueError, TypeError, AttributeError) as error:
            reply = {"jsonrpc": "2.0", "id": None, "error": {"code": -32600, "message": str(error)}}
        if reply is not None:
            sys.stdout.buffer.write(json.dumps(reply, ensure_ascii=False).encode("utf-8") + b"\n")
            sys.stdout.buffer.flush()
