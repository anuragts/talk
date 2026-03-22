import unittest

from is_prime import is_prime


class IsPrimeTests(unittest.TestCase):
    def test_negative_numbers_are_not_prime(self):
        for value in (-10, -3, -1):
            with self.subTest(value=value):
                self.assertFalse(is_prime(value))

    def test_zero_and_one_are_not_prime(self):
        for value in (0, 1):
            with self.subTest(value=value):
                self.assertFalse(is_prime(value))

    def test_small_primes(self):
        for value in (2, 3, 5, 7):
            with self.subTest(value=value):
                self.assertTrue(is_prime(value))

    def test_large_primes(self):
        for value in (97, 7919, 104729):
            with self.subTest(value=value):
                self.assertTrue(is_prime(value))

    def test_composites(self):
        for value in (4, 9, 18, 100, 104730):
            with self.subTest(value=value):
                self.assertFalse(is_prime(value))


if __name__ == "__main__":
    unittest.main()
