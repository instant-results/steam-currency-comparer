"""Core services for comparing regional Steam wishlist prices."""

import sys

if sys.version_info < (3, 15):
    raise ImportError(
        "Steam Currency Comparer requires Python 3.15 or newer. "
        f"Detected Python {sys.version_info.major}.{sys.version_info.minor}. "
        "Select a supported interpreter or recreate the virtual environment."
    )

from .comparison import compare_game
from .models import AnalysisResult, GameComparison, StorePrice, WishlistItem
from .version import __version__

__all__ = [
    "__version__",
    "AnalysisResult",
    "GameComparison",
    "StorePrice",
    "WishlistItem",
    "compare_game",
]
