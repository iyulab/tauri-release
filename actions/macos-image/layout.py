#!/usr/bin/env python3
"""Writes the `.DS_Store` that tells Finder how to open a disk image: a small window without a toolbar
or sidebar, large icons, the app on the left and the link to Applications on the right.

    layout.py <folder> <App.app>

Written as bytes rather than by scripting Finder, so it runs unattended and the same names give the same
file. The format is Finder's own and undocumented; what is written is the smallest file of that shape —
one leaf of records in a buddy-allocated store — with the standard library alone.
"""
import plistlib
import struct
import sys
from pathlib import Path

WINDOW = (200, 120, 600, 400)  # left, top, width, height — the height includes the title bar
ICON = 128
APP_AT, APPLICATIONS_AT = (160, 180), (440, 180)  # icon centers, from the window's top left

# Offsets count from after the file's first four bytes. Each block is a power of two, placed at a multiple of its size.
TREE, TREE_BITS = 0x20, 5
ROOT, ROOT_BITS = 0x800, 11
LEAF, LEAF_BITS = 0x1000, 12
END = LEAF + (1 << LEAF_BITS)


def record(name, code, kind, value):
    if kind == b"blob":
        value = struct.pack(">I", len(value)) + value
    utf16 = name.encode("utf-16-be")
    return struct.pack(">I", len(utf16) // 2) + utf16 + code + kind + value


def position(at):
    return struct.pack(">IIIHH", *at, 0xFFFFFFFF, 0xFFFF, 0)


def records(app):
    left, top, width, height = WINDOW
    window = {
        "WindowBounds": f"{{{{{left}, {top}}}, {{{width}, {height}}}}}",
        "ShowToolbar": False, "ShowSidebar": False, "ContainerShowSidebar": False,
        "ShowStatusBar": False, "ShowPathbar": False, "ShowTabView": False,
    }
    icons = {
        "viewOptionsVersion": 1, "arrangeBy": "none", "iconSize": float(ICON), "textSize": 13.0,
        "gridSpacing": 100.0, "gridOffsetX": 0.0, "gridOffsetY": 0.0,
        "labelOnBottom": True, "showIconPreview": True, "showItemInfo": False,
        # The system's own background, light or dark. Finder takes none of these settings when the color is left out.
        "backgroundType": 0, "backgroundColorRed": 1.0, "backgroundColorGreen": 1.0, "backgroundColorBlue": 1.0,
    }
    plist = lambda value: plistlib.dumps(value, fmt=plistlib.FMT_BINARY)
    entries = [
        (".", b"bwsp", b"blob", plist(window)),
        (".", b"icvp", b"blob", plist(icons)),
        (".", b"vSrn", b"long", struct.pack(">I", 1)),
        (".", b"vstl", b"type", b"icnv"),
        ("Applications", b"Iloc", b"blob", position(APPLICATIONS_AT)),
        (app, b"Iloc", b"blob", position(APP_AT)),
    ]
    # Finder looks records up in this order: by name without case, then by code.
    return [record(*e) for e in sorted(entries, key=lambda e: (e[0].lower(), e[1]))]


def store(app):
    kept = records(app)
    leaf = struct.pack(">II", 0, len(kept)) + b"".join(kept)
    if len(leaf) > 1 << LEAF_BITS:
        raise ValueError(f"the name is too long: {app}")
    # Root node (block 2), height, records, nodes, page size.
    tree = struct.pack(">5I", 2, 0, len(kept), 1, 0x1000)

    blocks = [ROOT | ROOT_BITS, TREE | TREE_BITS, LEAF | LEAF_BITS]
    root = struct.pack(">II", len(blocks), 0) + struct.pack(">256I", *blocks, *[0] * (256 - len(blocks)))
    root += struct.pack(">I", 1) + b"\x04DSDB" + struct.pack(">I", 1)
    # What is free: the gaps between the blocks above, then everything from the end of the file up to 2 GB.
    used = {ROOT_BITS, LEAF_BITS, 31}
    for bits in range(32):
        free = [1 << bits] if bits > TREE_BITS and bits not in used else []
        root += struct.pack(f">I{len(free)}I", len(free), *free)

    data = bytearray(END)
    data[0:36 - 4] = b"Bud1" + struct.pack(">III", ROOT, 1 << ROOT_BITS, ROOT) + struct.pack(">4I", 0x100C, 0x87, 0x200B, 0)
    for at, block in ((TREE, tree), (ROOT, root), (LEAF, leaf)):
        data[at:at + len(block)] = block
    return struct.pack(">I", 1) + bytes(data)


if __name__ == "__main__":
    folder, app = sys.argv[1:]
    Path(folder, ".DS_Store").write_bytes(store(app))
