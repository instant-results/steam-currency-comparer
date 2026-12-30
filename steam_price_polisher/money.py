"""Round once, in the display currency, after applying both NBP quotes."""
from __future__ import annotations

from decimal import Decimal
from fractions import Fraction

from .configuration import STOREFRONTS


_SCALES: dict[str, int] = {row["currency"]: 10 ** row.get("display_digits", 2) for row in STOREFRONTS.values()}


def exact(value: float | Fraction) -> Fraction:
    """Recover the decimal input before doing any arithmetic on it."""
    return value if isinstance(value, Fraction) else Fraction(Decimal(str(value)))


def displayed_amount(amount: float, currency: str, rate: float | Fraction = 1) -> float:
    """Use integer remainder arithmetic so repeating cross-rates cannot move a tie."""
    scale = _SCALES.get(currency.upper(), 100)
    units = exact(amount) * scale
    if rate != 1:
        units *= exact(rate)
    whole, remainder = divmod(abs(units.numerator), units.denominator)
    rounded = whole + (2 * remainder >= units.denominator)
    return (-rounded if units < 0 else rounded) / scale


def difference(home: float, other: float) -> float:
    """Subtract prices that have already been rounded to the same display unit."""
    return float(Decimal(str(home)) - Decimal(str(other)))
