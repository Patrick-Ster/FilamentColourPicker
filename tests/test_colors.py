import pytest

from app.colors import hex_to_hsl, is_neutral, normalize_hex, wheel_sort_key


def test_normalize_hex():
    assert normalize_hex("1a1a1a") == "#1A1A1A"
    assert normalize_hex("#abc") == "#AABBCC"
    with pytest.raises(ValueError):
        normalize_hex("#12345G")
    with pytest.raises(ValueError):
        normalize_hex("#1234")


def test_hex_to_hsl():
    h, s, l = hex_to_hsl("#FF0000")
    assert (round(h), round(s, 2), round(l, 2)) == (0, 1.0, 0.5)
    h, _, _ = hex_to_hsl("#0000FF")
    assert round(h) == 240


@pytest.mark.parametrize("hex_,neutral", [
    ("#000000", True), ("#FFFFFF", True), ("#808080", True),
    ("#7A7F85", True),          # licht blauwig grijs, s < 0.15
    ("#101820", True),          # bijna zwart met tint
    ("#FF0000", False), ("#2E7D32", False),
])
def test_is_neutral(hex_, neutral):
    assert is_neutral(hex_) is neutral


def test_wheel_order_hue_then_neutrals_light_to_dark():
    colors = ["#1A1A1A", "#0000FF", "#FFFFFF", "#FF0000", "#808080", "#00FF00", "#FFFF00", "#FF00FF"]
    ordered = sorted(colors, key=wheel_sort_key)
    assert ordered == [
        "#FF0000",  # 0
        "#FFFF00",  # 60
        "#00FF00",  # 120
        "#0000FF",  # 240
        "#FF00FF",  # 300
        "#FFFFFF", "#808080", "#1A1A1A",  # neutralen, licht → donker
    ]
