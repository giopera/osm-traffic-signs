#!/usr/bin/env python3
"""Builds data/IT-names.json, the names of the signs that the site loads, from data/IT.json.

Run it after every change to data/IT.json.
"""
import json
from pathlib import Path

DATA = Path(__file__).resolve().parent.parent / "data"

signs = json.loads((DATA / "IT.json").read_text(encoding="utf-8"))
out = {code: sign["name"] for code, sign in signs.items()}
(DATA / "IT-names.json").write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
