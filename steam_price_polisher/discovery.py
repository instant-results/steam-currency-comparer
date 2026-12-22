"""Product selection and private catalog metadata for one comparison."""

from __future__ import annotations

from dataclasses import dataclass, field

from .models import WishlistItem


@dataclass(frozen=True, repr=False)
class DiscoveryResult:
    items: tuple[WishlistItem, ...]
    memberships: dict[str, list[str]] = field(default_factory=dict)
    catalogs: dict[str, dict] = field(default_factory=dict)
    warnings: tuple[str, ...] = ()

    def orphaned(self, removed_catalogs: set[str]) -> set[str]:
        """A shared product survives as long as one of its catalogs remains."""
        return {key for key, ids in self.memberships.items()
                if ids and removed_catalogs.issuperset(ids)}

    def filtered(self, removed_titles: set[str], removed_catalogs: set[str]) -> DiscoveryResult:
        """Apply the latest removals without changing provider data or source jobs."""
        return DiscoveryResult(
            items=tuple(item for item in self.items if item.app_id not in removed_titles),
            memberships={
                key: [catalog for catalog in ids if catalog not in removed_catalogs]
                for key, ids in self.memberships.items() if key not in removed_titles
            },
            catalogs={
                key: {**page, "products": [item for item in page["products"]
                                           if item["app_id"] not in removed_titles]}
                for key, page in self.catalogs.items() if key not in removed_catalogs
            },
            warnings=self.warnings,
        )


@dataclass(frozen=True, kw_only=True, repr=False)
class DiscoveryRequest:
    """Snapshot of the selection inputs, taken before making any upstream calls."""

    identifier: str
    home: str
    order: str
    previous: DiscoveryResult | None = None
    app_ids: tuple[str, ...] | None = None
    added_app_ids: tuple[str, ...] = ()
    creator_request: dict | None = None
    library: bool = False

    @property
    def preserve_order(self) -> bool:
        return self.previous is not None or (self.app_ids is not None and self.order not in {"price", "discount"})


@dataclass(frozen=True)
class DiscoveryFailure:
    error: str
    message: str | None = None
    error_code: str | None = None
