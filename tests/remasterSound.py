"""The even volume of a cleaned sound (downloads/ai/sound.py). By hand, with a Python that
has torch: python tests/remasterSound.py"""

import os
import sys
import unittest

sys.dont_write_bytecode = True
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "downloads", "ai"))

import torch  # noqa: E402

import sound  # noqa: E402

SECOND = round(sound.FRAMES)


def film(*stretches):
    """Power of voices and rest: stretches of (seconds, voices, rest) in LUFS, None for silence.
    Who speaks pauses now and then."""
    voices, rest = [], []
    for seconds, voice, other in stretches:
        count = seconds * SECOND
        words = ((torch.arange(count) % SECOND) < 0.75 * SECOND).double()
        voices.append(words * power(voice))
        rest.append(torch.ones(count).double() * power(other))
    return torch.cat(voices), torch.cat(rest)


def power(level):
    return 0.0 if level is None else 10 ** ((level + 0.691) / 10)


def middle(gain, first, last):
    """In the middle of a stretch, away from its ends."""
    return float(gain[(first + 6) * SECOND:(last - 6) * SECOND].mean())


class Even(unittest.TestCase):
    def test_quiet_voices_come_up_and_loud_ones_down(self):
        voices, rest = film((60, -20, -45), (60, -32, -45), (60, -12, -45), (60, -20, -45))
        up, _ = sound.even(voices, rest)
        quiet, usual, loud = middle(up, 60, 120), middle(up, 0, 60), middle(up, 120, 180)
        self.assertGreater(quiet - usual, 8)
        self.assertLess(loud - usual, -4)
        # Still quieter and louder than the others.
        self.assertLess(-32 + quiet, -20 + usual)
        self.assertGreater(-12 + loud, -20 + usual)

    def test_a_battle_is_louder_than_talk_but_not_by_as_much(self):
        voices, rest = film((120, -20, -45), (60, None, -4), (120, -20, -45))
        _, other = sound.even(voices, rest)
        battle = -4 + middle(other, 120, 180)
        self.assertLess(battle, -10)
        self.assertGreater(battle, -18)

    def test_music_makes_room_while_someone_speaks(self):
        voices, rest = film((60, -20, -24), (60, None, -24), (60, -20, -24))
        _, other = sound.even(voices, rest)
        self.assertLess(middle(other, 0, 60), middle(other, 60, 120) - 3)

    def test_hiss_in_a_quiet_scene_is_not_brought_up(self):
        voices, rest = film((60, -20, -45), (60, None, -58), (60, -20, -45))
        up, other = sound.even(voices, rest)
        self.assertLess(middle(other, 60, 120), 2)
        self.assertLess(float(up.max()), sound.UP + 0.01)

    def test_nothing_jumps(self):
        voices, rest = film((30, -20, -45), (30, -38, -30), (30, None, -5), (30, -14, -45))
        for gain in sound.even(voices, rest):
            self.assertLess(float((gain[1:] - gain[:-1]).abs().max()) * SECOND, 40)  # dB in a second

    def test_without_a_word_or_a_sound(self):
        for voice, other in ((None, -20), (None, None)):
            for gain in sound.even(*film((60, voice, other))):
                self.assertTrue(bool(torch.isfinite(gain).all()))
        self.assertIsNone(sound.loudness(torch.zeros(1000).double()))


if __name__ == "__main__":
    unittest.main()
