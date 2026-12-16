"""Connection and scratch helpers for Python scripts started by drive run."""
import os
from pathlib import Path


def cdp_endpoint() -> str:
    """The loopback browser endpoint supplied by the owning session."""
    return os.environ["KEEL_DRIVE_CDP"]


def scratch_path(name: str) -> Path:
    """Resolve a file below the supplied scratch root, including symlinks."""
    root = Path(os.environ["KEEL_DRIVE_SCRATCH"]).resolve(strict=True)
    file = (root / name).resolve()
    if not name or Path(name).is_absolute() or root not in file.parents:
        raise ValueError("Choose a file inside drive scratch")
    return file


def record(page, limit=500):
    """Collect event metadata for one script-owned page. Return the live ring."""
    from collections import deque

    events = deque(maxlen=limit)
    page.on("console", lambda message: events.append(("console", message.type)))
    page.on("pageerror", lambda _: events.append(("pageerror", None)))
    page.on("response", lambda response: events.append(("response", response.status)))
    return events
