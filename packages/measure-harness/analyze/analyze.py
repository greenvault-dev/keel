#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.12"
# dependencies = ["numpy==2.5.5", "scipy==1.18.1", "pillow==13.0.0"]
# [tool.uv]
# exclude-newer = "2026-12-01T00:00:00Z"
# ///
"""Turn a harness screen recording into timed positions and fitted springs.

  analyze.py clock <video> --out <dir> [--roi x0,y0,x1,y1]
                                            extract frames and decode each frame's true time
                                            from the on-screen clock -> <dir>/frames.csv
  analyze.py track <dir> --line y=<px> | x=<px> [--range a,b] [--edge rise|fall] [--pick first|last] [--channel luma|r|g|b] [--thresh 0.5]
                                            position of a brightness edge along one pixel line,
                                            per frame -> <dir>/track.csv
  analyze.py fit <csv> [--from t0] [--to t1] [--target v] [--min-travel 1]
                                            fit a damped spring to time,value samples; start and
                                            initial velocity are the value and its rate of change
                                            per second at --from (positive while the value grows)

The clock is the harness's Picture-in-Picture tile: a green bar that crosses once per second
above a magenta bar that crosses once per 10 s. Recorder timestamps drift when the screen is
idle; the bars give each frame's real time. All pixel values are video pixels, not points.
Run it as `uv run --script analyze.py ...`. It writes only inside the folders it is given, never
inside the package it ships in. ffmpeg and ffprobe run with argument lists and time limits.
"""

from __future__ import annotations

import argparse
import csv
import fcntl
import json
import math
import subprocess
import sys
from collections.abc import Iterable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np
from PIL import Image
from scipy.optimize import least_squares

# The tile as the host app draws it (Host/PipClock.swift: W, H and the bar width). A test holds
# these three numbers equal to the Swift source.
TILE_W_PX = 192
TILE_H_PX = 108
BAR_PX = 6
BAR_TRAVEL = (TILE_W_PX - BAR_PX) / TILE_W_PX  # the bar's left edge travels this share of the width
BAR_WIDTH = BAR_PX / TILE_W_PX
TILE_ASPECT = TILE_W_PX / TILE_H_PX

Bar = tuple[float, int, int]  # centre x, top row, bottom row
Bars = tuple[Bar, Bar]  # green (1 s period), magenta (10 s period)


class ClockError(Exception):
    """The clock could not be read at all."""


# ---------------------------------------------------------------- I/O


STALE_RESULTS = ("frames.csv", "track.csv")  # written from the frames; stale once they are replaced


def clear_frames(out: Path) -> list[str]:
    """Remove this tool's own extracted frames (f_<number>.png) from out, and the results made
    from them (frames.csv, track.csv), and nothing else. Returns the names of removed results."""
    for old in frame_files(out):
        if old.is_file():
            old.unlink()
    removed = []
    for name in STALE_RESULTS:
        if (out / name).is_file():
            (out / name).unlink()
            removed.append(name)
    return removed


def tool_root() -> Path:
    """The folder outputs must stay out of: the installed package when this script sits in its
    analyze/ folder, otherwise the script's own folder."""
    here = Path(__file__).resolve().parent
    if here.name == "analyze" and (here.parent / "package.json").is_file():
        return here.parent
    return here


def refuse_inside_tool(path: Path) -> None:
    """Outputs never land inside the package this script ships in (or next to a loose copy)."""
    root = tool_root()
    target = path.resolve()
    if target == root or root in target.parents:
        sys.exit(f"refusing to write inside {root}; pass a folder of your own")


LOCK_NAME = ".analyze.lock"


def refuse_non_folder(path: Path, what: str) -> None:
    """Stop with one line when an output folder's path names something that is not a folder,
    such as the video itself when the video and --out are swapped."""
    if path.exists() and not path.is_dir():
        sys.exit(f"{what} {path} is a file, not a folder; pass a folder for the frames and results")
    for parent in path.parents:
        if parent.exists() and not parent.is_dir():
            sys.exit(f"{what} {path} lies under {parent}, which is a file, not a folder")


@contextmanager
def folder_lock(folder: Path) -> Iterator[None]:
    """Hold the folder for one clock or track run. A second run on the same folder stops with a
    message instead of mixing its frames and results with the first one's."""
    refuse_non_folder(folder, "the output folder")
    folder.mkdir(parents=True, exist_ok=True)
    with open(folder / LOCK_NAME, "a") as fh:
        try:
            fcntl.flock(fh, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            sys.exit(f"another analyze.py run is using {folder}; wait for it or pass another folder")
        try:
            yield
        finally:
            fcntl.flock(fh, fcntl.LOCK_UN)


def frame_number(f: Path) -> int:
    """The number in an extracted frame's name (f_<number>.png), counted from 1."""
    return int(f.stem[2:])


def frame_files(out: Path) -> list[Path]:
    """This tool's extracted frames (f_<number>.png) in frame order: by number, not by name
    (f_100000 sorts between f_10000 and f_10001 as text)."""
    found = [f for f in out.glob("f_*.png") if f.stem[2:].isascii() and f.stem[2:].isdigit()]
    return sorted(found, key=frame_number)


# Time limits for ffmpeg and ffprobe. Measured here: extracting PNG frames from a 60 fps
# phone-screen-sized portrait H.264 video took 1.43 s per video second on a loaded 10-core machine, listing frame
# timestamps 0.29 s per second. The limits leave about 20 times that.
PROBE_LIMIT_S = 60
EXTRACT_S_PER_VIDEO_S = 30
LIST_S_PER_VIDEO_S = 6
NO_DURATION_LIMIT_S = 1800


def run_bounded(argv: list[str], limit: float, run=subprocess.run, **kw) -> subprocess.CompletedProcess:
    """Run a tool with an argument list (never a shell) and a time limit; exit with a clear
    message when it fails or runs past the limit."""
    try:
        return run(argv, check=True, timeout=limit, **kw)
    except subprocess.TimeoutExpired:
        sys.exit(f"{argv[0]} did not finish within {limit:.0f} s; is the video complete and not still being written?")
    except subprocess.CalledProcessError as e:
        said = (e.stderr or "").strip().splitlines() if isinstance(e.stderr, str) else []
        sys.exit(f"{argv[0]} failed with exit code {e.returncode}" + (f": {said[-1]}" if said else ""))


def video_seconds(video: Path, run=subprocess.run) -> float | None:
    probe = run_bounded(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0",
                         str(video)], PROBE_LIMIT_S, run, capture_output=True, text=True)
    try:
        return float(probe.stdout.strip())
    except ValueError:
        return None


def extract_frames(video: Path, out: Path, run=subprocess.run) -> list[float]:
    out.mkdir(parents=True, exist_ok=True)
    removed = clear_frames(out)
    if "track.csv" in removed:
        print(f"removed {out / 'track.csv'}, which was tracked on the frames this run replaces", file=sys.stderr)
    seconds = video_seconds(video, run)
    if seconds is None:
        print(f"warning: the video reports no duration; ffmpeg and ffprobe get {NO_DURATION_LIMIT_S} s each",
              file=sys.stderr)
    extract = PROBE_LIMIT_S + EXTRACT_S_PER_VIDEO_S * seconds if seconds is not None else NO_DURATION_LIMIT_S
    listing = PROBE_LIMIT_S + LIST_S_PER_VIDEO_S * seconds if seconds is not None else NO_DURATION_LIMIT_S
    run_bounded(["ffmpeg", "-v", "error", "-y", "-i", str(video), "-fps_mode", "passthrough",
                 str(out / "f_%05d.png")], extract, run)
    probe = run_bounded(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
                         "frame=best_effort_timestamp_time", "-of", "json", str(video)],
                        listing, run, capture_output=True, text=True)
    return [float(f["best_effort_timestamp_time"]) for f in json.loads(probe.stdout)["frames"]]


def load_rgb(path: Path) -> np.ndarray:
    return np.asarray(Image.open(path).convert("RGB"))


# ---------------------------------------------------------------- clock decoding


def _green(px: np.ndarray) -> np.ndarray:
    r, g, b = px[..., 0], px[..., 1], px[..., 2]
    return (g > 140) & (r < 120) & (b < 120)


def _magenta(px: np.ndarray) -> np.ndarray:
    r, g, b = px[..., 0], px[..., 1], px[..., 2]
    return (r > 140) & (b > 140) & (g < 120)


def bar_columns(mask: np.ndarray) -> Bar | None:
    """Centre x of the tallest column cluster in a colour mask, plus its top and bottom rows."""
    counts = mask.sum(axis=0)
    peak = counts.max() if counts.size else 0
    if peak < 4:
        return None
    cols = np.flatnonzero(counts >= 0.6 * peak)
    # keep the cluster around the tallest column (ignore stray matches elsewhere)
    best = int(np.argmax(counts))
    lo = hi = best
    colset = set(cols.tolist())
    while lo - 1 in colset:
        lo -= 1
    while hi + 1 in colset:
        hi += 1
    rows = np.flatnonzero(mask[:, lo:hi + 1].any(axis=1))
    weights = counts[lo:hi + 1]
    centre = float((np.arange(lo, hi + 1) * weights).sum() / weights.sum())
    return centre, int(rows.min()), int(rows.max())


def read_bars(img: np.ndarray, roi: tuple[int, int, int, int]) -> Bars | None:
    x0, y0, x1, y1 = roi
    px = img[y0:y1, x0:x1].astype(np.int16)
    green = bar_columns(_green(px))
    magenta = bar_columns(_magenta(px))
    if not green or not magenta:
        return None
    return ((green[0] + x0, green[1] + y0, green[2] + y0),
            (magenta[0] + x0, magenta[1] + y0, magenta[2] + y0))


def tile_left_edge(img: np.ndarray, bars: Bars) -> float | None:
    """Left edge of the tile's black background, found by walking left from the green bar.

    Used only to choose between candidate solutions. None when the walk runs out of the image
    (the tile sits on a dark background) or a row does not start inside the tile.

    Inside the tile's top band every pixel is black, green, or a blend of the two (a scaled bar
    on a half pixel leaves a dim green column), so red and blue stay low throughout. Testing
    only for black or full green stopped the walk at that dim column, the bar's own edge.
    """
    (gx, gtop, gbot), _ = bars
    h = gbot - gtop
    if h < 4:
        return None
    band = img[gtop + h // 4: gbot - h // 4 + 1].astype(np.int16)
    inside = ((band[..., 0] <= 90) & (band[..., 2] <= 90)) | _green(band)
    edges = []
    for row in inside:
        x = round(gx)
        if x >= len(row) or not row[x]:
            return None
        while x > 0 and row[x - 1]:
            x -= 1
        if x == 0:
            return None
        edges.append(x)
    return float(np.median(edges)) if edges else None


MIN_FRAMES = 5  # frames with the clock read that a solve needs


@dataclass
class ClockSolve:
    times: list[float | None]  # clock seconds per frame, unwrapped across 10 s periods
    left: float
    top: float
    tile_w: float
    tile_h: float
    warnings: list[str] = field(default_factory=list)


def solve_clock(raw: list[Bars | None], edges: list[float | None] | None = None) -> ClockSolve:
    """Time per frame from the bar positions.

    A frame pins the tile's left edge only up to a multiple of travel / 9: the bars tie as
    frac(t) = frac(10 * frac(t / 10)), and the whole seconds are unknown. The candidates form a
    lattice with that spacing. A candidate must keep every observed bar inside the tile; when
    the bars did not sweep the whole tile, several candidates do, and the tile's own black edge
    (when visible) decides. A choice the evidence cannot make is reported as a warning, never
    taken silently.
    """
    warnings: list[str] = []
    if len(raw) < MIN_FRAMES:
        raise ClockError(f"only {len(raw)} frame(s) in the video; reading the clock needs at least {MIN_FRAMES}. "
                         "Record at least 2 s with the clock visible")
    seen = [b for b in raw if b]
    if len(seen) < MIN_FRAMES:
        raise ClockError("clock not found: start the clock in the host app, or pass --roi x0,y0,x1,y1")

    # Tile geometry. Height: green spans the top half, magenta the bottom half.
    top = float(np.median([g[1] for g, _ in seen]))
    bottom = float(np.median([m[2] for _, m in seen]))
    tile_h = bottom - top + 1
    tile_w = tile_h * TILE_ASPECT
    travel = tile_w * BAR_TRAVEL
    half_bar = tile_w * BAR_WIDTH / 2
    # Drop frames where the tile is elsewhere or covered (launch animation, its controls showing).
    tol = max(3.0, tile_h * 0.03)
    keep = [b is not None and abs(b[0][1] - top) <= tol and abs(b[1][2] - bottom) <= tol for b in raw]
    raw = [b if k else None for b, k in zip(raw, keep)]
    seen = [b for b in raw if b]
    if len(seen) < MIN_FRAMES:
        raise ClockError("clock tile not stable enough to read; let its controls fade before measuring")

    xg = np.array([g[0] - half_bar for g, _ in seen])  # bar left edges
    xm = np.array([m[0] - half_bar for _, m in seen])
    step = travel / 9
    # The lattice phase: (10 xm - xg) / 9 equals left + (whole seconds) * step on every frame.
    base = (10 * xm - xg) / 9
    ang = float(np.angle(np.mean(np.exp(2j * np.pi * (base % step) / step))))
    phase = (ang / (2 * np.pi) * step) % step

    allx = np.concatenate([xg, xm])
    slack = max(1.5, 0.015 * travel)
    lo = float(np.percentile(allx, 99)) - travel - slack  # the left edge is no further left
    hi = float(np.percentile(allx, 1)) + slack  # and no further right
    first = math.floor((lo - phase) / step)
    lattice = [phase + j * step for j in range(first - 1, first + 12)]
    feasible = [c for c in lattice if lo <= c <= hi]

    anchor = None
    if edges:
        found = [e for e, k in zip(edges, keep) if k and e is not None]
        if len(found) >= 3:
            anchor = float(np.median(found))
    near_anchor = None
    if anchor is not None:
        c = min(lattice, key=lambda v: abs(v - anchor))
        if abs(c - anchor) <= step / 3:
            near_anchor = c

    if len(feasible) == 1:
        left = feasible[0]
        if near_anchor is not None and near_anchor != left:
            warnings.append(f"clock tile edge at {anchor:.0f} disagrees with the bars ({left:.0f}); "
                            "check that the tile is not letterboxed or covered")
    elif near_anchor is not None and (not feasible or near_anchor in feasible):
        left = near_anchor
    else:
        mid = (lo + hi) / 2
        left = min(feasible or lattice, key=lambda v: abs(v - mid))
        if feasible:
            warnings.append(f"clock left edge ambiguous by travel/9 ({step:.1f} px; candidates "
                            + ", ".join(f"{c:.0f}" for c in feasible)
                            + "): times may be off by up to 0.11 s near each second boundary. "
                            "Record at least 2 s with the clock visible over a light background")
        else:
            warnings.append("clock bars do not fit one tile; the tile size is uncertain "
                            "(is it letterboxed or partly covered?)")

    span = float(xg.max() - xg.min())
    if span > travel * 1.02 + 2:
        warnings.append(f"green bar sweeps {span:.0f} px but the tile height implies {travel:.0f} px; "
                        "the tile size is uncertain")

    t10: list[float | None] = []
    for bars in raw:
        if not bars:
            t10.append(None)
            continue
        g, m = bars
        f1 = min(max((g[0] - half_bar - left) / travel, 0.0), 0.9999)
        f10 = min(max((m[0] - half_bar - left) / travel, 0.0), 0.9999)
        sec = round(f10 * 10 - f1) % 10
        t10.append(sec + f1)  # time within the 10 s period
    times, unwrap_warnings = unwrap_clock(t10)
    warnings.extend(unwrap_warnings)

    read = [t for t in times if t is not None]
    if len(read) < 2:
        raise ClockError("clock misread on almost every frame; check --roi and that the tile is not covered")
    if read[-1] - read[0] < 2.0:
        warnings.append(f"clock visible for only {read[-1] - read[0]:.2f} s; "
                        "record at least 2 s with it visible")
    return ClockSolve(times, float(left), top, tile_w, tile_h, warnings)


MISREAD_S = 0.3  # a reading this far from its neighbours' agreement is a misread
NEIGHBOURS = 4  # frames on each side that vote on a reading
LONG_GAP_S = 3.0  # an unread stretch this long gets a warning


def _wrap10(d: float) -> float:
    """A difference of 10 s-period times, into [-5, 5)."""
    return (d + 5) % 10 - 5


def unwrap_clock(t10: list[float | None]) -> tuple[list[float | None], list[str]]:
    """Clock seconds per frame from times within the 10 s period.

    The frame gap is the median step between neighbouring read frames. A reading is a misread
    when most of its read neighbours (up to NEIGHBOURS frames away on each side) disagree with
    it by more than MISREAD_S after allowing for the frames between them; a misread is left
    blank and reported, and it never moves later frames. Each remaining reading takes the
    whole 10 s period that puts it nearest the time expected from the last good reading.
    """
    idx = [i for i, v in enumerate(t10) if v is not None]
    vals = {i: float(t10[i]) for i in idx}  # type: ignore[arg-type]
    steps = [_wrap10(vals[b] - vals[a]) / (b - a) for a, b in zip(idx, idx[1:])]
    gap = float(np.median(steps)) if steps else 0.0

    misread: list[int] = []
    for k, i in enumerate(idx):
        near = [j for j in idx[max(0, k - NEIGHBOURS):k + NEIGHBOURS + 1] if j != i and abs(j - i) <= NEIGHBOURS]
        if not near:
            continue
        off = sum(1 for j in near if abs(_wrap10(vals[i] - vals[j] - (i - j) * gap)) > MISREAD_S)
        if off * 2 > len(near):
            misread.append(i)

    bad = set(misread)
    times: list[float | None] = [None] * len(t10)
    warnings: list[str] = []
    prev: tuple[int, float] | None = None
    for i in idx:
        if i in bad:
            continue
        v = vals[i]
        if prev is None:
            t = v
        else:
            expected = prev[1] + (i - prev[0]) * gap
            t = v + 10 * round((expected - v) / 10)
            if (i - prev[0]) * gap > LONG_GAP_S:
                warnings.append(f"clock unread for about {(i - prev[0]) * gap:.1f} s before frame {i + 1}; "
                                "whole 10 s periods across it are inferred from the frame rate")
        times[i] = t
        prev = (i, t)
    if misread:
        shown = ", ".join(str(i + 1) for i in misread[:8]) + (", ..." if len(misread) > 8 else "")
        warnings.append(f"clock misread on {len(misread)} frame(s) ({shown}); left blank")
    return times, warnings


def default_roi(shape: tuple[int, ...]) -> tuple[int, int, int, int]:
    h, w = shape[:2]
    return (0, 0, w, int(h * 0.3))  # the tile sits in the upper part of the screen by default


def decode_clock(frames: Iterable[np.ndarray], roi: tuple[int, int, int, int] | None = None) -> ClockSolve:
    """Read the clock from RGB frames in one pass, so frames may be loaded lazily."""
    raw: list[Bars | None] = []
    edges: list[float | None] = []
    for img in frames:
        if roi is None:
            roi = default_roi(img.shape)
        bars = read_bars(img, roi)
        raw.append(bars)
        edges.append(tile_left_edge(img, bars) if bars else None)
    return solve_clock(raw, edges)


def cmd_clock(args) -> None:
    out = Path(args.out)
    video = Path(args.video)
    refuse_inside_tool(out)
    if not video.is_file():
        sys.exit(f"no video at {video}")
    refuse_non_folder(out, "--out")
    with folder_lock(out):
        clock_into(video, out, args.roi)


def clock_into(video: Path, out: Path, roi: tuple[int, int, int, int] | None) -> None:
    pts = extract_frames(video, out)
    files = frame_files(out)
    if not files:
        sys.exit("no frames extracted")
    try:
        solve = decode_clock((load_rgb(f) for f in files), roi)
    except ClockError as e:
        sys.exit(str(e))
    for w in solve.warnings:
        print(f"warning: {w}", file=sys.stderr)

    numbers = [frame_number(f) for f in files]
    rows = [(n, pts[n - 1] if n - 1 < len(pts) else "", "" if t is None else f"{t:.4f}")
            for n, t in zip(numbers, solve.times)]
    with open(out / "frames.csv", "w", newline="") as fh:
        wr = csv.writer(fh)
        wr.writerow(["frame", "video_s", "clock_s"])
        wr.writerows(rows)
    timed = [r for r in rows if r[2] != "" and r[1] != ""]
    ts = np.array([float(r[2]) for r in timed])
    vid = np.array([float(r[1]) for r in timed])
    print(f"frames {len(rows)}, clock read on {len(ts)}; tile {solve.tile_w:.0f}x{solve.tile_h:.0f} px "
          f"at x={solve.left:.0f}, y={solve.top:.0f}")
    if len(ts) > 1:
        gaps = np.diff(ts) * 1000
        drift = (ts[-1] - ts[0]) / (vid[-1] - vid[0]) if vid[-1] > vid[0] else float("nan")
        print(f"frame gap median {np.median(gaps):.1f} ms, p90 {np.percentile(gaps, 90):.1f} ms; "
              f"real time / video time = {drift:.3f}")
    print(f"wrote {out / 'frames.csv'}")


# ---------------------------------------------------------------- edge tracking


def track_edge(line: np.ndarray, rng: tuple[int, int] | None = None, edge: str = "rise",
               pick: str = "first", thresh: float = 0.5) -> float | None:
    """Sub-pixel position where a 0..1 brightness line crosses thresh, or None."""
    a, b = rng if rng else (0, len(line))
    seg = line[a:b]
    above = seg >= thresh
    idx = np.flatnonzero(above[1:] & ~above[:-1]) if edge == "rise" else np.flatnonzero(~above[1:] & above[:-1])
    if len(idx) == 0:
        return None
    i = int(idx[0] if pick == "first" else idx[-1])
    frac = (thresh - seg[i]) / (seg[i + 1] - seg[i]) if seg[i + 1] != seg[i] else 0.0
    return float(a + i + frac)


def image_line(img_rgb: np.ndarray, axis: str, pos: int, channel: str = "luma") -> np.ndarray:
    """One pixel line of an RGB image as 0..1 values: luma or one colour channel."""
    if channel == "luma":
        img = np.asarray(Image.fromarray(img_rgb).convert("L"), dtype=float) / 255
    else:
        img = img_rgb[..., "rgb".index(channel)].astype(float) / 255
    return img[pos, :] if axis == "y" else img[:, pos]


def line_bounds(shape: tuple[int, ...], axis: str, pos: int, rng: tuple[int, int] | None) -> str | None:
    """Why a --line and --range do not fit a frame of this shape, or None when they do."""
    h, w = shape[:2]
    across, along = (h, w) if axis == "y" else (w, h)
    if pos >= across:
        return f"--line {axis}={pos} is outside the frame ({axis} runs 0 to {across - 1})"
    if rng is not None and rng[1] > along:
        return f"--range {rng[0]},{rng[1]} runs past the end of the line (0 to {along})"
    return None


def cmd_track(args) -> None:
    d = Path(args.dir)
    refuse_inside_tool(d)
    axis, pos = args.line
    if not d.is_dir():
        sys.exit(f"no folder at {d}; run clock with --out {d} first")
    # The lock comes first: a clock run still writing this folder has removed frames.csv for now.
    with folder_lock(d):
        if not (d / "frames.csv").is_file():
            sys.exit(f"no frames.csv in {d}; run clock with --out {d} first")
        with open(d / "frames.csv", newline="") as fh:
            clock = {int(r["frame"]): r["clock_s"] for r in csv.DictReader(fh)}
        files = frame_files(d)
        if not files:
            sys.exit(f"no extracted frames (f_*.png) in {d}; run clock with --out {d} first")
        rows = []
        for f in files:
            img = load_rgb(f)
            problem = line_bounds(img.shape, axis, pos, args.range)
            if problem:
                sys.exit(problem)
            v = track_edge(image_line(img, axis, pos, args.channel), args.range, args.edge, args.pick, args.thresh)
            rows.append((frame_number(f), clock.get(frame_number(f), ""), "" if v is None else f"{v:.2f}"))
        found = sum(1 for r in rows if r[2] != "")
        if found == 0:
            sys.exit(f"edge found on none of {len(rows)} frames; track.csv left unchanged. "
                     "Check --line, --range, --edge, --channel and --thresh against a frame")
        with open(d / "track.csv", "w", newline="") as fh:
            wr = csv.writer(fh)
            wr.writerow(["frame", "clock_s", "value"])
            wr.writerows(rows)
    print(f"edge found on {found} of {len(rows)} frames; wrote {d / 'track.csv'}")


# ---------------------------------------------------------------- spring fit


def spring(t: np.ndarray, target: float, x0: float, v0: float, w0: float, zeta: float) -> np.ndarray:
    d = x0 - target
    if zeta < 0.999:
        wd = w0 * math.sqrt(1 - zeta * zeta)
        return target + np.exp(-zeta * w0 * t) * (d * np.cos(wd * t) + (v0 + zeta * w0 * d) / wd * np.sin(wd * t))
    if zeta > 1.001:
        s = w0 * math.sqrt(zeta * zeta - 1)
        r1, r2 = -zeta * w0 + s, -zeta * w0 - s
        c2 = (v0 - r1 * d) / (r2 - r1)
        return target + (d - c2) * np.exp(r1 * t) + c2 * np.exp(r2 * t)
    return target + np.exp(-w0 * t) * (d + (v0 + w0 * d) * t)


@dataclass
class SpringFit:
    response: float  # seconds, SwiftUI-style (2 pi / natural angular frequency)
    damping: float  # damping fraction
    start: float
    target: float
    velocity: float  # value units per second at the window's first sample, positive while the value grows
    rms: float
    span: float
    samples: int
    duration: float
    median_gap: float
    warnings: list[str] = field(default_factory=list)


MIN_TRAVEL = 1.0  # less movement than this (a video pixel) in the window is no movement
# The solver's bounds: response 0.03 to 3 s, damping fraction 0.05 to 3. A fit that ends on one is
# no spring inside them (a linear slide, a CSS ease, a window with a flat stretch).
RESPONSE_BOUNDS_S = (0.03, 3.0)
DAMPING_BOUNDS = (0.05, 3.0)
POOR_FIT = 0.05  # an rms error above this share of the travel gets a warning


def fit_spring(t: np.ndarray, x: np.ndarray, target: float | None = None,
               min_travel: float = MIN_TRAVEL) -> SpringFit:
    """Least-squares fit of a damped spring to samples, from several starting guesses.

    Refuses a window whose values move less than min_travel: a spring fitted to no movement is
    its starting guess with a perfect-looking error.
    """
    if len(t) < 5:
        raise ValueError("need at least 5 samples in the window")
    t_start = float(t[0])
    t = np.asarray(t, dtype=float) - t_start
    x = np.asarray(x, dtype=float)
    moved = float(np.ptp(x))
    if moved < min_travel:
        raise ValueError(f"the values move only {moved:g} in the window (less than {min_travel:g}); "
                         "nothing to fit. Check --from and --to, or that the motion was recorded")
    target0 = target if target is not None else float(np.mean(x[-max(2, len(x) // 8):]))
    v_guess = (x[1] - x[0]) / (t[1] - t[0]) if t[1] > t[0] else 0.0

    def resid(p):
        tgt = target if target is not None else p[4]
        return spring(t, tgt, p[0], p[1], p[2], p[3]) - x

    best = None
    lo = [-np.inf, -np.inf, 2 * math.pi / RESPONSE_BOUNDS_S[1], DAMPING_BOUNDS[0], -np.inf]
    hi = [np.inf, np.inf, 2 * math.pi / RESPONSE_BOUNDS_S[0], DAMPING_BOUNDS[1], np.inf]
    for zeta0 in (0.5, 0.8, 1.0, 1.3):
        for resp0 in (0.2, 0.35, 0.55):
            p0 = [x[0], v_guess, 2 * math.pi / resp0, zeta0, target0]
            r = least_squares(resid, p0, bounds=(lo, hi))
            if best is None or r.cost < best.cost:
                best = r
    assert best is not None
    x0, v0, w0, zeta, tgt = best.x
    if target is not None:
        tgt = target
    response = 2 * math.pi / w0
    pinned = []
    if best.active_mask[2] != 0:
        pinned.append(f"response at {response:.3f} s, the {'longest' if best.active_mask[2] < 0 else 'shortest'} it tries")
    if best.active_mask[3] != 0:
        pinned.append(f"damping at {zeta:.2f}, the {'least' if best.active_mask[3] < 0 else 'most'} it tries")
    if pinned:
        onset = motion_onset(t, x, min_travel)
        start_hint = (f"the values start to move at {t_start + onset:.3f} s, so try --from {t_start + onset:.3f}"
                      if onset > 0 else "start the window where the motion starts (--from)")
        raise ValueError("the fit stopped at its limits (" + "; ".join(pinned) + "): the motion in this window "
                         "is not a spring the fit can describe, such as a linear slide or an eased curve, or the "
                         f"window holds more than one motion; {start_hint}")
    fit = SpringFit(
        response=response, damping=float(zeta), start=float(x0), target=float(tgt),
        velocity=float(v0), rms=float(np.sqrt(np.mean(best.fun ** 2))), span=moved,
        samples=len(t), duration=float(t[-1]), median_gap=float(np.median(np.diff(t))),
    )
    if fit.rms > POOR_FIT * moved:
        onset = motion_onset(t, x, min_travel)
        fit.warnings.append(f"fit error is {100 * fit.rms / moved:.1f} % of travel: the window may hold motion that "
                            "is not one spring" + (f"; the values start to move at {t_start + onset:.3f} s, so try "
                                                   f"--from {t_start + onset:.3f}" if onset > 0 else ""))
    return fit


def motion_onset(t: np.ndarray, x: np.ndarray, min_travel: float = MIN_TRAVEL) -> float:
    """Time of the first sample that has moved min_travel from where the values start. A window
    from there holds only the motion: any state of a spring is the start of a spring, while a
    still sample before it is a stretch no spring passes through."""
    moved = np.flatnonzero(np.abs(x - x[0]) >= min_travel)
    return float(t[int(moved[0])]) if moved.size else 0.0


def read_samples(path: Path) -> list[tuple[float, float]]:
    """time,value pairs from a CSV: the clock_s and value columns when present, otherwise the first
    and last columns. Rows with either cell empty or nan (missing data, as numpy.savetxt writes
    it) are skipped; a cell that is not a finite number stops with the line it is on."""
    if not path.is_file():
        sys.exit(f"no file at {path}")
    with open(path, newline="") as fh:
        reader = csv.DictReader(fh)
        rows = list(reader)
        if not rows or not reader.fieldnames:
            sys.exit(f"{path} has no rows")
        tcol = "clock_s" if "clock_s" in reader.fieldnames else reader.fieldnames[0]
        vcol = "value" if "value" in reader.fieldnames else reader.fieldnames[-1]
    pts = []
    for line, r in enumerate(rows, start=2):
        tv, vv = (r.get(tcol) or "").strip(), (r.get(vcol) or "").strip()
        if tv == "" or vv == "":
            continue
        try:
            pair = (float(tv), float(vv))
        except ValueError:
            sys.exit(f"{path} line {line}: {tcol}={tv[:40]!r}, {vcol}={vv[:40]!r} is not a pair of numbers")
        if any(math.isnan(v) for v in pair):
            continue
        if not all(math.isfinite(v) for v in pair):
            sys.exit(f"{path} line {line}: {tcol}={tv[:40]!r}, {vcol}={vv[:40]!r} is not a pair of finite numbers")
        pts.append(pair)
    return pts


def cmd_fit(args) -> None:
    if args.start is not None and args.end is not None and args.start >= args.end:
        sys.exit(f"--from {args.start:g} is not before --to {args.end:g}; the window runs from --from to --to")
    pts = read_samples(Path(args.csv))
    pts = [(t, v) for t, v in pts if (args.start is None or t >= args.start) and (args.end is None or t <= args.end)]
    if len(pts) < 5:
        sys.exit(f"need at least 5 samples in the window, found {len(pts)}")
    try:
        f = fit_spring(np.array([p[0] for p in pts]), np.array([p[1] for p in pts]), args.target, args.min_travel)
    except ValueError as e:
        sys.exit(str(e))
    for w in f.warnings:
        print(f"warning: {w}", file=sys.stderr)
    bounce = 1 - f.damping  # SwiftUI's bounce runs from -1 to 1
    shown = f"SwiftUI bounce ~ {bounce:.2f}" if -1 <= bounce <= 1 else "beyond SwiftUI's bounce range of -1 to 1"
    print(f"samples {f.samples} over {f.duration:.3f} s (median gap {f.median_gap * 1000:.0f} ms)")
    print(f"response {f.response:.3f} s   damping {f.damping:.2f}   ({shown})")
    print(f"start {f.start:.1f}  target {f.target:.1f}  initial velocity {f.velocity:+.0f}/s")
    print(f"fit error {f.rms:.2f} rms ({100 * f.rms / f.span:.1f} % of travel)")
    print(f"sampling limit: treat response as +/- {max(1.5 * f.median_gap, 0.05):.2f} s and damping as +/- 0.1")


def _ints(text: str, n: int, what: str) -> list[int]:
    parts = text.split(",")
    try:
        values = [int(p) for p in parts]
    except ValueError:
        values = []
    if len(values) != n:
        raise argparse.ArgumentTypeError(f"takes {what}, whole pixels separated by commas; got {text[:40]!r}")
    return values


def roi_arg(text: str) -> tuple[int, int, int, int]:
    x0, y0, x1, y1 = _ints(text, 4, "x0,y0,x1,y1")
    if not (0 <= x0 < x1 and 0 <= y0 < y1):
        raise argparse.ArgumentTypeError(f"x0,y0,x1,y1 needs 0 <= x0 < x1 and 0 <= y0 < y1; got {text[:40]!r}")
    return x0, y0, x1, y1


def range_arg(text: str) -> tuple[int, int]:
    a, b = _ints(text, 2, "a,b")
    if not 0 <= a < b:
        raise argparse.ArgumentTypeError(f"a,b needs 0 <= a < b (pixels along the line); got {text[:40]!r}")
    return a, b


def thresh_arg(text: str) -> float:
    try:
        value = float(text)
    except ValueError:
        value = math.nan
    if not 0 < value <= 1:
        raise argparse.ArgumentTypeError(f"takes a brightness above 0 and up to 1; got {text[:40]!r}")
    return value


def time_arg(text: str) -> float:
    try:
        value = float(text)
    except ValueError:
        value = math.nan
    if not math.isfinite(value):
        raise argparse.ArgumentTypeError(f"takes a time in seconds, as in the clock_s column; got {text[:40]!r}")
    return value


def finite_arg(text: str) -> float:
    try:
        value = float(text)
    except ValueError:
        value = math.nan
    if not math.isfinite(value):
        raise argparse.ArgumentTypeError(f"takes a number; got {text[:40]!r}")
    return value


def travel_arg(text: str) -> float:
    try:
        value = float(text)
    except ValueError:
        value = math.nan
    if not (math.isfinite(value) and value > 0):
        raise argparse.ArgumentTypeError(f"takes a distance above 0 in the values' units; got {text[:40]!r}")
    return value


def line_arg(text: str) -> tuple[str, int]:
    axis, _, pos = text.partition("=")
    if axis not in ("x", "y") or not pos.isdigit():
        raise argparse.ArgumentTypeError(f"takes y=<row> or x=<column>, a pixel index of 0 or more; got {text[:40]!r}")
    return axis, int(pos)


class Parser(argparse.ArgumentParser):
    """Argument errors as one line naming the subcommand, not the whole usage block."""

    def error(self, message: str):  # type: ignore[override]
        self.exit(2, f"{self.prog}: {message} (see {self.prog} -h)\n")


def main() -> None:
    ap = Parser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    c = sub.add_parser("clock")
    c.add_argument("video")
    c.add_argument("--out", required=True)
    c.add_argument("--roi", type=roi_arg, help="x0,y0,x1,y1 in video pixels where the clock tile sits")
    c.set_defaults(fn=cmd_clock)
    t = sub.add_parser("track")
    t.add_argument("dir")
    t.add_argument("--line", required=True, type=line_arg,
                   help="y=<row> for a horizontal line, x=<column> for a vertical one")
    t.add_argument("--range", type=range_arg, help="a,b limits along the line, 0 <= a < b")
    t.add_argument("--edge", choices=["rise", "fall"], default="rise")
    t.add_argument("--thresh", type=thresh_arg, default=0.5,
                   help="brightness the edge crosses, above 0 and up to 1 (default 0.5)")
    t.add_argument("--channel", choices=["luma", "r", "g", "b"], default="luma",
                   help="use one colour channel when the element moves over a coloured background")
    t.add_argument("--pick", choices=["first", "last"], default="first", help="which matching edge along the line")
    t.set_defaults(fn=cmd_track)
    f = sub.add_parser("fit")
    f.add_argument("csv")
    f.add_argument("--from", dest="start", type=time_arg,
                   help="window start: the first sample that has moved (clock_s)")
    f.add_argument("--to", dest="end", type=time_arg, help="window end, where the motion has settled (clock_s)")
    f.add_argument("--target", type=finite_arg, help="the resting value, when known")
    f.add_argument("--min-travel", type=travel_arg, default=MIN_TRAVEL,
                   help="refuse a window whose values move less than this, above 0 (default 1, a video pixel)")
    f.set_defaults(fn=cmd_fit)
    args = ap.parse_args()
    args.fn(args)


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        sys.exit("interrupted; the output folder may hold a partial run")
