def multiply_numbers(numbers):
    """Multiply a list of numbers."""
    result = 1
    for number in numbers:
        result *= number
    return result


if __name__ == "__main__":
    # Test cases
    print("Test 1:", multiply_numbers([1, 2, 3, 4, 5]))  # Expected: 120
    print("Test 2:", multiply_numbers([10, 20, 30]))  # Expected: 6000
    print("Test 3:", multiply_numbers([]))  # Expected: 1
    print("Test 4:", multiply_numbers([-1, -2, -3]))  # Expected: -6
