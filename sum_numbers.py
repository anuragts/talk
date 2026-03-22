def sum_numbers(numbers):
    """Sum a list of numbers."""
    return sum(numbers)

if __name__ == "__main__":
    # Test cases
    print("Test 1:", sum_numbers([1, 2, 3, 4, 5]))  # Expected: 15
    print("Test 2:", sum_numbers([10, 20, 30]))      # Expected: 60
    print("Test 3:", sum_numbers([]))                # Expected: 0
    print("Test 4:", sum_numbers([-1, -2, -3]))      # Expected: -6
