"""Choose acquisition prices without confusing bundle and game discounts."""
from math import isfinite
from typing import TypedDict

from .models import PriceFields, PurchaseOffer


class EffectivePrice(PriceFields):
    effective_discount: bool
    offer_kind: str
    offer_id: int
    offer_name: str | None


def primary_price(default: PriceFields | None, offer: PurchaseOffer | None,
                  basis: str = "game") -> PriceFields | EffectivePrice | None:
    """Return the default or a cheaper Steam-selected offer in its own currency."""
    if not offer:
        return default
    price = offer.get("price")
    if (basis != "best" or offer.get("status") != "available"
            or offer.get("kind") not in {"bundle", "package"}
            or type(offer.get("id")) is not int or offer["id"] <= 0
            or not isinstance(price, dict)
            or type(price.get("amount")) not in (int, float)
            or not isfinite(price["amount"]) or price["amount"] < 0
            or default and (price.get("currency") != default.get("currency")
                            or price["amount"] >= default["amount"])):
        return default
    base = default.get("base_amount") if default else None
    percent = ((base - price["amount"]) / base * 100
               if isinstance(base, (int, float)) and isfinite(base) and base > 0 else None)
    chosen: EffectivePrice = {
        **price, "base_amount": base, "discount_percent": percent,
        "discount_calculated": True, "effective_discount": True,
        "offer_kind": offer["kind"], "offer_id": offer["id"], "offer_name": offer.get("name"),
    }
    return chosen
