#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.12"
# dependencies = ["numpy==2.5.5", "scipy==1.18.1", "pillow==13.0.0"]
# [tool.uv]
# exclude-newer = "2026-12-01T00:00:00Z"
# ///
"""Tests for analyze/analyze.py on synthetic frames. Run: uv run --script test/analyze_test.py

The frames draw the clock tile exactly as Host/PipClock.swift does (192x108, a 6 px bar at
x = int(frac * 186)), scaled and placed in a frame with distractors. No real recording is used.
"""

from __future__ import annotations

import argparse
import importlib.util
import math
import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np
from PIL import Image
from scipy.ndimage import uniform_filter

HERE = Path(__file__).resolve().parent
SCRIPT = HERE.parent / "analyze" / "analyze.py"
sys.dont_write_bytecode = True  # nothing may be generated inside the package
spec = importlib.util.spec_from_file_location("analyze", SCRIPT)
assert spec and spec.loader
az = importlib.util.module_from_spec(spec)
sys.modules["analyze"] = az
spec.loader.exec_module(az)

FRAME_W, FRAME_H = 400, 250
ROI = (0, 0, FRAME_W, FRAME_H)  # the whole synthetic frame is the search area
LIGHT = (242, 242, 247)
DARK = (28, 28, 30)


def tile(t: float) -> np.ndarray:
    """The 192x108 tile at host time t, as PipClock.tick draws it."""
    buf = np.zeros((az.TILE_H_PX, az.TILE_W_PX, 3), np.uint8)
    travel = az.TILE_W_PX - az.BAR_PX
    f1, f10 = t - math.floor(t), t / 10 - math.floor(t / 10)
    x1, x10 = int(f1 * travel), int(f10 * travel)
    half = az.TILE_H_PX // 2
    buf[:half, x1:x1 + az.BAR_PX] = (0, 255, 0)
    buf[half:, x10:x10 + az.BAR_PX] = (255, 0, 255)
    return buf


def frame(t: float, x: int, y: int, scale: float, bg=LIGHT, *, dim: bool = False,
          distractors: bool = True, noise: np.ndarray | None = None) -> np.ndarray:
    img = np.empty((FRAME_H, FRAME_W, 3), np.float32)
    img[:] = bg
    if distractors:
        img[208:239, 300:351] = (52, 199, 89)  # a switch track inside the search area
        img[220:235, 20:40] = (230, 40, 220)  # magenta content
    th, tw = round(az.TILE_H_PX * scale), round(az.TILE_W_PX * scale)
    rows = (np.arange(th) / scale).astype(int)
    cols = (np.arange(tw) / scale).astype(int)
    t_img = tile(t)[rows][:, cols].astype(np.float32)
    if dim:  # the playback controls dim the tile
        t_img *= 0.35
    img[y:y + th, x:x + tw] = t_img
    img = uniform_filter(img, size=(3, 3, 1))  # compression blur
    if noise is not None:
        img += noise
    return np.clip(img, 0, 255).astype(np.uint8)


def recording(t0: float, seconds: float, x: int, y: int, scale: float, bg=LIGHT, fps: float = 30,
              dim_first: int = 0, seed: int = 7) -> tuple[list[np.ndarray], list[float]]:
    rng = np.random.default_rng(seed)
    times = [t0 + i / fps + rng.uniform(-0.002, 0.002) for i in range(int(seconds * fps))]
    # sensor and compression noise: windows of one field, so frames differ without a draw each
    field = rng.normal(0, 4, (FRAME_H + 8, FRAME_W + 8, 3)).astype(np.float32)
    offs = rng.integers(0, 8, (len(times), 2))
    return [frame(t, x, y, scale, bg, dim=i < dim_first,
                  noise=field[offs[i, 0]:offs[i, 0] + FRAME_H, offs[i, 1]:offs[i, 1] + FRAME_W])
            for i, t in enumerate(times)], times


def naive_left(raw, travel: float, half_bar: float) -> tuple[float, float]:
    """The earlier decoder: one bracket from the extreme bar positions, then the nearest tie."""
    seen = [b for b in raw if b]
    xs = np.array([b[i][0] for b in seen for i in (0, 1)])
    bracket = ((np.percentile(xs, 99) - travel - half_bar) + (np.percentile(xs, 1) - half_bar)) / 2
    lefts = []
    for g, m in seen:
        xg, xm = g[0] - half_bar, m[0] - half_bar
        cands = [(10 * xm - xg - k * travel) / 9 for k in range(-1, 11)]
        lefts.append(min(cands, key=lambda c: abs(c - bracket)))
    return float(np.median(lefts)), float(bracket)


def assert_times(case: unittest.TestCase, solve, truth: list[float], tol: float = 0.008) -> None:
    pairs = [(s, t) for s, t in zip(solve.times, truth) if s is not None]
    case.assertGreater(len(pairs), 5)
    s0, t0 = pairs[0]
    worst = max(abs((s - s0) - (t - t0)) for s, t in pairs)
    case.assertLess(worst, tol, f"worst time error {worst * 1000:.1f} ms")


class Clock(unittest.TestCase):
    # The full sweeps sample 15 frames a second: the decoder needs the sweep, not the frame rate.
    def test_full_sweep_with_distractors_blur_and_covered_frames(self):
        x, scale = 67, 1.6
        frames, truth = recording(3.37, 2.5, x, 30, scale, fps=15, dim_first=4)
        solve = az.decode_clock(frames, ROI)
        self.assertAlmostEqual(solve.left, x, delta=1.5)
        self.assertEqual([t for t in solve.times[:4]], [None] * 4)
        assert_times(self, solve, truth)
        self.assertEqual(solve.warnings, [])

    def test_full_sweep_on_a_dark_background_needs_no_edge(self):
        x, scale = 61, 1.25
        frames, truth = recording(7.91, 2.4, x, 40, scale, bg=DARK, fps=15)
        solve = az.decode_clock(frames, ROI)
        self.assertAlmostEqual(solve.left, x, delta=1.5)
        assert_times(self, solve, truth)
        self.assertEqual(solve.warnings, [])

    def test_fixture_reproduces_the_partial_sweep_trap(self):
        # A check of the fixture, not of analyze.py: the bars cover only part of the sweep, so the
        # bracket of the extremes leans right, and a bracket-only decoder (naive_left, defined in
        # this file) chooses the neighbouring tie, a ninth of the travel off, without a warning.
        x, scale = 101, 1.5
        frames, _ = recording(4.26, 0.72, x, 30, scale)
        raw = [az.read_bars(f, ROI) for f in frames]
        tile_w = scale * az.TILE_W_PX
        travel, half_bar = tile_w * az.BAR_TRAVEL, tile_w * az.BAR_WIDTH / 2
        left, bracket = naive_left(raw, travel, half_bar)
        self.assertAlmostEqual(abs(left - x), travel / 9, delta=2.0)
        self.assertLess(abs(left - bracket), travel / 30)  # its uncertainty warning stayed silent

    def test_partial_sweep_finds_the_left_edge_from_the_tile(self):
        x, scale = 101, 1.5
        frames, truth = recording(4.26, 0.72, x, 30, scale)
        solve = az.decode_clock(frames, ROI)  # light background: the tile's edge decides
        self.assertAlmostEqual(solve.left, x, delta=1.5)
        assert_times(self, solve, truth)
        self.assertTrue(any("at least 2 s" in w for w in solve.warnings))

    def test_trap_without_a_visible_edge_is_reported_not_guessed(self):
        x, scale = 101, 1.5
        frames, _ = recording(4.26, 0.72, x, 30, scale, bg=DARK)
        solve = az.decode_clock(frames, ROI)
        self.assertTrue(any("ambiguous" in w for w in solve.warnings), solve.warnings)

    def test_bar_on_a_half_pixel_is_not_taken_for_the_tile_edge(self):
        # Smooth scaling puts the bar's edge on a half pixel: a dim green column between black and
        # green. On a dark screen the tile's real edge is invisible, and the walk must not stop at
        # that column and report it as the tile's edge.
        x, y, scale = 40, 30, 1.5
        t = 0.9220  # the bar's left edge lands at 171 tile px * 1.5 = a half pixel
        scaled = np.asarray(Image.fromarray(tile(t)).resize(
            (round(az.TILE_W_PX * scale), round(az.TILE_H_PX * scale)), Image.BILINEAR))
        for bg, want in ((DARK, None), (LIGHT, x)):
            img = np.empty((FRAME_H, FRAME_W + 100, 3), np.uint8)
            img[:] = bg
            img[y:y + scaled.shape[0], x:x + scaled.shape[1]] = scaled
            bars = az.read_bars(img, (0, 0, img.shape[1], img.shape[0]))
            with self.subTest(bg=bg):
                self.assertIsNotNone(bars)
                edge = az.tile_left_edge(img, bars)
                if want is None:
                    self.assertIsNone(edge)
                else:
                    self.assertAlmostEqual(edge, want, delta=1.0)

    def test_no_clock_raises(self):
        frames = [frame(0, 0, 0, 1.0, distractors=True)[:, :, :] * 0 + 200 for _ in range(6)]
        with self.assertRaisesRegex(az.ClockError, "clock not found"):
            az.decode_clock([f.astype(np.uint8) for f in frames], ROI)

    def test_too_few_frames_says_so(self):
        frames = [frame(0.1 + i / 30, 40, 30, 1.0) for i in range(2)]  # the tile is visible
        with self.assertRaisesRegex(az.ClockError, r"only 2 frame\(s\) in the video"):
            az.decode_clock(frames, ROI)


# Bar readings drawn straight from the geometry, for the unwrap tests (no images needed).
B_LEFT, B_TOP, B_H = 100.0, 50, 108
B_W = B_H * az.TILE_ASPECT
B_TRAVEL, B_HALF = B_W * az.BAR_TRAVEL, B_W * az.BAR_WIDTH / 2


def bars_at(t: float, f1: float | None = None, f10: float | None = None):
    f1 = t % 1.0 if f1 is None else f1
    f10 = (t % 10.0) / 10 if f10 is None else f10
    return ((B_LEFT + f1 * B_TRAVEL + B_HALF, B_TOP, B_TOP + B_H // 2 - 1),
            (B_LEFT + f10 * B_TRAVEL + B_HALF, B_TOP + B_H // 2, B_TOP + B_H - 1))


class Unwrap(unittest.TestCase):
    TRUTH = [7.0 + i / 30 for i in range(150)]  # 5 s across the 10 s turn

    def test_clean_run_crosses_the_ten_second_turn(self):
        solve = az.solve_clock([bars_at(t) for t in self.TRUTH])
        self.assertEqual(solve.warnings, [])
        assert_times(self, solve, self.TRUTH)

    def test_one_misread_frame_is_blanked_and_moves_nothing_else(self):
        raw = [bars_at(t) for t in self.TRUTH]
        raw[30] = bars_at(0, f1=0.5, f10=0.95)  # reads 9.5 in the middle of a run at 8.0
        solve = az.solve_clock(raw)
        self.assertIsNone(solve.times[30])
        assert_times(self, solve, self.TRUTH)
        self.assertEqual([w for w in solve.warnings if "misread" in w], ["clock misread on 1 frame(s) (31); left blank"])

    def test_misread_first_frame_does_not_anchor_the_rest(self):
        raw = [bars_at(t) for t in self.TRUTH]
        raw[0] = bars_at(0, f1=0.2, f10=0.42)
        solve = az.solve_clock(raw)
        self.assertIsNone(solve.times[0])
        assert_times(self, solve, self.TRUTH)

    def test_covered_stretch_keeps_whole_periods(self):
        raw: list = [bars_at(t) for t in self.TRUTH]
        truth = list(self.TRUTH)
        for i in range(40, 120):  # 2.7 s unread
            raw[i] = None
        solve = az.solve_clock(raw)
        assert_times(self, solve, truth)
        self.assertAlmostEqual(solve.times[-1] - solve.times[0], truth[-1] - truth[0], delta=0.01)


class Track(unittest.TestCase):
    def test_subpixel_rising_edge(self):
        line = np.clip((np.arange(200) - 123.4) / 2 + 0.5, 0, 1)
        self.assertAlmostEqual(az.track_edge(line), 123.4, delta=0.05)
        self.assertIsNone(az.track_edge(line, edge="fall"))

    def test_channel_separates_element_from_a_coloured_track(self):
        img = np.zeros((10, 100, 3), np.uint8)
        img[:, :] = (52, 199, 89)  # green track
        img[:, 60:80] = (255, 255, 255)  # white knob
        line = az.image_line(img, "y", 5, "r")
        self.assertAlmostEqual(az.track_edge(line), 59.5, delta=0.6)


class Fit(unittest.TestCase):
    def test_recovers_response_and_damping(self):
        rng = np.random.default_rng(3)
        response, zeta = 0.35, 0.8
        t = np.arange(0, 0.9, 1 / 30)
        x = az.spring(t, 100.0, 0.0, 0.0, 2 * math.pi / response, zeta) + rng.normal(0, 0.3, t.size)
        f = az.fit_spring(t, x)
        self.assertAlmostEqual(f.response, response, delta=0.02)
        self.assertAlmostEqual(f.damping, zeta, delta=0.05)
        self.assertAlmostEqual(f.target, 100.0, delta=1.0)

    def test_too_few_samples(self):
        with self.assertRaises(ValueError):
            az.fit_spring(np.arange(4.0), np.arange(4.0))

    def test_refuses_motion_that_is_no_spring(self):
        # A linear slide and an eased curve pin the solver at its bounds; that is no result.
        t = np.arange(0, 2.0, 1 / 30)
        for x in (400 - 150 * t, 300 * (1 - (1 - t / 2) ** 3)):
            with self.subTest(x=x[:2]), self.assertRaisesRegex(ValueError, "stopped at its limits"):
                az.fit_spring(t, x)

    def test_warns_about_a_flat_stretch_before_the_motion(self):
        response, zeta = 0.35, 0.8
        t = np.arange(0, 2.0, 1 / 30) + 10.0
        x = az.spring(np.maximum(t - 10.5, 0), 100.0, 0.0, 0.0, 2 * math.pi / response, zeta)
        f = az.fit_spring(t, x)
        self.assertEqual(len(f.warnings), 1)
        self.assertIn("try --from 10.533", f.warnings[0])
        clean = az.fit_spring(t[t >= 10.53], x[t >= 10.53])
        self.assertEqual(clean.warnings, [])
        self.assertAlmostEqual(clean.response, response, delta=0.02)
        self.assertGreater(clean.velocity, 0)  # the value grows: the initial velocity is positive

    def test_a_window_from_the_first_moving_sample_fits_a_motion_that_starts_between_samples(self):
        # The motion starts 0.4 of a frame gap after a still sample, as it does in a real recording.
        response, zeta, gap = 0.35, 0.8, 1 / 30
        t = np.arange(0, 1.5, gap) + 10.0
        onset = 10.5 + 0.4 * gap
        x = 50 + az.spring(np.maximum(t - onset, 0), 250.0, 0.0, 0.0, 2 * math.pi / response, zeta)
        first_moving = az.motion_onset(t, x)
        self.assertAlmostEqual(first_moving, t[t > onset][0])
        moving = az.fit_spring(t[t >= first_moving - 1e-9], x[t >= first_moving - 1e-9])
        still = az.fit_spring(t[t >= first_moving - gap - 1e-9], x[t >= first_moving - gap - 1e-9])
        self.assertLess(moving.rms, still.rms)
        self.assertAlmostEqual(moving.response, response, delta=0.01)
        self.assertGreater(moving.velocity, 0)

    def test_a_refused_fit_names_where_the_motion_starts(self):
        t = np.arange(0, 2.0, 1 / 30) + 5.0
        x = np.where(t < 5.5, 400.0, 400 - 150 * (t - 5.5))
        with self.assertRaisesRegex(ValueError, r"stopped at its limits.*start to move at 5\.5\d\d s, so try --from 5\.5"):
            az.fit_spring(t, x)

    def test_refuses_a_window_without_movement(self):
        t = np.arange(0, 0.2, 1 / 30)
        for x in (np.full(t.size, 5.0), 5.0 + np.random.default_rng(1).uniform(-0.3, 0.3, t.size)):
            with self.subTest(x=x[:2]), self.assertRaisesRegex(ValueError, "nothing to fit"):
                az.fit_spring(t, x)

    def test_bad_cell_names_its_line(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "s.csv"
            p.write_text("frame,clock_s,value\n1,0.0,1\n2,0.03,\n3,0.06,abc\n")
            with self.assertRaises(SystemExit) as ex:
                az.read_samples(p)
            self.assertIn("line 4", str(ex.exception))
            p.write_text("frame,clock_s,value\n1,0.0,1\n2,0.03,\n")
            self.assertEqual(az.read_samples(p), [(0.0, 1.0)])

    def test_nan_is_missing_data_and_inf_names_its_line(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "s.csv"
            p.write_text("t,v\n0.0,1\n0.03,nan\nNaN,2\n0.06,3\n")
            self.assertEqual(az.read_samples(p), [(0.0, 1.0), (0.06, 3.0)])
            for cell in ("inf", "-inf", "Infinity"):
                p.write_text(f"t,v\n0.0,1\n0.03,{cell}\n")
                with self.subTest(cell=cell), self.assertRaises(SystemExit) as ex:
                    az.read_samples(p)
                self.assertEqual(str(ex.exception), f"{p} line 3: t='0.03', v='{cell}' is not a pair of finite numbers")


class Cli(unittest.TestCase):
    def test_arguments_are_checked_with_one_line_messages(self):
        self.assertEqual(az.roi_arg("1,2,30,40"), (1, 2, 30, 40))
        self.assertEqual(az.range_arg("10,300"), (10, 300))
        self.assertEqual(az.line_arg("x=12"), ("x", 12))
        self.assertEqual(az.thresh_arg("0.5"), 0.5)
        self.assertEqual(az.thresh_arg("1"), 1.0)
        for fn, text in ((az.roi_arg, "1,2,3"), (az.roi_arg, "5,0,1,9"), (az.roi_arg, "a,b,c,d"),
                         (az.range_arg, "300,100"), (az.range_arg, "-100,350"), (az.range_arg, "1"),
                         (az.line_arg, "y=abc"), (az.line_arg, "y=-1"), (az.line_arg, "z=3"), (az.line_arg, "3"),
                         (az.thresh_arg, "2"), (az.thresh_arg, "-1"), (az.thresh_arg, "0"), (az.thresh_arg, "nan"),
                         (az.thresh_arg, "x"), (az.travel_arg, "-1"), (az.travel_arg, "0"), (az.travel_arg, "nan"),
                         (az.time_arg, "nan"), (az.time_arg, "inf"), (az.time_arg, "x"), (az.finite_arg, "nan")):
            with self.subTest(text=text), self.assertRaises(argparse.ArgumentTypeError):
                fn(text)

    def test_a_bad_argument_is_one_line(self):
        proc = az.subprocess.run([sys.executable, "-I", "-B", str(SCRIPT), "track", ".", "--line", "y=1",
                                  "--thresh", "2"], capture_output=True, text=True, timeout=60)
        self.assertEqual(proc.returncode, 2)
        self.assertEqual(proc.stderr.strip().splitlines(),
                         ["analyze.py track: argument --thresh: takes a brightness above 0 and up to 1; got '2' "
                          "(see analyze.py track -h)"])

    def test_a_reversed_window_is_named(self):
        args = argparse.Namespace(csv="unused.csv", start=9.0, end=3.0, target=None, min_travel=1.0)
        with self.assertRaises(SystemExit) as ex:
            az.cmd_fit(args)
        self.assertEqual(str(ex.exception), "--from 9 is not before --to 3; the window runs from --from to --to")

    def test_an_output_folder_that_is_a_file_is_one_line(self):
        with tempfile.TemporaryDirectory() as d:
            video = Path(d) / "recording.mp4"
            video.write_bytes(b"x")
            for out in (video, video / "frames"):
                proc = az.subprocess.run([sys.executable, "-I", "-B", str(SCRIPT), "clock", str(video), "--out", str(out)],
                                         capture_output=True, text=True, timeout=60)
                with self.subTest(out=out):
                    self.assertEqual(proc.returncode, 1)
                    self.assertEqual(len(proc.stderr.strip().splitlines()), 1, proc.stderr)
                    self.assertIn("is a file, not a folder", proc.stderr)
            self.assertEqual(video.read_bytes(), b"x")

    def test_track_waits_for_a_clock_run_on_the_same_folder(self):
        with tempfile.TemporaryDirectory() as d, az.folder_lock(Path(d)):
            args = argparse.Namespace(dir=d, line=("y", 5), range=None)
            with self.assertRaises(SystemExit) as ex:
                az.cmd_track(args)
            self.assertIn("another analyze.py run", str(ex.exception))

    def test_line_and_range_must_fit_the_frame(self):
        shape = (844, 390, 3)
        self.assertIsNone(az.line_bounds(shape, "y", 843, (0, 390)))
        self.assertIn("outside the frame", az.line_bounds(shape, "y", 844, None))
        self.assertIn("outside the frame", az.line_bounds(shape, "x", 390, None))
        self.assertIn("past the end", az.line_bounds(shape, "y", 10, (0, 391)))

    def test_track_with_no_edge_keeps_the_previous_result(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d)
            (p / "frames.csv").write_text("frame,video_s,clock_s\n1,0.0,1.0\n")
            Image.fromarray(np.full((20, 30, 3), 200, np.uint8)).save(p / "f_00001.png")
            (p / "track.csv").write_text("kept")
            args = argparse.Namespace(dir=d, line=("y", 5), range=None, edge="fall", pick="first",
                                      thresh=0.5, channel="luma")
            with self.assertRaises(SystemExit) as ex:
                az.cmd_track(args)
            self.assertIn("left unchanged", str(ex.exception))
            self.assertEqual((p / "track.csv").read_text(), "kept")

    def test_track_needs_the_clock_output(self):
        with tempfile.TemporaryDirectory() as d:
            args = argparse.Namespace(dir=d, line=("y", 5), range=None)
            with self.assertRaises(SystemExit) as ex:
                az.cmd_track(args)
            self.assertIn("run clock", str(ex.exception))


class Safety(unittest.TestCase):
    def test_clears_only_its_own_frames(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d)
            (p / "f_00001.png").write_bytes(b"x")
            (p / "f_123456.png").write_bytes(b"x")
            (p / "keep.png").write_bytes(b"x")
            (p / "f_note.txt").write_bytes(b"x")
            (p / "f_notes.png").write_bytes(b"x")
            (p / "f_00001-copy.png").write_bytes(b"x")
            (p / "f_dir.png").mkdir()
            az.clear_frames(p)
            self.assertEqual(sorted(q.name for q in p.iterdir()),
                             ["f_00001-copy.png", "f_dir.png", "f_note.txt", "f_notes.png", "keep.png"])

    def test_replacing_the_frames_removes_results_made_from_them(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d)
            for name in ("f_00001.png", "frames.csv", "track.csv", "notes.csv"):
                (p / name).write_bytes(b"x")
            self.assertEqual(az.clear_frames(p), ["frames.csv", "track.csv"])
            self.assertEqual(sorted(q.name for q in p.iterdir()), ["notes.csv"])

    def test_refuses_to_write_inside_the_package(self):
        pkg = SCRIPT.parent.parent
        for target in (SCRIPT.parent / "out", pkg, pkg / "harness" / "frames", pkg / "frames"):
            with self.subTest(target=target), self.assertRaises(SystemExit):
                az.refuse_inside_tool(target)
        with tempfile.TemporaryDirectory() as d:
            az.refuse_inside_tool(Path(d))

    def test_frames_in_number_order_past_five_digits(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d)
            for n in ("f_10001.png", "f_100000.png", "f_09999.png", "f_10000.png", "f_x.png"):
                (p / n).write_bytes(b"x")
            self.assertEqual([f.name for f in az.frame_files(p)],
                             ["f_09999.png", "f_10000.png", "f_10001.png", "f_100000.png"])

    def test_a_second_run_on_the_same_folder_stops(self):
        with tempfile.TemporaryDirectory() as d, az.folder_lock(Path(d)):
            with self.assertRaises(SystemExit) as ex, az.folder_lock(Path(d)):
                pass
            self.assertIn("another analyze.py run", str(ex.exception))
        with tempfile.TemporaryDirectory() as d:
            with az.folder_lock(Path(d)):
                pass
            with az.folder_lock(Path(d)):  # released after the run
                pass

    def test_a_failing_tool_shows_what_it_said(self):
        def fake(argv, **kw):
            raise az.subprocess.CalledProcessError(1, argv, "", "warn\nno-such.mp4: No such file or directory\n")

        with self.assertRaises(SystemExit) as ex:
            az.run_bounded(["ffprobe", "x"], 5, fake, capture_output=True, text=True)
        self.assertEqual(str(ex.exception), "ffprobe failed with exit code 1: no-such.mp4: No such file or directory")

    def test_tools_run_with_a_time_limit(self):
        seen = []

        def fake(argv, **kw):
            seen.append(kw.get("timeout"))
            if argv[0] == "ffmpeg":
                raise az.subprocess.TimeoutExpired(argv, kw["timeout"])
            return az.subprocess.CompletedProcess(argv, 0, stdout="12.5\n")

        with tempfile.TemporaryDirectory() as d, self.assertRaises(SystemExit) as ex:
            az.extract_frames(Path(d) / "v.mp4", Path(d) / "out", run=fake)
        self.assertIn("ffmpeg did not finish within", str(ex.exception))
        self.assertEqual(seen, [az.PROBE_LIMIT_S, az.PROBE_LIMIT_S + az.EXTRACT_S_PER_VIDEO_S * 12.5])


if __name__ == "__main__":
    unittest.main(verbosity=2)
