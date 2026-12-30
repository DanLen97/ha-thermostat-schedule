"""Pure full-program operation seam; synthetic BRT converter report."""
from copy import deepcopy
import unittest

from custom_components.thermostat_schedule.scope import ProgramScope
from test_brt import PROGRAM

BASE = {"programming_mode": PROGRAM}
TARGET = {
    "programming_mode": (
        "00:00/17°C  06:07/21°C  09:15/21°C  20:00/17°C  "
        "00:00/18°C  07:00/23°C  11:00/20°C  22:00/18°C  "
        "00:00/17°C  08:00/21°C  12:00/19°C  23:59/17°C"
    )
}


class TestProgramScope(unittest.TestCase):
    def setUp(self):
        self.scope = ProgramScope()

    def test_only_direct_complete_reports_enable_scope_and_epoch_detects_aba(self):
        self.assertIsNone(self.scope.epoch)
        self.scope.observe(BASE, direct=False)
        self.assertFalse(self.scope.eligible)
        self.assertIsNotNone(self.scope.epoch)
        self.scope.observe(BASE, direct=True)
        epoch_a = self.scope.epoch
        self.assertTrue(self.scope.eligible)
        self.scope.observe(BASE, direct=True)
        self.assertEqual(self.scope.epoch, epoch_a)
        self.scope.observe({"linkquality": 99}, direct=False)
        self.assertEqual(self.scope.epoch, epoch_a)
        self.scope.observe(TARGET, direct=True)
        self.assertNotEqual(self.scope.epoch, epoch_a)
        self.scope.observe(BASE, direct=True)
        self.assertNotEqual(self.scope.epoch, epoch_a)
        self.scope.invalidate()
        self.assertFalse(self.scope.eligible)
        loss_epoch = self.scope.epoch
        self.scope.observe(BASE, direct=True)
        self.assertNotEqual(self.scope.epoch, loss_epoch)
        self.assertTrue(self.scope.eligible)
