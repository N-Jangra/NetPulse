#!/usr/bin/env python3
"""Copy the two-palette GNOME Shell stylesheet source into the packaged stylesheet."""
import pathlib
ROOT = pathlib.Path(__file__).resolve().parent.parent
(ROOT / 'stylesheet.css').write_text((ROOT / 'stylesheet.base.css').read_text())
