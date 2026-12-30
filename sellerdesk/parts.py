"""Sends the desktop app only what changed since its last read.

The app asks for the same replies every half minute and most of each one is the same as before. It names the
pieces it already holds by hash (X-Have), and gets every hash of the new reply plus only the pieces it lacks.
The server remembers nothing about its clients, so a restart or a second PC needs no special care.
"""

from __future__ import annotations

import hashlib
import json
import zlib

SPLIT_OVER = 100    # a longer list or dict goes out in chunks, so one changed row doesn't resend the rest
CHUNK = 4           # rows per chunk, about; grows so that a reply never has far more than MOST_CHUNKS
MOST_CHUNKS = 150   # every hash travels both ways on each read, and the app's header has to stay under 6000


def _hash(value) -> str:
    return hashlib.sha1(json.dumps(value).encode()).hexdigest()[:12]


def _chunks(rows, name):
    """Cuts after rows picked by their own name, so a row added at the top moves only the first cut."""
    size = max(CHUNK, len(rows) // MOST_CHUNKS)
    chunk = []
    for row in rows:
        chunk.append(row)
        if zlib.crc32(name(row).encode()) % size == 0:
            yield chunk
            chunk = []
    if chunk:
        yield chunk


def answer(value: dict, have: str) -> dict:
    """{"parts": {key: hash, or {"list" | "dict": [hashes]}}, "new": {hash: piece the client lacks}}"""
    held = {h.strip() for h in have.split(",")}
    new = {}

    def piece(part):
        h = _hash(part)
        if h not in held:
            new[h] = part
        return h

    parts = {}
    for key, part in value.items():
        if isinstance(part, dict) and len(part) > SPLIT_OVER:
            parts[key] = {"dict": [piece(dict(c)) for c in _chunks(list(part.items()), lambda row: str(row[0]))]}
        elif isinstance(part, list) and len(part) > SPLIT_OVER and all(isinstance(r, dict) and "id" in r for r in part):
            parts[key] = {"list": [piece(c) for c in _chunks(part, lambda row: str(row["id"]))]}
        else:
            parts[key] = piece(part)
    return {"parts": parts, "new": new}
