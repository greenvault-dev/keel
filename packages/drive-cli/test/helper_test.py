import os
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from keel_drive import cdp_endpoint, scratch_path


class HelperTest(unittest.TestCase):
    def test_isolation(self):
        with TemporaryDirectory() as root, patch.dict(os.environ, KEEL_DRIVE_CDP="test", KEEL_DRIVE_SCRATCH=root):
            self.assertEqual(cdp_endpoint(), "test")
            self.assertEqual(scratch_path("proof"), Path(root).resolve() / "proof")
            with self.assertRaises(ValueError):
                scratch_path("../escape")

    def test_record_omits_content_and_caps_entries(self):
        from keel_drive import record

        class Page:
            def __init__(self):
                self.handlers = {}

            def on(self, name, fn):
                self.handlers[name] = fn

        page = Page()
        events = record(page, limit=1)
        page.handlers["pageerror"](Exception("detail"))
        page.handlers["response"](type("Response", (), {"status": 204}))
        self.assertEqual(list(events), [("response", 204)])
